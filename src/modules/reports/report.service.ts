import { saleableLots } from "@/modules/inventory/lots";
import {
  CashMovementEffect,
  CashMovementType,
  CustomerOrderStatus,
  LocationType,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  getNepalOperatingDateKey,
  nepalOperatingDayBounds,
  parseOperatingDate,
} from "@/lib/time";
import { readDailyClosePreview } from "@/modules/daily-close/daily-close.service";

const ZERO = new Prisma.Decimal(0);

function tenders(payments: readonly {method:PaymentMethod;amount:Prisma.Decimal;cashPortion:Prisma.Decimal|null;cardPortion:Prisma.Decimal}[]) {
  return payments.flatMap(p=>p.cashPortion===null ? [{method:p.method,amount:p.amount}] : [
    {method:PaymentMethod.CASH,amount:p.cashPortion},
    {method:PaymentMethod.CARD,amount:p.cardPortion},
    {method:PaymentMethod.QR_NON_CASH,amount:p.amount.sub(p.cashPortion).sub(p.cardPortion)},
  ].filter(t=>t.amount.gt(0)));
}

function sumDecimals<T>(
  rows: readonly T[],
  value: (row: T) => Prisma.Decimal,
) {
  return rows.reduce((sum, row) => sum.add(value(row)), new Prisma.Decimal(0));
}

function rangeBounds(startKey: string, endKey: string) {
  const startDate = parseOperatingDate(startKey);
  const endDate = parseOperatingDate(endKey);

  if (startDate.getTime() > endDate.getTime()) {
    throw new Error("Start date must be on or before end date.");
  }

  const days =
    Math.floor((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1;

  if (days > 31) {
    throw new Error("V1 reports support a maximum 31-day range.");
  }

  const start = nepalOperatingDayBounds(startKey).start;
  const end = nepalOperatingDayBounds(endKey).end;

  return { start, end, startDate, endDate, days };
}

function dateKeysBetween(startKey: string, endKey: string) {
  const start = parseOperatingDate(startKey);
  const end = parseOperatingDate(endKey);
  const keys: string[] = [];

  for (
    let cursor = start;
    cursor.getTime() <= end.getTime();
    cursor = new Date(cursor.getTime() + 86_400_000)
  ) {
    keys.push(cursor.toISOString().slice(0, 10));
  }

  return keys;
}

function roleVisibility(role: Role) {
  return {
    sales: role !== Role.WAREHOUSE_STAFF,
    cod: role !== Role.WAREHOUSE_STAFF,
    customers: role !== Role.WAREHOUSE_STAFF,
    cash: role !== Role.WAREHOUSE_STAFF,
    warehouseInventory: false,
    storeInventory: true,
    transfers: false,
  };
}

function locationTypesForRole() {
  return [LocationType.STORE];
}

async function currentInventory() {
  const locationTypes = locationTypesForRole();

  const [locations, products] = await Promise.all([
    prisma.location.findMany({
      where: {
        active: true,
        type: { in: locationTypes },
      },
      orderBy: [{ type: "asc" }, { name: "asc" }],
    }),
    prisma.product.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      include: {
        stockBalances: {
          include: {
            location: true,
          },
        },
      },
    }),
  ]);

  const availableToSell = await saleableLots(prisma);
  const rows = products.flatMap((product) =>
    locations.map((location) => {
      const balance = product.stockBalances.find(
        (entry) => entry.locationId === location.id,
      );
      const onHand = balance?.onHand ?? new Prisma.Decimal(0);
      const reserved = balance?.reserved ?? new Prisma.Decimal(0);
      const available = availableToSell(product, location.id, onHand, reserved);
      const minimum =
        location.type === LocationType.WAREHOUSE
          ? product.warehouseMinStock
          : product.storeMinStock;

      return {
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        category: product.category,
        unit: product.unit,
        locationId: location.id,
        locationCode: location.code,
        locationName: location.name,
        locationType: location.type,
        onHand,
        reserved,
        available,
        minimum,
        costPrice: balance?.averageUnitCost ?? null,
        stockValue: balance?.averageUnitCost?.mul(onHand).toDecimalPlaces(2) ?? null,
        lowStock: available.lessThanOrEqualTo(minimum),
      };
    }),
  );

  return {
    rows,
    lowStock: rows.filter((row) => row.lowStock),
    warehouseValue: sumDecimals(
      rows.filter((row) => row.locationType === LocationType.WAREHOUSE),
      (row) => row.stockValue ?? ZERO,
    ),
    storeValue: sumDecimals(
      rows.filter((row) => row.locationType === LocationType.STORE),
      (row) => row.stockValue ?? ZERO,
    ),
  };
}

