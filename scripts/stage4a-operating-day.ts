import "../tests/setup-env";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { CashMovementType, PaymentMethod, Prisma, ReturnSourceType, Role, TaxClassification } from "../src/generated/prisma/client";
import { prisma } from "../src/lib/db";
import { getNepalOperatingDateKey } from "../src/lib/time";
import { recordCashMovement } from "../src/modules/cash/cash.service";
import { createCustomer } from "../src/modules/customers/customer.service";
import { closeOperatingDay } from "../src/modules/daily-close/daily-close.service";
import { getReviewDocument } from "../src/modules/fiscal/fiscal-document";
import { enrollLiteMember, saveMemberPriceRule } from "../src/modules/membership/membership.service";
import { finalizeSale } from "../src/modules/pos/pos.service";
import { createProduct } from "../src/modules/products/product.service";
import { postPurchaseReceipt } from "../src/modules/receiving/receipt.service";
import { createSupplier } from "../src/modules/receiving/supplier.service";
import { getFiscalReviewReport } from "../src/modules/reports/fiscal-review-report.service";
import { processReturn } from "../src/modules/returns/return.service";
import { configureProductTaxClassification, createTaxRateVersion } from "../src/modules/tax/tax-config.service";
import { installModernPricingMock } from "../tests/helpers/modern-pricing-mock";

const target = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(target.hostname) ||
    !/^\/pasalho_isolated_[0-9a-f]{10}$/.test(target.pathname)) {
  throw new Error("Stage 4A rehearsal requires a generated disposable local database");
}
const thresholds = { sequentialP95Ms: 2000, concurrentBatchMs: 15000, concurrentAccepted: 10,
  reportMs: 5000, peakRssMb: 1024 };
