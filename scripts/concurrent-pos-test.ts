import "../tests/setup-env";
import { randomUUID } from "node:crypto";
import { PaymentMethod, Role } from "../src/generated/prisma/client";
import { BusinessError } from "../src/lib/business-error";
import { prisma } from "../src/lib/db";
import { finalizeSale } from "../src/modules/pos/pos.service";
import { createProduct } from "../src/modules/products/product.service";
import { postPurchaseReceipt } from "../src/modules/receiving/receipt.service";
import { createSupplier } from "../src/modules/receiving/supplier.service";

const database = new URL(process.env.DATABASE_URL || "");
if (
  process.env.APP_ENV !== "test" ||
  !["localhost", "127.0.0.1"].includes(database.hostname) ||
  !/^\/pasalho_isolated_[0-9a-f]{10}$/.test(database.pathname)
) {
  throw new Error("Concurrent POS verification requires a generated local isolated database.");
}

const owner = await prisma.user.findUniqueOrThrow({
  where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
});
const actor = { id: owner.id, name: owner.name, email: owner.email, role: Role.OWNER_ADMIN };
const suffix = randomUUID().slice(0, 8);
const product = await createProduct(actor, {
  sku: `RACE-${suffix}`,
  barcode: `RACE${suffix.replace(/\D/g, "").padEnd(10, "7")}`,
  name: "Concurrent sale last unit",
  category: "Release Test",
  unit: "pcs",
  costPrice: "100.00",
  sellingPrice: "250.00",
  mrp: "275.00",
  warehouseMinStock: "0",
  storeMinStock: "0",
  active: true,
});
const supplier = await createSupplier(actor, {
  name: `Concurrent Supplier ${suffix}`,
  phone: "",
  notes: "Release verification",
});
await postPurchaseReceipt(actor, {
  supplierId: supplier.id,
  supplierReference: `RACE-REC-${suffix}`,
  notes: "Last unit concurrency check",
  idempotencyKey: `race-receipt-${suffix}`,
  items: [{ productId: product.id, quantity: "1", unitCost: "100.00" }],
});

const keys = [`race-sale-a-${suffix}`, `race-sale-b-${suffix}`];
const outcomes = await Promise.allSettled(
  keys.map((idempotencyKey) =>
    finalizeSale(actor, {
      idempotencyKey,
      paymentMethod: PaymentMethod.CASH,
      items: [{ productId: product.id, quantity: "1" }],
    }),
  ),
);
const winners = outcomes.filter((outcome) => outcome.status === "fulfilled");
const losers = outcomes.filter((outcome) => outcome.status === "rejected");
if (winners.length !== 1 || losers.length !== 1) {
  throw new Error(`Expected one successful sale and one rejected sale, got ${winners.length}/${losers.length}.`);
}
const rejected = (losers[0] as PromiseRejectedResult).reason;
if (!(rejected instanceof BusinessError) || rejected.code !== "INSUFFICIENT_STOCK") {
  throw new Error(`Concurrent sale failed for an unexpected reason: ${String(rejected)}.`);
}

const store = await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });
const [balance, sales, movements, payments] = await Promise.all([
  prisma.stockBalance.findUniqueOrThrow({
    where: { productId_locationId: { productId: product.id, locationId: store.id } },
  }),
  prisma.sale.count({ where: { idempotencyKey: { in: keys } } }),
  prisma.inventoryMovement.count({ where: { productId: product.id, referenceType: "SALE" } }),
  prisma.payment.count({ where: { idempotencyKey: { in: keys.map((key) => `pos-payment:${key}`) } } }),
]);
if (balance.onHand.toString() !== "0" || sales !== 1 || movements !== 1 || payments !== 1) {
  throw new Error(
    `Concurrent sale integrity failed: stock=${balance.onHand}, sales=${sales}, movements=${movements}, payments=${payments}.`,
  );
}
console.log("Concurrent POS last-unit check passed: one sale, one payment, one movement, zero remaining stock.");
await prisma.$disconnect();