type StockRow = Awaited<ReturnType<typeof currentInventory>>["rows"][number];

// Only return the first 20 exceptions, but value every active product, including
// missing balances. Keep the usable-lot and unit-cost rules aligned with currentInventory.
async function dashboardStock(tx: Prisma.TransactionClient) {
  const today = parseOperatingDate(getNepalOperatingDateKey());
  type Totals = { value: Prisma.Decimal; uncosted: number; shortages: number };
  const rows = await tx.$queryRaw<(Totals & (StockRow | { productId: null }))[]>`
    WITH lots AS (
      SELECT "productId","locationId",sum(remaining) usable FROM "StockLot"
      WHERE NOT quarantined AND remaining>0 AND "expiresOn">${today}::date
      GROUP BY "productId","locationId"
    ), stock AS MATERIALIZED (
      SELECT p.id "productId",p.sku,p.name "productName",p.category,p.unit,
        l.id "locationId",l.code "locationCode",l.name "locationName",l.type::text "locationType",
        coalesce(b."onHand",0) "onHand",coalesce(b.reserved,0) reserved,
        greatest(0,least(coalesce(b."onHand",0),
          CASE WHEN p."trackLots" THEN coalesce(lots.usable,0) ELSE coalesce(b."onHand",0) END)
          - coalesce(b.reserved,0)) available,
        p."storeMinStock" minimum,b."averageUnitCost" "costPrice",
        round(b."averageUnitCost"*b."onHand",2) "stockValue"
      FROM "Product" p CROSS JOIN "Location" l
      LEFT JOIN "StockBalance" b ON b."productId"=p.id AND b."locationId"=l.id
      LEFT JOIN lots ON lots."productId"=p.id AND lots."locationId"=l.id
      WHERE p.active AND l.active AND l.type='STORE'
    ), totals AS (
      SELECT coalesce(sum("stockValue"),0) AS value,
        (count(*) FILTER (WHERE "onHand">0 AND "stockValue" IS NULL))::int uncosted,
        (count(*) FILTER (WHERE available<=minimum))::int shortages FROM stock
    )
    SELECT totals.*, shortages_list.* FROM totals LEFT JOIN (
      SELECT *,true "lowStock" FROM stock WHERE available<=minimum
      ORDER BY "productName","locationName","productId","locationId" LIMIT 20
    ) shortages_list ON true
    ORDER BY "productName","locationName","productId","locationId"`;
  return {
    warehouseStockValue: ZERO,
    storeStockValue: rows[0].value,
    uncostedStoreRows: rows[0].uncosted,
    lowStockCount: rows[0].shortages,
    lowStock: rows.flatMap(({value, uncosted, shortages, ...row}) =>
      row.productId === null ? [] : [row]),
  };
}

