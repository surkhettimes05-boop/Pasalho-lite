import { Prisma } from "@/generated/prisma/client";
import { BusinessError } from "@/lib/business-error";
import { getNepalOperatingDateKey, parseOperatingDate } from "@/lib/time";

type Tx = Prisma.TransactionClient;
type Stock = { productId: string; locationId: string };

export async function eligibleLots(tx: Tx, stock: Stock, needed: Prisma.Decimal) {
  const lots = await tx.stockLot.findMany({
    where: { ...stock, remaining: { gt: 0 }, quarantined: false,
      expiresOn: { gt: parseOperatingDate(getNepalOperatingDateKey()) } },
    orderBy: [{ expiresOn: "asc" }, { id: "asc" }],
  });
  if (lots.reduce((sum, l) => sum.add(l.remaining), new Prisma.Decimal(0)).lt(needed)) {
    throw new BusinessError("LOT_UNAVAILABLE", "Insufficient unexpired units after reservations.");
  }
  return lots;
}

export async function allocateLots(tx: Tx, stock: Stock, movementId: string,
  quantity: Prisma.Decimal, reserved: Prisma.Decimal, disposal = false) {
  const lots = disposal
    ? await tx.stockLot.findMany({ where: { ...stock, remaining: { gt: 0 } },
        orderBy: [{ quarantined: "desc" }, { expiresOn: "asc" }, { id: "asc" }] })
    : await eligibleLots(tx, stock, quantity.add(reserved));
  let remaining = quantity;
  for (const lot of lots) {
    if (remaining.isZero()) break;
    const used = Prisma.Decimal.min(remaining, lot.remaining);
    const result = await tx.stockLot.updateMany({
      where: { id: lot.id, remaining: { gte: used } }, data: { remaining: { decrement: used } },
    });
    if (result.count !== 1) throw new BusinessError("LOT_CONFLICT", "Stock changed. Refresh and retry.");
    await tx.lotUse.create({ data: { movementId, lotId: lot.id, quantity: used } });
    remaining = remaining.sub(used);
  }
  if (!remaining.isZero()) throw new BusinessError("LOT_UNAVAILABLE", "Lot balance mismatch.");
}

export async function saleableLots(tx: Tx) {
  const rows = await tx.stockLot.groupBy({
    by: ["locationId", "productId"],
    where: { quarantined: false, remaining: { gt: 0 },
      expiresOn: { gt: parseOperatingDate(getNepalOperatingDateKey()) } },
    _sum: { remaining: true },
  });
  const totals = new Map(rows.map(r => [r.locationId + "/" + r.productId, r._sum.remaining]));
  return (product: { id: string; trackLots: boolean }, locationId: string,
    onHand: Prisma.Decimal, reserved: Prisma.Decimal) => {
    const usable = product.trackLots
      ? Prisma.Decimal.min(onHand, totals.get(locationId + "/" + product.id) ?? 0)
      : onHand;
    return Prisma.Decimal.max(0, usable.sub(reserved));
  };
}
