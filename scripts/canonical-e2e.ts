import "../tests/setup-env";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  PaymentMethod,
  PrismaClient,
  ReturnSourceType,
  Role,
} from "../src/generated/prisma/client";
import { prisma } from "../src/lib/db";
import { getNepalOperatingDateKey } from "../src/lib/time";
import { recordCashMovement } from "../src/modules/cash/cash.service";
import { createCustomer } from "../src/modules/customers/customer.service";
import {
  closeOperatingDay,
  getDailyClosePreview,
} from "../src/modules/daily-close/daily-close.service";
import {
  reconcileInventoryBalance,
} from "../src/modules/inventory/inventory.service";
import { reconcileLoyaltyAccount } from "../src/modules/loyalty/loyalty.service";
import {
  confirmCustomerOrder,
  createCustomerOrder,
  deliverCustomerOrder,
  dispatchCustomerOrder,
  packCustomerOrder,
} from "../src/modules/orders/order.service";
import { finalizeSale } from "../src/modules/pos/pos.service";
import { createProduct } from "../src/modules/products/product.service";
import { postPurchaseReceipt } from "../src/modules/receiving/receipt.service";
import { createSupplier } from "../src/modules/receiving/supplier.service";
import { processReturn } from "../src/modules/returns/return.service";
import {
  createTransfer,
  dispatchTransfer,
  markTransferReady,
  receiveTransfer,
} from "../src/modules/transfers/transfer.service";
import { CashMovementType } from "../src/generated/prisma/client";
import { installModernPricingMock } from "../tests/helpers/modern-pricing-mock";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function eq(actual: string | number, expected: string | number, label: string) {
  assert(
    String(actual) === String(expected),
    `${label}: expected ${expected}, got ${actual}`,
  );
}

const rehearsalDatabase = new URL(process.env.DATABASE_URL || "");
if (
  process.env.APP_ENV !== "test" ||
  !["localhost", "127.0.0.1"].includes(rehearsalDatabase.hostname) ||
  !/^\/pasalho_isolated_[0-9a-f]{10}$/.test(rehearsalDatabase.pathname)
) {
  throw new Error("The operating-day rehearsal requires a generated local isolated database.");
}

const restorePricingMock = installModernPricingMock();

const suffix = randomUUID().slice(0, 8);
const ownerRecord = await prisma.user.findUniqueOrThrow({
  where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
});

const owner = {
  id: ownerRecord.id,
  name: ownerRecord.name,
  email: ownerRecord.email,
  role: Role.OWNER_ADMIN,
};
const cashier = { ...owner, role: Role.CASHIER_STORE };
const warehouse = { ...owner, role: Role.WAREHOUSE_STAFF };

const [warehouseLocation, storeLocation] = await Promise.all([
  prisma.location.findUniqueOrThrow({ where: { code: "WAREHOUSE_MAIN" } }),
  prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } }),
]);

const product = await createProduct(owner, {
  sku: `E2E-${suffix}`,
  barcode: `E2E${suffix.replace(/\D/g, "").padEnd(10, "7")}`,
  name: "Canonical E2E Product",
  category: "Release Test",
  unit: "pcs",
  costPrice: "100.00",
  sellingPrice: "250.00",
  mrp: "275.00",
  warehouseMinStock: "0",
  storeMinStock: "0",
  active: true,
});

const supplier = await createSupplier(owner, {
  name: `Canonical Supplier ${suffix}`,
  phone: "",
  notes: "Release verification",
});

await postPurchaseReceipt(warehouse, {
  supplierId: supplier.id,
  supplierReference: `E2E-REC-${suffix}`,
  notes: "Canonical first cost layer",
  idempotencyKey: `e2e-receipt-${suffix}`,
  items: [{ productId: product.id, quantity: "100", unitCost: "100.00" }],
});
await postPurchaseReceipt(warehouse, {
  supplierId: supplier.id,
  supplierReference: `E2E-REC2-${suffix}`,
  notes: "Canonical second cost layer",
  idempotencyKey: `e2e-receipt2-${suffix}`,
  items: [{ productId: product.id, quantity: "100", unitCost: "120.00" }],
});

let warehouseBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: warehouseLocation.id,
    },
  },
});
eq(warehouseBalance.onHand.toString(), "200", "warehouse after receipts");
eq(warehouseBalance.averageUnitCost?.toFixed(2) ?? "MISSING", "110.00", "warehouse moving-average cost");

const transfer = await createTransfer(warehouse, {
  notes: "Canonical transfer 20",
  items: [{ productId: product.id, requestedQuantity: "20" }],
});
await markTransferReady(warehouse, transfer.id);
const dispatchedTransfer = await dispatchTransfer(warehouse, transfer.id, {
  idempotencyKey: `e2e-transfer-dispatch-${suffix}`,
});
const dispatchedItem = dispatchedTransfer.items.find((item) => item.productId === product.id);
assert(dispatchedItem, "transfer item exists after dispatch");
eq(dispatchedItem.unitCostSnapshot?.toFixed(2) ?? "MISSING", "110.00", "transfer cost snapshot");

warehouseBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: warehouseLocation.id,
    },
  },
});
let storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(warehouseBalance.onHand.toString(), "180", "warehouse after dispatch");
eq(storeBalance.onHand.toString(), "0", "store before transfer receive");

await receiveTransfer(cashier, transfer.id, {
  idempotencyKey: `e2e-transfer-receive-${suffix}`,
  items: [{
    transferItemId: dispatchedTransfer.items[0].id,
    receivedQuantity: "20",
    discrepancyReason: "",
  }],
});

storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "20", "store after transfer receive");
eq(storeBalance.averageUnitCost?.toFixed(2) ?? "MISSING", "110.00", "store moving-average cost after transfer");

const posDigits = suffix.replace(/\D/g, "").padEnd(7, "5").slice(0, 7);
const posCustomer = await createCustomer(cashier, {
  phone: `980${posDigits}`,
  name: "Canonical POS Attribution Customer",
  notes: "",
});
const posIdentityId = randomUUID();
await prisma.customer.update({ where: { id: posCustomer.id }, data: { membershipIdentityId: posIdentityId } });
restorePricingMock.setMembershipProfile(posIdentityId, {
  membershipNumber: 42,
  membershipTier: "REGISTERED_MEMBER",
  membershipStatus: "SUSPENDED",
});

const posSale = await finalizeSale(cashier, {
  idempotencyKey: `e2e-pos-${suffix}`,
  paymentMethod: PaymentMethod.CASH,
  customerId: posCustomer.id,
  items: [{ productId: product.id, quantity: "3" }],
});

const posSaleItem = posSale.sale.items.find((item) => item.productId === product.id);
assert(posSaleItem, "POS sale item exists after finalization");
eq(posSaleItem.unitCostSnapshot?.toFixed(2) ?? "MISSING", "100.00", "POS sale-time unit cost snapshot");
const posCreatorOutbox = await prisma.creatorAttributionOutbox.findUnique({
  where: { saleId: posSale.sale.id },
});
assert(posCreatorOutbox, "verified-linked POS sale creates creator attribution outbox event");
const posCreatorPayload = posCreatorOutbox.payload as Record<string, unknown>;
eq(String(posCreatorPayload.cogsNpr), "300.00", "POS creator outbox COGS snapshot");
eq(String(posCreatorPayload.costStatus), "VERIFIED", "POS creator outbox cost status");

storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "17", "store after POS sale");

const qrSale = await finalizeSale(cashier, {
  idempotencyKey: `e2e-pos-qr-${suffix}`,
  paymentMethod: PaymentMethod.QR_NON_CASH,
  customerId: null,
  items: [{ productId: product.id, quantity: "1" }],
});
const qrPayment = await prisma.payment.findFirstOrThrow({
  where: { sourceId: qrSale.sale.id },
});
eq(qrPayment.method, PaymentMethod.QR_NON_CASH, "QR payment method");
eq(qrPayment.amount.toFixed(2), "250.00", "QR payment amount");

const returned = await processReturn(cashier, {
  sourceType: ReturnSourceType.SALE,
  sourceId: posSale.sale.id,
  reason: "Canonical operating-day cash return",
  idempotencyKey: `e2e-pos-return-${suffix}`,
  items: [{
    originalLineId: posSale.sale.items[0].id,
    quantity: "1",
    physicallyReturned: true,
    restockQuantity: "1",
  }],
});
eq(returned.refundAmount.toFixed(2), "250.00", "cash return refund");
const replayedReturn = await processReturn(cashier, {
  sourceType: ReturnSourceType.SALE,
  sourceId: posSale.sale.id,
  reason: "Canonical operating-day cash return",
  idempotencyKey: `e2e-pos-return-${suffix}`,
  items: [{
    originalLineId: posSale.sale.items[0].id,
    quantity: "1",
    physicallyReturned: true,
    restockQuantity: "1",
  }],
});
eq(replayedReturn.id, returned.id, "cash return replay");
eq(await prisma.cashMovement.count({
  where: { referenceType: "RETURN", referenceId: returned.id },
}), 1, "cash refund movement count");
storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "17", "store after QR sale and cash return");

const digits = suffix.replace(/\D/g, "").padEnd(7, "6").slice(0, 7);
const customer = await createCustomer(cashier, {
  phone: `981${digits}`,
  name: "Canonical E2E Customer",
  notes: "",
});

const order = await createCustomerOrder(cashier, {
  customerId: customer.id,
  addressText: "Canonical release address",
  deliveryCharge: "0",
  notes: "",
  idempotencyKey: `e2e-order-create-${suffix}`,
  items: [{ productId: product.id, quantity: "2" }],
});

