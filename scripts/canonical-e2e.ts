import { founderPass } from "../tests/helpers/founder";
import "../tests/setup-env";
import { mock } from "node:test";
import { book, finance } from "../src/modules/reports/books";
import { reconcile } from "../src/modules/pos/checkout";
import { ownerReview } from "../src/modules/reports/owner-review";
import { rejects } from "node:assert/strict";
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
import { createCreator, enrollLiteMember } from "../src/modules/membership/membership.service";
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
import { CashMovementType } from "../src/generated/prisma/client";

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

const week = process.argv.includes("--week");
const days = week ? 7 : 1;
const start = Date.now() - (days-1)*86400000;
const firstDay = getNepalOperatingDateKey(new Date(start));
// Keep defaulted timestamps in step with the simulated application date.
// Only the freshly migrated throwaway database is eligible for the week fixture.
if (week && (await prisma.sale.count() || await prisma.inventoryMovement.count())) throw new Error("Week requires empty fixtures");
const timestampTables = ["InventoryMovement","CreatorCommissionEntry","CustomerOrder","Payment","PaymentAllocation"];
async function fixtureClock(timestamp?:Date) {
  for (const table of timestampTables) {
    const value = timestamp ? "TIMESTAMP '"+timestamp.toISOString().slice(0,23)+"'" : "CURRENT_TIMESTAMP";
    await prisma.$executeRawUnsafe('ALTER TABLE "' + table + '" ALTER COLUMN "createdAt" SET DEFAULT '+value);
  }
}
try {
for (let index=0; index<days; index++){
if(week) {
 const now=start+index*86400000;
 if(index===0)mock.timers.enable({apis:["Date"],now});
 else mock.timers.setTime(now);
 await fixtureClock(new Date(now));
}
const suffix = String(index+1)+randomUUID().slice(0, 7);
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
const storeLocation = await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });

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

await postPurchaseReceipt(owner, {
  supplierId: supplier.id,
  supplierReference: `E2E-REC-${suffix}`,
  notes: "Canonical first cost layer",
  idempotencyKey: `e2e-receipt-${suffix}`,
  items: [{ productId: product.id, quantity: "10", unitCost: "100.00" }],
});
await postPurchaseReceipt(owner, {
  supplierId: supplier.id,
  supplierReference: `E2E-REC2-${suffix}`,
  notes: "Canonical second cost layer",
  idempotencyKey: `e2e-receipt2-${suffix}`,
  items: [{ productId: product.id, quantity: "10", unitCost: "120.00" }],
});

let storeBalance = await prisma.stockBalance.findUniqueOrThrow({
  where: {
    productId_locationId: {
      productId: product.id,
      locationId: storeLocation.id,
    },
  },
});
eq(storeBalance.onHand.toString(), "20", "store after direct receipts");
eq(storeBalance.averageUnitCost?.toFixed(2) ?? "MISSING", "110.00", "store moving-average cost");

const posDigits = suffix.replace(/\D/g, "").padEnd(7, "5").slice(0, 7);
const posCustomer = await createCustomer(cashier, {
  phone: `980${posDigits}`,
  name: "Canonical POS Attribution Customer",
  notes: "",
});
const posCreator = await createCreator(owner, {
  code: `E2E${suffix}`.toUpperCase(),
  name: "Canonical Lite creator",
  phone: `970${posDigits}`,
});
const posMember = await enrollLiteMember(owner, {
  customerId: posCustomer.id,
  tier: "FOUNDING_1000",
  creatorCode: null,
  founderPass: await founderPass(posCustomer.id, posCreator.code),
  phoneVerified: true,
  verificationMethod: "IN_PERSON",
  verificationNote: "Canonical owner confirmed customer phone in person",
});

const posSale = await finalizeSale(cashier, {
  idempotencyKey: `e2e-pos-${suffix}`,
  paymentMethod: PaymentMethod.CASH,
  customerId: posCustomer.id,
  items: [{ productId: product.id, quantity: "3" }],
});

const posSaleItem = posSale.sale.items.find((item) => item.productId === product.id);
assert(posSaleItem, "POS sale item exists after finalization");
eq(posSaleItem.unitCostSnapshot?.toFixed(2) ?? "MISSING", "110.00", "POS sale-time unit cost snapshot");
eq(posSale.sale.membershipNumberSnapshot ?? "MISSING", posMember.membershipNumber ?? "MISSING", "Lite membership snapshot");
const posCreatorEarn = await prisma.creatorCommissionEntry.findUniqueOrThrow({
  where: { idempotencyKey: `creator-earn:SALE:${posSale.sale.id}` },
});
eq(posCreatorEarn.creatorId, posCreator.id, "Lite creator attribution");
eq(posCreatorEarn.eligibleSpend.toFixed(2), "750.00", "Lite creator eligible spend");
eq(posCreatorEarn.amount.toFixed(2), "7.50", "Lite creator 1 percent earn");
eq(await prisma.creatorAttributionOutbox.count({ where: { saleId: posSale.sale.id } }), 0, "no website creator outbox for new Lite sale");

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
  qrRef: "QR-"+suffix,
  customerId: null,
  items: [{ productId: product.id, quantity: "1" }],
});
const qrPayment = await prisma.payment.findFirstOrThrow({
  where: { sourceId: qrSale.sale.id },
});
eq(qrPayment.method, PaymentMethod.QR_NON_CASH, "QR payment method");
eq(qrPayment.amount.toFixed(2), "250.00", "QR payment amount");