export async function getDashboardReport(
  role: Role,
  operatingDateKey = getNepalOperatingDateKey(),
) {
  const visibility = roleVisibility(role);
  const { start, end } = nepalOperatingDayBounds(operatingDateKey);
  const period = { gte: start, lt: end };

  // One snapshot and one checked-out connection, even on a cold pool.
  // Never start parallel reads or a nested preview transaction here.
  return prisma.$transaction(async (tx) => {
    const stock = await dashboardStock(tx);
    const pos = visibility.sales ? await tx.sale.aggregate({
      where: { finalizedAt: period }, _sum: { total: true }, _count: true,
    }) : null;
    const cod = visibility.sales ? await tx.customerOrder.aggregate({
      where: { deliveredAt: period, status: CustomerOrderStatus.DELIVERED },
      _sum: { total: true },
    }) : null;
    const returns = visibility.sales ? await tx.returnRecord.aggregate({
      where: { completedAt: period }, _sum: { refundAmount: true },
    }) : null;
    const open = { status: { in: [
      CustomerOrderStatus.NEW, CustomerOrderStatus.CONFIRMED,
      CustomerOrderStatus.PACKED, CustomerOrderStatus.DISPATCHED,
    ] } };
    const pending = visibility.cod ? await tx.customerOrder.aggregate({
      where: open, _sum: { total: true }, _count: true,
    }) : null;
    const openCodOrders = visibility.cod ? await tx.customerOrder.findMany({
      where: open, orderBy: { createdAt: "asc" }, take: 20,
      include: { customer: { select: { name: true, phoneDisplay: true } } },
    }) : [];
    const preview = visibility.cash ? await readDailyClosePreview(tx, operatingDateKey) : null;
    const latestDailyClose = visibility.cash ? await tx.dailyClose.findFirst({
      orderBy: [{ operatingDate: "desc" }, { closedAt: "desc" }],
    }) : null;
    const cash = preview?.snapshot;
    const posSalesValue = pos?._sum.total ?? ZERO;
    const codDeliveredValue = cod?._sum.total ?? ZERO;
    const refunds = returns?._sum.refundAmount ?? ZERO;
    const grossSales = posSalesValue.add(codDeliveredValue);
    return {
      operatingDateKey, visibility, ...stock, grossSales, refunds,
      netSales: grossSales.sub(refunds), posSalesValue, posSalesCount: pos?._count ?? 0,
      codDeliveredValue, openCodOrders, openCodCount: pending?._count ?? 0,
      codPendingAmount: pending?._sum.total ?? ZERO,
      cashCollected: cash ? cash.cashPosSales.add(cash.codCashCollected) : ZERO,
      qrCollected: cash?.qrNonCashSales ?? ZERO, cardCollected: cash?.cardSales ?? ZERO,
      expensesToday: cash?.cashExpenses ?? ZERO, expectedCash: cash?.expectedCash ?? ZERO,
      activeDailyClose: preview?.activeClose ?? null, latestDailyClose,
      openTransfers: [], openTransferCount: 0,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5000, timeout: 10000 });
}

export async function getReportsData(
  role: Role,
  input: {
    startDateKey: string;
    endDateKey: string;
  },
) {
  const visibility = roleVisibility(role);
  const { start, end, startDate, endDate } = rangeBounds(
    input.startDateKey,
    input.endDateKey,
  );
  const inventoryPromise = currentInventory();

  const salesPromise = visibility.sales
    ? Promise.all([
        prisma.sale.findMany({
          where: { finalizedAt: { gte: start, lt: end } },
          orderBy: { finalizedAt: "desc" },
          include: {
            items: true,
            customer: {
              select: { name: true, phoneDisplay: true },
            },
          },
        }),
        prisma.customerOrder.findMany({
          where: {
            deliveredAt: { gte: start, lt: end },
            status: CustomerOrderStatus.DELIVERED,
          },
          orderBy: { deliveredAt: "desc" },
          include: {
            items: true,
            customer: {
              select: { name: true, phoneDisplay: true },
            },
          },
        }),
        prisma.returnRecord.findMany({
          where: { completedAt: { gte: start, lt: end } },
          orderBy: { completedAt: "desc" },
          include: { items: true },
        }),
        prisma.payment.findMany({
          where: { collectedAt: { gte: start, lt: end } },
          orderBy: { collectedAt: "desc" },
        }),
      ])
    : Promise.resolve([[], [], [], []] as const);

  const codPromise = visibility.cod
    ? Promise.all([
        prisma.customerOrder.findMany({
          where: { createdAt: { gte: start, lt: end } },
          orderBy: { createdAt: "desc" },
          include: {
            customer: {
              select: { name: true, phoneDisplay: true },
            },
          },
        }),
        prisma.customerOrder.findMany({
          where: {
            paymentStatus: PaymentStatus.PENDING,
            status: { not: CustomerOrderStatus.CANCELLED },
          },
          orderBy: { createdAt: "asc" },
          take: 100,
          include: {
            customer: {
              select: { name: true, phoneDisplay: true },
            },
          },
        }),
        prisma.customerOrder.aggregate({
          where: {
            paymentStatus: PaymentStatus.PENDING,
            status: { not: CustomerOrderStatus.CANCELLED },
          },
          _sum: { total: true },
        }),
        prisma.customerOrder.count({
          where: {
            paymentStatus: PaymentStatus.PENDING,
            status: { not: CustomerOrderStatus.CANCELLED },
          },
        }),
      ])
    : Promise.resolve([
        [],
        [],
        { _sum: { total: null } },
        0,
      ] as const);

  const inventoryMovementPromise = prisma.inventoryMovement.findMany({
    where: {
      createdAt: { gte: start, lt: end },
      location: {
        type: { in: locationTypesForRole() },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      product: { select: { sku: true, name: true } },
      location: { select: { name: true, code: true, type: true } },
      actor: { select: { name: true } },
    },
  });

  const transferPromise = visibility.transfers
    ? prisma.transfer.findMany({
        where: { createdAt: { gte: start, lt: end } },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          fromLocation: true,
          toLocation: true,
          items: true,
        },
      })
    : Promise.resolve([]);

  const cashPromise = visibility.cash
    ? Promise.all([
        prisma.cashMovement.findMany({
          where: {
            operatingDate: { gte: startDate, lte: endDate },
            effect: CashMovementEffect.OUT,
            type: {
              in: [
                CashMovementType.EXPENSE,
                CashMovementType.CASH_PAYOUT,
                CashMovementType.OTHER_APPROVED,
              ],
            },
          },
          orderBy: [{ operatingDate: "desc" }, { createdAt: "desc" }],
          take: 100,
          include: { user: { select: { name: true } } },
        }),
        prisma.dailyClose.findMany({
          where: {
            operatingDate: { gte: startDate, lte: endDate },
          },
          orderBy: [{ operatingDate: "desc" }, { closedAt: "desc" }],
          take: 100,
          include: {
            closedBy: { select: { name: true } },
            reopenedBy: { select: { name: true } },
          },
        }),
      ])
    : Promise.resolve([[], []] as const);

  const customerPromise = visibility.customers
    ? prisma.customer.findMany({
        where: {
          OR: [
            { sales: { some: { finalizedAt: { gte: start, lt: end } } } },
            {
              customerOrders: {
                some: { deliveredAt: { gte: start, lt: end } },
              },
            },
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: 50,
        include: {
          loyaltyAccount: true,
          sales: {
            where: { finalizedAt: { gte: start, lt: end } },
            select: { total: true },
          },
          customerOrders: {
            where: {
              deliveredAt: { gte: start, lt: end },
              status: CustomerOrderStatus.DELIVERED,
            },
            select: { total: true },
          },
        },
      })
    : Promise.resolve([]);

  const [
    inventory,
    salesData,
    codData,
    movements,
    transfers,
    cashData,
    customers,
  ] = await Promise.all([
    inventoryPromise,
    salesPromise,
    codPromise,
    inventoryMovementPromise,
    transferPromise,
    cashPromise,
    customerPromise,
  ]);

  const [sales, deliveredOrders, returns, payments] = salesData;
  const [codOrders, pendingCod, pendingCodAggregate, pendingCodCount] = codData;
  const [expenses, dailyCloses] = cashData;

  const dailyMap = new Map(
    dateKeysBetween(input.startDateKey, input.endDateKey).map((key) => [
      key,
      {
        date: key,
        posGross: new Prisma.Decimal(0),
        codGross: new Prisma.Decimal(0),
        refunds: new Prisma.Decimal(0),
      },
    ]),
  );

  for (const sale of sales) {
    const key = getNepalOperatingDateKey(sale.finalizedAt);
    const row = dailyMap.get(key);
    if (row) row.posGross = row.posGross.add(sale.total);
  }

  for (const order of deliveredOrders) {
    if (!order.deliveredAt) continue;
    const key = getNepalOperatingDateKey(order.deliveredAt);
    const row = dailyMap.get(key);
    if (row) row.codGross = row.codGross.add(order.total);
  }

  for (const record of returns) {
    const key = getNepalOperatingDateKey(record.completedAt);
    const row = dailyMap.get(key);
    if (row) row.refunds = row.refunds.add(record.refundAmount);
  }

  const dailySales = Array.from(dailyMap.values()).map((row) => ({
    ...row,
    gross: row.posGross.add(row.codGross),
    net: row.posGross.add(row.codGross).sub(row.refunds),
  }));

  const paid = tenders(payments);
  const paymentSplit = [
    PaymentMethod.CASH,
    PaymentMethod.QR_NON_CASH,
    PaymentMethod.CARD,
    PaymentMethod.COD,
  ].map((method) => ({
    method,
    amount: sumDecimals(
      paid.filter((payment) => payment.method === method),
      (payment) => payment.amount,
    ),
    count: paid.filter((payment) => payment.method === method).length,
  }));

  const skuMap = new Map<
    string,
    {
      productId: string;
      sku: string;
      name: string;
      quantity: Prisma.Decimal;
      gross: Prisma.Decimal;
    }
  >();

  function addSkuLine(line: {
    productId: string;
    skuSnapshot: string;
    productNameSnapshot: string;
    quantity: Prisma.Decimal;
    lineTotal: Prisma.Decimal;
  }) {
    const current = skuMap.get(line.productId) ?? {
      productId: line.productId,
      sku: line.skuSnapshot,
      name: line.productNameSnapshot,
      quantity: new Prisma.Decimal(0),
      gross: new Prisma.Decimal(0),
    };

    current.quantity = current.quantity.add(line.quantity);
    current.gross = current.gross.add(line.lineTotal);
    skuMap.set(line.productId, current);
  }

  for (const sale of sales) {
    for (const line of sale.items) addSkuLine(line);
  }

  for (const order of deliveredOrders) {
    for (const line of order.items) addSkuLine({ ...line, lineTotal: line.lineTotal.add(line.discountAmount) });
  }

  const skuSales = Array.from(skuMap.values()).sort((a, b) =>
    b.gross.comparedTo(a.gross),
  );

  const codStatus = Object.values(CustomerOrderStatus).map((status) => ({
    status,
    count: codOrders.filter((order) => order.status === status).length,
    amount: sumDecimals(
      codOrders.filter((order) => order.status === status),
      (order) => order.total,
    ),
  }));

  const customerHistory = customers.map((customer) => ({
    id: customer.id,
    name: customer.name,
    phoneDisplay: customer.phoneDisplay,
    pointBalance: customer.loyaltyAccount?.pointBalance ?? 0,
    spendRemainder:
      customer.loyaltyAccount?.spendRemainder ?? new Prisma.Decimal(0),
    posValue: sumDecimals(customer.sales, (sale) => sale.total),
    codValue: sumDecimals(
      customer.customerOrders,
      (order) => order.total,
    ),
    purchaseCount:
      customer.sales.length + customer.customerOrders.length,
  }));

  return {
    startDateKey: input.startDateKey,
    endDateKey: input.endDateKey,
    visibility,
    dailySales,
    paymentSplit,
    skuSales,
    lowStock: inventory.lowStock,
    inventoryRows: inventory.rows,
    warehouseStockValue: inventory.warehouseValue,
    storeStockValue: inventory.storeValue,
    uncostedStoreRows: inventory.rows.filter((row) => row.locationType === LocationType.STORE &&
      row.onHand.gt(0) && row.stockValue === null).length,
    movements,
    transfers,
    codStatus,
    pendingCod,
    pendingCodCount,
    pendingCodAmount:
      pendingCodAggregate._sum.total ?? new Prisma.Decimal(0),
    returns,
    expenses,
    dailyCloses,
    customerHistory,
  };
}