const uid = randomUUID().slice(0, 8);
const money = (value: Prisma.Decimal) => value.toFixed(2);
const sum = (values: Prisma.Decimal[]) => values.reduce((total, value) => total.add(value), new Prisma.Decimal(0));
function expect(actual: string | number | boolean, expected: string | number | boolean, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, received ${actual}`);
}
function percentile(values: number[], percent: number) {
  const ordered = [...values].sort((a, b) => a - b);
  return Math.round(ordered[Math.ceil(ordered.length * percent / 100) - 1] ?? 0);
}
async function rejected(work: () => Promise<unknown>, label: string) {
  try { await work(); } catch { return; }
  throw new Error(`${label} unexpectedly succeeded`);
}

const restoreMock = installModernPricingMock();
let peakRssMb = process.memoryUsage().rss / 1024 / 1024;
const sampler = setInterval(() => { peakRssMb = Math.max(peakRssMb, process.memoryUsage().rss / 1024 / 1024); }, 100);
try {
  const ownerRecord = await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() } });
  const owner = { id: ownerRecord.id, name: ownerRecord.name, email: ownerRecord.email, role: Role.OWNER_ADMIN };
  const cashier = { ...owner, role: Role.CASHIER_STORE };
  const store = await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });
  const seriesKey = `stage4a-${uid}`;
  await prisma.fiscalSeries.create({ data: { seriesKey, storeLocationId: store.id } });
  await createTaxRateVersion(owner, { classification: TaxClassification.TAXABLE, effectiveFrom: new Date("2020-01-01"),
    ratePercent: "12.5000", evidence: "Synthetic Stage 4A arithmetic only" });
  const specs = [
    { code: "TAX", price: "100.00", cost: "50.00", classification: TaxClassification.TAXABLE, quantity: "130" },
    { code: "EXEMPT", price: "80.00", cost: "30.00", classification: TaxClassification.EXEMPT, quantity: "20" },
    { code: "ZERO", price: "40.00", cost: "10.00", classification: TaxClassification.ZERO_RATED, quantity: "20" },
    { code: "UNKNOWN", price: "25.00", cost: "10.00", classification: TaxClassification.UNCLASSIFIED, quantity: "20" },
  ];
  const products = [];
  for (const spec of specs) {
    const product = await createProduct(owner, { sku: `S4A-${spec.code}-${uid}`, barcode: "", name: `Synthetic ${spec.code}`,
      category: "Audit fixture", unit: "pcs", costPrice: spec.cost, sellingPrice: spec.price,
      mrp: spec.price, warehouseMinStock: "0", storeMinStock: "0", active: true });
    products.push(product);
    if (spec.classification !== TaxClassification.UNCLASSIFIED) {
      await configureProductTaxClassification(owner, product.id, spec.classification, "Synthetic Stage 4A classification only");
    }
  }
  const [taxable, exempt, zero, unknown] = products;
  const supplier = await createSupplier(owner, { name: `Synthetic supplier ${uid}`, phone: "", notes: "Audit fixture" });
  const receiptCommand = { supplierId: supplier.id, supplierReference: `S4A-${uid}`, notes: "Direct store receiving",
    idempotencyKey: `stage4a-receipt-${uid}`, items: products.map((product, index) => ({ productId: product.id,
      quantity: specs[index].quantity, unitCost: specs[index].cost })) };
  const receipt = await postPurchaseReceipt(owner, receiptCommand);
  expect((await postPurchaseReceipt(owner, receiptCommand)).id, receipt.id, "receipt replay");
  const customer = await createCustomer(cashier, { phone: `98${uid.replace(/\D/g, "").padEnd(8, "4").slice(0, 8)}`,
    name: "Synthetic member", notes: "" });
  await enrollLiteMember(owner, { customerId: customer.id, tier: "REGISTERED_MEMBER", creatorCode: null,
    phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Synthetic audit fixture" });
  await saveMemberPriceRule(owner, { productId: taxable.id, tier: "REGISTERED_MEMBER", channel: "POS",
    memberPrice: "90.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });
  process.env.FISCAL_FOUNDATION_ENABLED = "true";
  process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
  const cashCommand = { idempotencyKey: `stage4a-cash-${uid}`, paymentMethod: PaymentMethod.CASH, customerId: customer.id,
    items: [taxable, exempt, zero].map((product) => ({ productId: product.id, quantity: "1" })) };
  const cash = await finalizeSale(cashier, cashCommand);
  expect(money(cash.sale.total), "210.00", "discounted mixed cash sale");
  expect(money(cash.sale.discountTotal), "10.00", "member discount");
  expect((await finalizeSale(cashier, cashCommand)).sale.id, cash.sale.id, "sale replay");
  await rejected(() => configureProductTaxClassification(cashier, unknown.id, TaxClassification.TAXABLE, "unauthorized"), "cashier tax configuration");
  const salesBefore = await prisma.sale.count();
  await rejected(() => finalizeSale(cashier, { idempotencyKey: `stage4a-unclassified-${uid}`,
    paymentMethod: PaymentMethod.CASH, items: [{ productId: unknown.id, quantity: "1" }] }), "unclassified fiscal capture");
  expect(await prisma.sale.count(), salesBefore, "unclassified rollback");
  const qr = await finalizeSale(cashier, { idempotencyKey: `stage4a-qr-${uid}`,
    paymentMethod: PaymentMethod.QR_NON_CASH, items: [{ productId: taxable.id, quantity: "1" }] });
  process.env.FISCAL_FOUNDATION_ENABLED = "false";
  const ordinary = await finalizeSale(cashier, { idempotencyKey: `stage4a-ordinary-${uid}`,
    paymentMethod: PaymentMethod.CASH, items: [{ productId: unknown.id, quantity: "1" }] });
  expect(money(ordinary.sale.total), "25.00", "ordinary POS with review gate off");
  process.env.FISCAL_FOUNDATION_ENABLED = "true";
  const returned = await processReturn(cashier, { sourceType: ReturnSourceType.SALE, sourceId: cash.sale.id,
    reason: "Synthetic partial return", idempotencyKey: `stage4a-return-${uid}`,
    items: [{ originalLineId: cash.sale.items.find((item) => item.productId === taxable.id)!.id,
      quantity: "1", physicallyReturned: true, restockQuantity: "1" }] });
  expect(money(returned.refundAmount), "90.00", "original discounted refund");
  const initialInvoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: cash.sale.id } });
  expect(money(initialInvoice.taxAmount!), "10.00", "mixed sale inclusive VAT");
  await getReviewDocument(owner, initialInvoice.id);
  await rejected(() => prisma.fiscalInvoice.update({ where: { id: initialInvoice.id }, data: { total: initialInvoice.total } }), "direct invoice update");
  await rejected(() => prisma.fiscalInvoice.delete({ where: { id: initialInvoice.id } }), "direct invoice deletion");
  const rate = await prisma.taxRateVersion.findFirstOrThrow();
  await rejected(() => prisma.taxRateVersion.update({ where: { id: rate.id }, data: { ratePercent: "1" } }), "direct tax-rate update");

  const sequentialMs: number[] = [];
  for (let index = 0; index < 100; index++) {
    const started = performance.now();
    await finalizeSale(cashier, { idempotencyKey: `stage4a-volume-${uid}-${index}`, paymentMethod: PaymentMethod.QR_NON_CASH,
      items: [{ productId: taxable.id, quantity: "1" }] });
    sequentialMs.push(performance.now() - started);
  }
  const concurrencyStarted = performance.now();
  const concurrent = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => finalizeSale(cashier,
    { idempotencyKey: `stage4a-concurrent-${uid}-${index}`, paymentMethod: PaymentMethod.QR_NON_CASH,
      items: [{ productId: taxable.id, quantity: "1" }] })));
  const concurrentMs = performance.now() - concurrencyStarted;
  const accepted = concurrent.filter((result) => result.status === "fulfilled").length;
  const concurrentFailures = concurrent.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => { const error = result.reason as { code?: string; message?: string };
      return { code: error.code ?? "UNKNOWN", message: error.message?.slice(0, 120) ?? "" }; });

  const dateKey = getNepalOperatingDateKey();
  await recordCashMovement(cashier, { operatingDate: dateKey, type: CashMovementType.OPENING_CASH, effect: null,
    amount: "1000.00", category: "OPENING_DRAWER", reason: "Stage 4A synthetic opening", idempotencyKey: `stage4a-open-${uid}` });
  await recordCashMovement(cashier, { operatingDate: dateKey, type: CashMovementType.EXPENSE, effect: null,
    amount: "20.00", category: "AUDIT_EXPENSE", reason: "Stage 4A synthetic expense", idempotencyKey: `stage4a-expense-${uid}` });
  const close = await closeOperatingDay(cashier, { operatingDate: dateKey, actualCash: "1125.00",
    notes: "Synthetic Stage 4A exact drawer", idempotencyKey: `stage4a-close-${uid}` });
  expect(money(close.expectedCash), "1125.00", "cash closing balance");
  expect(money(close.variance), "0.00", "cash variance");
  const saleIds = [cash.sale.id, qr.sale.id, ordinary.sale.id];
  const sales = await prisma.sale.findMany({ where: { id: { in: saleIds } }, include: { items: true } });
  expect(sales.length, 3, "fixture sale persistence");
  const payments = await prisma.payment.findMany({ where: { sourceType: "SALE" } });
  expect(payments.length, 103 + accepted, "one payment per sale");
  expect(money(sum(payments.filter((payment) => payment.method === PaymentMethod.CASH).map((payment) => payment.amount))), "235.00", "cash sale payments");
  expect(money(sum(payments.filter((payment) => payment.method === PaymentMethod.QR_NON_CASH).map((payment) => payment.amount))),
    `${(101 + accepted) * 100}.00`, "mock QR payment records");
  expect(money(sum(payments.map((payment) => payment.refundedAmount))), "90.00", "refund payment projection");
  const invoices = await prisma.fiscalInvoice.findMany({ include: { items: true } });
  expect(invoices.length, 102 + accepted, "fiscal review invoice count");
  expect(await prisma.cbmsReviewOutbox.count(), invoices.length, "transactional mock outbox count");
  expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber, invoices.length, "gapless internal review sequence");
  expect(money(sum(invoices.map((invoice) => invoice.total))), `${210 + (101 + accepted) * 100}.00`, "immutable invoice gross");
  expect(money(sum(invoices.map((invoice) => invoice.taxAmount!))), new Prisma.Decimal(10).add(new Prisma.Decimal("11.11").mul(101 + accepted)).toFixed(2), "immutable invoice VAT");
  const adjustment = await prisma.fiscalTaxReturnAdjustment.findFirstOrThrow({ where: { returnItem: { returnId: returned.id } } });
  expect(money(adjustment.taxAmountAdjustment), "10.00", "original tax snapshot return adjustment");
  const stock = [];
  for (let index = 0; index < products.length; index++) {
    const product = products[index];
    const balance = await prisma.stockBalance.findUniqueOrThrow({ where: { productId_locationId: { productId: product.id, locationId: store.id } } });
    const movements = await prisma.inventoryMovement.findMany({ where: { productId: product.id, locationId: store.id } });
    const movementSum = sum(movements.map((movement) => movement.quantityDelta));
    expect(money(balance.onHand), money(movementSum), `stock ledger ${specs[index].code}`);
    const expected = index === 0 ? new Prisma.Decimal(29 - accepted) : new Prisma.Decimal(19);
    expect(money(balance.onHand), money(expected), `closing stock ${specs[index].code}`);
    stock.push({ sku: specs[index].code, opening: "0", purchases: specs[index].quantity, closing: money(balance.onHand), movementCount: movements.length });
  }
  const reportStarted = performance.now();
  const report = await getFiscalReviewReport(owner, { kind: "DAY", startDateKey: dateKey, endDateKey: dateKey });
  const reportMs = Math.round(performance.now() - reportStarted);
  expect(report.salesRegister.length, 103 + accepted, "report sale count");
  expect(report.summary.saleGross, `${235 + (101 + accepted) * 100}.00`, "report sales gross");
  expect(report.summary.purchaseGross, "7500.00", "report purchase gross");
  expect(report.summary.unclassifiedNonFiscalGross, "25.00", "report unclassified ordinary sale");
  expect(report.summary.outputVatBeforeNotes, money(sum(invoices.map((invoice) => invoice.taxAmount!))), "report gross VAT");
  expect(report.summary.reviewCreditVat, "10.00", "report credit VAT");
  expect(report.summary.reviewOutputVatAfterNotes,
    sum(invoices.map((invoice) => invoice.taxAmount!)).sub(10).toFixed(2), "report net review VAT");
  expect(report.cashRegister[0].expectedCash, "1125.00", "report cash balance");
  if (report.discrepancies.length) console.log("Review report discrepancies:", JSON.stringify(report.discrepancies));
  expect(report.discrepancies.length, 0, "report discrepancy count");
  const sequence = report.sequenceRegister.find((row) => row.series === seriesKey);
  if (!sequence) throw new Error("Missing review sequence report");
  expect(sequence.missingCount, 0, "missing review numbers");
  expect(sequence.duplicateCount, 0, "duplicate review numbers");
  const databaseSize = await prisma.$queryRaw<Array<{ bytes: bigint }>>`SELECT pg_database_size(current_database()) AS bytes`;
  const metrics = { sequentialP50Ms: percentile(sequentialMs, 50), sequentialP95Ms: percentile(sequentialMs, 95),
    sequentialMaxMs: Math.round(Math.max(...sequentialMs)), concurrentBatchMs: Math.round(concurrentMs),
    reportMs, peakRssMb: Math.round(peakRssMb), databaseSizeMb: Math.round(Number(databaseSize[0].bytes) / 1024 / 1024) };
  const thresholdPass = accepted === thresholds.concurrentAccepted && metrics.sequentialP95Ms <= thresholds.sequentialP95Ms &&
    metrics.concurrentBatchMs <= thresholds.concurrentBatchMs && reportMs <= thresholds.reportMs &&
    metrics.peakRssMb <= thresholds.peakRssMb;
  console.log(JSON.stringify({ status: thresholdPass ? "VERIFIED_PASS" : "PERFORMANCE_THRESHOLD_FAILED", fixture: "synthetic-only",
    thresholds, metrics, concurrentAccepted: accepted, concurrentRejected: 10 - accepted, concurrentFailures,
    stock, sales: 103 + accepted, payments: payments.length, cashSales: "235.00", qrSales: `${(101 + accepted) * 100}.00`,
    refund: "90.00", expense: "20.00", openingCash: "1000.00", closingCash: money(close.expectedCash),
    fiscalInvoices: invoices.length, outputVatGross: money(sum(invoices.map((invoice) => invoice.taxAmount!))),
    returnVatAdjustment: "10.00", cbmsMockOutbox: await prisma.cbmsReviewOutbox.count(),
    reportRows: report.salesRegister.length }));
  if (!thresholdPass) throw new Error("Stage 4A provisional performance threshold exceeded");
} finally {
  clearInterval(sampler);
  delete process.env.FISCAL_FOUNDATION_ENABLED;
  delete process.env.FISCAL_REVIEW_SERIES_KEY;
  restoreMock();
  await prisma.$disconnect();
}