const settlement=await reconcile(owner,getNepalOperatingDateKey(),
  "event,method,reference,amount,state\nSET-"+suffix+",QR,QR-"+suffix+",250.00,CONFIRMED");
eq(settlement.exceptions,0,"QR statement");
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
const creatorReversal = await prisma.creatorCommissionEntry.findUniqueOrThrow({
  where: { idempotencyKey: `creator-reversal:${returned.id}` },
});
eq(creatorReversal.amount.toFixed(2), "-2.50", "Lite creator return reversal");
eq(await prisma.creatorCommissionEntry.count({ where: { originSourceId: posSale.sale.id, eventType: "REVERSAL" } }), 1, "creator reversal replay count");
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
const blockedKey = `e2e-after-close-${suffix}`;
await rejects(finalizeSale(cashier, {
  idempotencyKey: blockedKey,
  paymentMethod: PaymentMethod.CASH,
  items: [{ productId: product.id, quantity: "1" }],
}), { code: "CASH_DAY_CLOSED" });
eq(await prisma.sale.count({ where: { idempotencyKey: blockedKey } }), 0, "sale after close");
await rejects(processReturn(cashier, {
  sourceType: ReturnSourceType.SALE, sourceId: posSale.sale.id, reason: "After close test",
  idempotencyKey: `e2e-after-close-return-${suffix}`,
  items: [{ originalLineId: posSale.sale.items[0].id, quantity: "1", physicallyReturned: true, restockQuantity: "1" }],
}), { code: "CASH_DAY_CLOSED" });
await rejects(recordCashMovement(cashier, {
  operatingDate: dateKey, type: CashMovementType.EXPENSE, effect: null, amount: "10.00",
  category: "TEST", reason: "After close test", idempotencyKey: `e2e-after-close-expense-${suffix}`,
}), { code: "CASH_DAY_CLOSED" });
const review = await ownerReview(Role.OWNER_ADMIN, dateKey, dateKey);
for (const [check, count] of Object.entries(review.issues)) eq(count, 0, check);
eq(review.valuation.weighted.toFixed(2), (1650*(index+1)).toFixed(2), "weighted store value");
eq(review.valuation.reference.toFixed(2), (1500*(index+1)).toFixed(2), "reference value");
eq(review.summary.cost.toFixed(2), "550.00", "net cost of five units");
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

if(week){
 const post=()=>book(owner,dateKey,dateKey,{op:"post"});
 await post();
 await post();
 const transfer=await book(owner,dateKey,dateKey,{op:"journal",id:randomUUID(),debit:"Bank",credit:"Merchant",amount:"250",memo:"Synthetic QR deposit "+suffix});
 await book(owner,dateKey,dateKey,{op:"match",key:transfer,reference:"BANK-"+suffix,amount:"250",side:"IN"});
 const report=await finance(owner.role,dateKey,dateKey,"Sources");
 for(const [key,count] of Object.entries(report.checks))eq(count,0,key);
 assert(!report.more && report.rows.length>0 && report.rows.every(row=>row.posted===row.amount),"Source tie");
 eq(report.statements["Net sales"].toNumber(),1250,"daily income");
 eq(report.statements["Gross profit"].toNumber(),700,"daily margin");
 eq(report.statements["Cash change"].toNumber(),900,"drawer movement");
 eq(report.statements["Period result before tax"].toNumber(),595,"commission and expenses");
 if(index===days-1){
 const full=await finance(owner.role,firstDay,dateKey,"Journal",1,true);
 eq(full.statements["Balance difference"].toNumber(),0,"trial balance");
 eq(full.statements["Period result before tax"].toNumber(),4165,"weekly result");
 eq(full.trial.find(r=>r.code==="Inventory")!.closing.toNumber(),11550,"stock to ledger");
 eq(await prisma.dailyClose.count({where:{variance:0}}),7,"daily closes");
 console.log(JSON.stringify({days,firstDay,dateKey,net:full.statements["Net sales"],profit:full.statements["Period result before tax"],entries:full.rows.length,checks:full.checks}));
 }
}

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

console.log(JSON.stringify({
  status: "ok",
  dateKey, environment: "disposable local PostgreSQL",
  pricingSource: "Lite local catalog",
  storeOnHand: "15",
  loyaltyPoints: 1,
  qrSale: "250.00",
  cashRefund: "250.00",
  expectedCash: "1900.00",
  actualCash: "1900.00",
  variance: "0.00",
}));

}
} finally {
 if(week){ mock.timers.reset(); await fixtureClock(); }
 await prisma.$disconnect();
}
