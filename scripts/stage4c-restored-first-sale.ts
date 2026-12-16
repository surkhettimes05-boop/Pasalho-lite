import "../tests/setup-env";
import { randomUUID } from "node:crypto";
import { PaymentMethod, Role } from "../src/generated/prisma/client";
import { prisma } from "../src/lib/db";
import { reopenDailyClose } from "../src/modules/daily-close/daily-close.service";
import { finalizeSale } from "../src/modules/pos/pos.service";

const target = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" ||
  !["localhost", "127.0.0.1"].includes(target.hostname) ||
  !/^\/pasalho_restore_[0-9a-f]{10}$/.test(target.pathname)) {
  throw new Error("Restored first-sale drill requires a disposable local restore database.");
}

const ownerRecord = await prisma.user.findUniqueOrThrow({
  where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
});
const owner = { id: ownerRecord.id, name: ownerRecord.name, email: ownerRecord.email, role: Role.OWNER_ADMIN };
const cashier = { ...owner, role: Role.CASHIER_STORE };
const product = await prisma.product.findFirstOrThrow({ where: { sku: { startsWith: "FISCAL-" } } });
const series = await prisma.fiscalSeries.findFirstOrThrow({ where: { seriesKey: { startsWith: "review-" } } });
const priorNumber = series.lastNumber;
const close = await prisma.dailyClose.findFirstOrThrow({ where: { status: "CLOSED" }, orderBy: { createdAt: "desc" } });
const suffix = randomUUID();
await reopenDailyClose(owner, {
  closeId: close.id,
  reason: "Synthetic isolated recovery drill permits the first post-restore sale",
  idempotencyKey: `stage4c-reopen-${suffix}`,
});
const command = {
  idempotencyKey: `stage4c-first-sale-${suffix}`,
  paymentMethod: PaymentMethod.CASH,
  customerId: null,
  items: [{ productId: product.id, quantity: "1" }],
};
process.env.FISCAL_FOUNDATION_ENABLED = "true";
process.env.FISCAL_REVIEW_SERIES_KEY = series.seriesKey;
const first = await finalizeSale(cashier, command);
const replay = await finalizeSale(cashier, command);
if (first.sale.id !== replay.sale.id) throw new Error("First-sale retry created a duplicate sale");
const [payments, movements, invoices, invoice] = await Promise.all([
  prisma.payment.count({ where: { sourceId: first.sale.id } }),
  prisma.inventoryMovement.count({ where: { referenceType: "SALE", referenceId: first.sale.id } }),
  prisma.fiscalInvoice.count({ where: { saleId: first.sale.id } }),
  prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: first.sale.id } }),
]);
const outboxes = await prisma.cbmsReviewOutbox.count({ where: { invoiceId: invoice.id } });
if (payments !== 1 || movements !== 1 || invoices !== 1 || outboxes !== 1 ||
    invoice.internalNumber !== priorNumber + 1 || invoice.total.toFixed(2) !== first.sale.total.toFixed(2)) {
  throw new Error("First restored sale did not reconcile payment, stock, review number and mock outbox exactly once");
}
console.log(JSON.stringify({ status: "verified-post-restore-service-sale", saleId: first.sale.id,
  amount: first.sale.total.toFixed(2), payments, movements, reviewInvoices: invoices,
  priorNumber, newNumber: invoice.internalNumber, mockOutboxes: outboxes, replaySameSale: true }));
await prisma.$disconnect();
