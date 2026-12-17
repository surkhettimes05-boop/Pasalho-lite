import { randomUUID } from "node:crypto";
import { PaymentMethod, PaymentSourceType, PaymentStatus, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getNepalOperatingDateKey } from "@/lib/time";
import { createProduct } from "@/modules/products/product.service";
import { getFiscalReviewReport } from "@/modules/reports/fiscal-review-report.service";

if (process.env.APP_ENV !== "test" || !["127.0.0.1", "localhost"].includes(new URL(process.env.DATABASE_URL ?? "").hostname)) {
  throw new Error("Report volume proof requires a disposable local test database.");
}
const owner = await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() } });
const actor = { id: owner.id, name: owner.name, email: owner.email, role: owner.role };
const store = await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });
const product = await createProduct(actor, { sku: `REPORT-VOLUME-${randomUUID().slice(0, 8)}`,
  barcode: "", name: "Synthetic report volume item", category: "Test", unit: "pcs",
  costPrice: "50.00", sellingPrice: "100.00", mrp: "100.00",
  warehouseMinStock: "0", storeMinStock: "0", active: true });
const timestamp = new Date();
const prefix = randomUUID().slice(0, 8);
const ids = Array.from({ length: 1000 }, () => randomUUID());
// This disposable fixture measures register read volume. It does not model
// physical stock or exercise the POS posting workflow, which has its own tests.
await prisma.$transaction(async (tx) => {
  await tx.sale.createMany({ data: ids.map((id, index) => ({
    id, receiptNumber: `REPORT-${prefix}-${index}`, storeLocationId: store.id,
    subtotal: new Prisma.Decimal(100), discountTotal: new Prisma.Decimal(0),
    total: new Prisma.Decimal(100), finalizedAt: timestamp, finalizedByUserId: owner.id,
    idempotencyKey: `report-volume-${prefix}-${index}`,
  })) });
  await tx.saleItem.createMany({ data: ids.map((saleId) => ({
    id: randomUUID(), saleId, productId: product.id, skuSnapshot: product.sku,
    productNameSnapshot: product.name, quantity: new Prisma.Decimal(1),
    unitPrice: new Prisma.Decimal(100), discountAmount: new Prisma.Decimal(0),
    lineTotal: new Prisma.Decimal(100),
  })) });
  await tx.payment.createMany({ data: ids.map((sourceId, index) => ({
    id: randomUUID(), sourceType: PaymentSourceType.SALE, sourceId,
    method: PaymentMethod.CASH, status: PaymentStatus.PAID,
    amount: new Prisma.Decimal(100), refundedAmount: new Prisma.Decimal(0),
    collectedAt: timestamp, recordedByUserId: owner.id,
    idempotencyKey: `report-payment-${prefix}-${index}`,
  })) });
}, { timeout: 30_000 });
const day = getNepalOperatingDateKey(timestamp);
const started = performance.now();
const report = await getFiscalReviewReport(actor, { kind: "DAY", startDateKey: day, endDateKey: day });
const durationMs = performance.now() - started;
if (report.salesRegister.length !== 1000 || report.summary.saleGross !== "100000.00" ||
    report.discrepancies.length !== 0 || durationMs > 10_000) {
  throw new Error(`Report volume proof failed: ${JSON.stringify({ rows: report.salesRegister.length,
    gross: report.summary.saleGross, discrepancies: report.discrepancies.length, durationMs })}`);
}
console.log(JSON.stringify({ status: "ok", syntheticSales: 1000, saleItems: 1000,
  payments: 1000, reportRows: report.salesRegister.length, durationMs: Math.round(durationMs) }));