await confirmCustomerOrder(cashier, order.id, {
  idempotencyKey: `e2e-order-confirm-${suffix}`,
});

storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "17", "onHand after COD confirmation");
eq(storeBalance.reserved.toString(), "2", "reserved after COD confirmation");
eq(storeBalance.onHand.sub(storeBalance.reserved).toString(), "15", "available after COD confirmation");

await packCustomerOrder(cashier, order.id, {
  idempotencyKey: `e2e-order-pack-${suffix}`,
});

const packedBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(packedBalance.onHand.toString(), "17", "onHand after pack");
eq(packedBalance.reserved.toString(), "2", "reserved after pack");

await dispatchCustomerOrder(cashier, order.id, {
  idempotencyKey: `e2e-order-dispatch-${suffix}`,
});

storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "15", "onHand after COD dispatch");
eq(storeBalance.reserved.toString(), "0", "reserved after COD dispatch");

const codMovementCount = await prisma.inventoryMovement.count({
  where: {
    referenceType: "CUSTOMER_ORDER",
    referenceId: order.id,
    quantityDelta: "-2",
  },
});
eq(codMovementCount, 1, "COD dispatch movement count");

await deliverCustomerOrder(cashier, order.id, {
  idempotencyKey: `e2e-order-deliver-${suffix}`,
});

storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "15", "onHand after COD delivery");

const delivered = await prisma.customerOrder.findUniqueOrThrow({
  where: { id: order.id },
});
const codPayment = await prisma.payment.findFirstOrThrow({
  where: { sourceId: order.id },
});
eq(delivered.status, "DELIVERED", "COD status");
eq(codPayment.status, "PAID", "COD payment status");

const loyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
  where: { customerId: customer.id },
});
eq(loyalty.pointBalance, 1, "loyalty point balance");
eq(loyalty.spendRemainder.toFixed(2), "0.00", "loyalty remainder");

const dateKey = getNepalOperatingDateKey();
await recordCashMovement(cashier, {
  operatingDate: dateKey,
  type: CashMovementType.OPENING_CASH,
  effect: null,
  amount: "1000.00",
  category: "OPENING_DRAWER",
  reason: "Canonical release opening cash",
  idempotencyKey: `e2e-opening-${suffix}`,
});
await recordCashMovement(cashier, {
  operatingDate: dateKey,
  type: CashMovementType.EXPENSE,
  effect: null,
  amount: "100.00",
  category: "RELEASE_TEST_EXPENSE",
  reason: "Canonical operating expense",
  idempotencyKey: `e2e-expense-${suffix}`,
});

const close = await closeOperatingDay(cashier, {
  operatingDate: dateKey,
  actualCash: "1900.00",
  notes: "Canonical operating-day exact drawer count",
  idempotencyKey: `e2e-close-${suffix}`,
});

eq(close.expectedCash.toFixed(2), "1900.00", "expected cash");
eq(close.actualCash.toFixed(2), "1900.00", "actual cash");
eq(close.variance.toFixed(2), "0.00", "cash variance");
const preview = await getDailyClosePreview(dateKey);
eq(preview.snapshot.cashRefunds.toFixed(2), "250.00", "cash refunds in close");
eq(preview.snapshot.qrNonCashSales.toFixed(2), "250.00", "QR sales in close");

const inventoryReconciliation = await reconcileInventoryBalance(
  product.id,
  storeLocation.id,
);
assert(inventoryReconciliation.matches, "inventory ledger must reconcile");

const loyaltyReconciliation = await reconcileLoyaltyAccount(customer.id);
assert(loyaltyReconciliation.matches, "loyalty ledger must reconcile");

await prisma.$disconnect();

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const reloaded = new PrismaClient({ adapter });

try {
  const [persistedStore, persistedClose, persistedLoyalty] = await Promise.all([
    reloaded.stockBalance.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId: product.id,
          locationId: storeLocation.id,
        },
      },
    }),
    reloaded.dailyClose.findUniqueOrThrow({ where: { id: close.id } }),
    reloaded.loyaltyAccount.findUniqueOrThrow({
      where: { customerId: customer.id },
    }),
  ]);

  eq(persistedStore.onHand.toString(), "15", "persisted store stock");
  eq(persistedClose.expectedCash.toFixed(2), "1900.00", "persisted expected cash");
  eq(persistedClose.variance.toFixed(2), "0.00", "persisted variance");
  eq(persistedLoyalty.pointBalance, 1, "persisted loyalty");
} finally {
  await reloaded.$disconnect();
}

restorePricingMock();

console.log(JSON.stringify({
  status: "ok",
  environment: "disposable local PostgreSQL",
  pricingSource: "Modern Trade test double",
  warehouseOnHand: "80",
  storeOnHand: "15",
  loyaltyPoints: 1,
  qrSale: "250.00",
  cashRefund: "250.00",
  expectedCash: "1900.00",
  actualCash: "1900.00",
  variance: "0.00",
}));
