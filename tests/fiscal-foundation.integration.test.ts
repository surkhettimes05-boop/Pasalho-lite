import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InputVatEligibility, PaymentMethod, Prisma, ReturnSourceType, Role, TaxClassification } from "@/generated/prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { captureFiscalReviewInvoice, fiscalReviewSeriesKey } from "@/modules/fiscal/fiscal-review.service";
import { getReviewDocument, reviewHash, searchReviewDocuments } from "@/modules/fiscal/fiscal-document";
import { renderReviewInvoice } from "@/modules/fiscal/fiscal-review-template";
import { configureReviewProfile, createReviewDebitNote, handoffReviewPrint, recordReviewReprint } from "@/modules/fiscal/fiscal-review-operations";
import { adjustInventory } from "@/modules/inventory/inventory.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { createCustomer } from "@/modules/customers/customer.service";
import { createCreator, enrollLiteMember, saveMemberPriceRule } from "@/modules/membership/membership.service";
import { quotePosPricing } from "@/modules/pricing/pricing.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { createSupplier } from "@/modules/receiving/supplier.service";
import { processReturn } from "@/modules/returns/return.service";
import { configureProductTaxClassification, createTaxRateVersion } from "@/modules/tax/tax-config.service";
import { installModernPricingMock } from "./helpers/modern-pricing-mock";
import { getNepalOperatingDateKey } from "@/lib/time";
import { getFiscalReviewReport } from "@/modules/reports/fiscal-review-report.service";
import { createFiscalReviewExport } from "@/modules/reports/fiscal-review-export";
import { createLoopbackMockAdapter } from "@/modules/cbms/cbms-review-adapter";
import { addCbmsManualReview, getCbmsReviewDashboard, processCbmsReviewQueue, recoverExpiredCbmsClaims } from "@/modules/cbms/cbms-review.service";
import { startMockCbmsServer } from "../scripts/mock-cbms-server.mjs";

const suffix = randomUUID().slice(0, 8);
const seriesKey = `review-${suffix}`;
let owner: SessionUser;
let cashier: SessionUser;
let storeId: string;
let productId: string;
let restorePricingMock: (() => void) | undefined;

beforeAll(async () => {
  restorePricingMock = installModernPricingMock();
  const user = await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() } });
  owner = { id: user.id, name: user.name, email: user.email, role: user.role };
  cashier = { ...owner, role: Role.CASHIER_STORE };
  storeId = (await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } })).id;
  const product = await createProduct(owner, {
    sku: `FISCAL-${suffix}`, barcode: "", name: "Fiscal review test product",
    category: "Test", unit: "pcs", costPrice: "50.00", sellingPrice: "100.00",
    mrp: "100.00", warehouseMinStock: "0", storeMinStock: "0", active: true,
  });
  productId = product.id;
  await configureProductTaxClassification(owner, product.id, TaxClassification.TAXABLE, "Synthetic fiscal foundation test classification");
  await createTaxRateVersion(owner, {
    classification: TaxClassification.TAXABLE,
    effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
    ratePercent: "12.5000",
    evidence: "Synthetic fiscal foundation test rate",
  });
  await adjustInventory(owner, {
    productId, locationId: storeId, direction: "IN", quantity: "30",
    reason: "Fiscal foundation disposable test stock", idempotencyKey: `fiscal-stock-${suffix}`,
  });
  if (process.env.MIGRATION_DATABASE_URL) {
    const migration = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await migration.connect();
    try {
      await migration.query(
        'INSERT INTO "FiscalSeries"("id", "seriesKey", "storeLocationId") VALUES ($1, $2, $3)',
        [randomUUID(), seriesKey, storeId],
      );
    } finally {
      await migration.end();
    }
  } else {
    await prisma.fiscalSeries.create({ data: { seriesKey, storeLocationId: storeId } });
  }
});

afterAll(() => {
  delete process.env.FISCAL_FOUNDATION_ENABLED;
  delete process.env.FISCAL_REVIEW_SERIES_KEY;
  delete process.env.CBMS_SIMULATION_ENABLED;
  restorePricingMock?.();
});

function input(key: string) {
  return {
    idempotencyKey: `fiscal-${key}-${suffix}`,
    paymentMethod: PaymentMethod.CASH,
    items: [{ productId, quantity: "1" }],
  };
}

describe("fiscal review foundation", () => {
  it("refuses the review gate in production", () => {
    const previousEnvironment = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    try {
      expect(() => fiscalReviewSeriesKey()).toThrow("restricted to test and staging");
    } finally {
      process.env.APP_ENV = previousEnvironment;
      delete process.env.FISCAL_FOUNDATION_ENABLED;
      delete process.env.FISCAL_REVIEW_SERIES_KEY;
    }
  });

  it("leaves POS unchanged with the default-off gate", async () => {
    delete process.env.FISCAL_FOUNDATION_ENABLED;
    const result = await finalizeSale(cashier, input("off"));
    expect(await prisma.fiscalInvoice.count({ where: { saleId: result.sale.id } })).toBe(0);
    expect(result.sale.total.toFixed(2)).toBe("100.00");
  });

  it("captures an immutable snapshot in the POS transaction and replays once", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    const command = input("one");
    const result = await finalizeSale(cashier, command);
    const replay = await finalizeSale(cashier, command);
    expect(replay.sale.id).toBe(result.sale.id);
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({
      where: { saleId: result.sale.id }, include: { items: true },
    });
    expect(invoice.recordStatus).toBe("REVIEW_ONLY");
    expect(invoice.internalNumber).toBe(1);
    expect(invoice.total.toFixed(2)).toBe("100.00");
    expect(invoice.items).toHaveLength(1);
    expect(invoice.items[0].skuSnapshot).toBe(`FISCAL-${suffix}`.toUpperCase());
    expect(invoice.items[0].lineTotal.toFixed(2)).toBe("100.00");
    expect(await prisma.fiscalInvoice.count({ where: { saleId: result.sale.id } })).toBe(1);
    const outbox = await prisma.cbmsReviewOutbox.findUniqueOrThrow({ where: { invoiceId: invoice.id } });
    expect(outbox.status).toBe("PENDING");
    expect(outbox.documentSha256).toBe((await prisma.fiscalReviewDocument.findUniqueOrThrow({ where: { invoiceId: invoice.id } })).sha256);
    expect(await prisma.cbmsReviewOutbox.count({ where: { invoiceId: invoice.id } })).toBe(1);
    const captureAudit = await prisma.auditLog.findMany({ where: { action: "FISCAL_REVIEW_INVOICE_CAPTURED", entityId: invoice.id } });
    expect(captureAudit).toHaveLength(1);
    expect(captureAudit[0].afterData).toMatchObject({ saleId: result.sale.id, internalNumber: 1, total: "100.00", taxAmount: "11.11" });

    await expect(prisma.fiscalInvoice.update({ where: { id: invoice.id }, data: { total: "1.00" } })).rejects.toThrow();
    await expect(prisma.fiscalInvoiceItem.delete({ where: { id: invoice.items[0].id } })).rejects.toThrow();
    await prisma.product.update({ where: { id: productId }, data: { sellingPrice: "120.00" } });
    expect((await prisma.fiscalInvoiceItem.findUniqueOrThrow({ where: { id: invoice.items[0].id } })).lineTotal.toFixed(2)).toBe("100.00");
    await prisma.product.update({ where: { id: productId }, data: { sellingPrice: "100.00" } });
  });

  it("rolls back sale, payment, stock and number when the series is unavailable", async () => {
    const documentCount = await prisma.fiscalReviewDocument.count();
    const before = await prisma.stockBalance.findUniqueOrThrow({
      where: { productId_locationId: { productId, locationId: storeId } },
    });
    process.env.FISCAL_REVIEW_SERIES_KEY = `missing-${suffix}`;
    const command = input("missing");
    await expect(finalizeSale(cashier, command)).rejects.toMatchObject({ code: "FISCAL_REVIEW_SERIES_MISSING" });
    expect(await prisma.sale.count({ where: { idempotencyKey: command.idempotencyKey } })).toBe(0);
    expect(await prisma.payment.count({ where: { idempotencyKey: `pos-payment:${command.idempotencyKey}` } })).toBe(0);
    expect((await prisma.stockBalance.findUniqueOrThrow({
      where: { productId_locationId: { productId, locationId: storeId } },
    })).onHand.toString()).toBe(before.onHand.toString());
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(1);
    expect(await prisma.fiscalReviewDocument.count()).toBe(documentCount);
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
  });

  it("reuses a rolled-back number and serializes concurrent POS sales", async () => {
    const prior = await prisma.sale.findUniqueOrThrow({
      where: { idempotencyKey: `fiscal-off-${suffix}` }, include: { items: true },
    });
    await expect(prisma.$transaction(async (tx) => {
      await captureFiscalReviewInvoice(tx, prior, PaymentMethod.CASH, owner.id, seriesKey);
      throw new Error("simulate checkout rollback");
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })).rejects.toThrow("simulate checkout rollback");
    expect(await prisma.fiscalInvoice.count({ where: { saleId: prior.id } })).toBe(0);
    expect(await prisma.cbmsReviewOutbox.count({ where: { invoice: { saleId: prior.id } } })).toBe(0);
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(1);

    const [a, b] = await Promise.all([
      finalizeSale(cashier, input("concurrent-a")),
      finalizeSale(cashier, input("concurrent-b")),
    ]);
    const invoices = await prisma.fiscalInvoice.findMany({
      where: { saleId: { in: [a.sale.id, b.sale.id] } }, orderBy: { internalNumber: "asc" },
    });
    expect(invoices.map((invoice) => invoice.internalNumber)).toEqual([2, 3]);
    expect(await prisma.fiscalReviewDocument.count({ where: { invoiceId: { in: invoices.map((invoice) => invoice.id) } } })).toBe(2);
    expect(await prisma.cbmsReviewOutbox.count({ where: { invoiceId: { in: invoices.map((invoice) => invoice.id) } } })).toBe(2);
    expect(invoices.map((invoice) => invoice.taxAmount?.toFixed(2))).toEqual(["11.11", "11.11"]);
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(3);
  });

  it("returns one invoice for simultaneous retries of the same POS command", async () => {
    const quoted = await quotePosPricing(cashier, { customerId: null, items: [{ productId, quantity: "1" }] });
    const command = { ...input("same-key"), signedQuoteToken: quoted.signedQuoteToken };
    const [a, b] = await Promise.all([
      finalizeSale(cashier, command), finalizeSale(cashier, command),
    ]);
    expect(a.sale.id).toBe(b.sale.id);
    expect(await prisma.fiscalInvoice.count({ where: { saleId: a.sale.id } })).toBe(1);
    expect(await prisma.cbmsReviewOutbox.count({ where: { invoice: { saleId: a.sale.id } } })).toBe(1);
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(4);
  });

  it("blocks an unclassified SKU atomically in review mode", async () => {
    const unknown = await createProduct(owner, {
      sku: `UNKNOWN-${suffix}`, barcode: "", name: "Unclassified synthetic SKU", category: "Test", unit: "pcs",
      costPrice: "10.00", sellingPrice: "50.00", mrp: "50.00", warehouseMinStock: "0", storeMinStock: "0", active: true,
    });
    await adjustInventory(owner, { productId: unknown.id, locationId: storeId, direction: "IN", quantity: "2", reason: "Synthetic unclassified stock", idempotencyKey: `unknown-stock-${suffix}` });
    await expect(configureProductTaxClassification(cashier, unknown.id, TaxClassification.TAXABLE, "Cashier classification attempt"))
      .rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    const command = { ...input("unclassified"), items: [{ productId: unknown.id, quantity: "1" }] };
    await expect(finalizeSale(cashier, command)).rejects.toMatchObject({ code: "FISCAL_TAX_UNCLASSIFIED" });
    expect(await prisma.sale.count({ where: { idempotencyKey: command.idempotencyKey } })).toBe(0);
    expect((await prisma.stockBalance.findUniqueOrThrow({ where: { productId_locationId: { productId: unknown.id, locationId: storeId } } })).onHand.toString()).toBe("2");
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(4);
  });

  it("captures a mixed basket with taxable, exempt and zero-rated immutable tax lines", async () => {
    const otherIds: string[] = [];
    for (const [kind, price] of [[TaxClassification.EXEMPT, "50.00"], [TaxClassification.ZERO_RATED, "25.00"]] as const) {
      const product = await createProduct(owner, {
        sku: `${kind}-${suffix}`, barcode: "", name: `${kind} synthetic SKU`, category: "Test", unit: "pcs",
        costPrice: "10.00", sellingPrice: price, mrp: price, warehouseMinStock: "0", storeMinStock: "0", active: true,
      });
      await configureProductTaxClassification(owner, product.id, kind, `Synthetic ${kind} test classification`);
      await adjustInventory(owner, { productId: product.id, locationId: storeId, direction: "IN", quantity: "2", reason: "Synthetic mixed basket stock", idempotencyKey: `mixed-stock-${kind}-${suffix}` });
      otherIds.push(product.id);
    }
    const sold = await finalizeSale(cashier, { ...input("mixed"), items: [productId, ...otherIds].map((id) => ({ productId: id, quantity: "1" })) });
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id }, include: { items: true } });
    expect([invoice.total.toFixed(2), invoice.taxBase?.toFixed(2), invoice.taxAmount?.toFixed(2)])
      .toEqual(["175.00", "163.89", "11.11"]);
    expect(invoice.items.map((line) => [line.taxClassification, line.taxAmount?.toFixed(2)]).sort())
      .toEqual([["EXEMPT", "0.00"], ["TAXABLE", "11.11"], ["ZERO_RATED", "0.00"]]);
    await expect(prisma.fiscalInvoiceItem.update({ where: { id: invoice.items[0].id }, data: { taxAmount: "1.00" } })).rejects.toThrow();
  });

  it("calculates membership discount tax from the paid gross", async () => {
    const digits = suffix.replace(/\D/g, "").padEnd(8, "7").slice(0, 8);
    const memberProduct = await createProduct(owner, {
      sku: `MEMTAX-${suffix}`, barcode: "", name: "Member tax test SKU", category: "Test", unit: "pcs",
      costPrice: "20.00", sellingPrice: "100.00", mrp: "100.00", warehouseMinStock: "0", storeMinStock: "0", active: true,
    });
    await configureProductTaxClassification(owner, memberProduct.id, TaxClassification.TAXABLE, "Synthetic member tax classification");
    await adjustInventory(owner, { productId: memberProduct.id, locationId: storeId, direction: "IN", quantity: "2", reason: "Synthetic member stock", idempotencyKey: `member-stock-${suffix}` });
    const customer = await createCustomer(cashier, { phone: `98${digits}`, name: "Synthetic tax member", notes: "" });
    const creator = await createCreator(owner, { code: `TX${suffix}`.toUpperCase(), name: "Synthetic tax creator", phone: `96${digits}` });
    await enrollLiteMember(owner, { customerId: customer.id, tier: "REGISTERED_MEMBER", creatorCode: creator.code, phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Synthetic test" });
    await saveMemberPriceRule(owner, { productId: memberProduct.id, tier: "REGISTERED_MEMBER", channel: "POS", memberPrice: "90.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });
    const sold = await finalizeSale(cashier, { ...input("member"), customerId: customer.id, items: [{ productId: memberProduct.id, quantity: "1" }] });
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id }, include: { items: true } });
    expect([sold.sale.total.toFixed(2), invoice.taxBase?.toFixed(2), invoice.taxAmount?.toFixed(2)])
      .toEqual(["90.00", "80.00", "10.00"]);
    expect(invoice.items[0].discountAmount.toFixed(2)).toBe("10.00");
  });

  it("records proportional tax adjustments for partial and full returns with replay", async () => {
    const sold = await finalizeSale(cashier, { ...input("return"), items: [{ productId, quantity: "3" }] });
    const lineId = sold.sale.items[0].id;
    const firstCommand = { sourceType: ReturnSourceType.SALE, sourceId: sold.sale.id, reason: "Synthetic partial return", idempotencyKey: `tax-return-one-${suffix}`, items: [{ originalLineId: lineId, quantity: "1", physicallyReturned: true, restockQuantity: "1" }] };
    const first = await processReturn(cashier, firstCommand);
    const firstAdjustment = await prisma.fiscalTaxReturnAdjustment.findUniqueOrThrow({ where: { returnItemId: first.items[0].id } });
    expect([firstAdjustment.grossAdjustment.toFixed(2), firstAdjustment.taxAmountAdjustment.toFixed(2)]).toEqual(["100.00", "11.11"]);
    expect((await processReturn(cashier, firstCommand)).id).toBe(first.id);
    const second = await processReturn(cashier, { sourceType: ReturnSourceType.SALE, sourceId: sold.sale.id, reason: "Synthetic final return", idempotencyKey: `tax-return-two-${suffix}`, items: [{ originalLineId: lineId, quantity: "2", physicallyReturned: true, restockQuantity: "2" }] });
    const secondAdjustment = await prisma.fiscalTaxReturnAdjustment.findUniqueOrThrow({ where: { returnItemId: second.items[0].id } });
    expect(secondAdjustment.taxAmountAdjustment.toFixed(2)).toBe("22.22");
    expect(await prisma.fiscalTaxReturnAdjustment.count({ where: { fiscalInvoiceItemId: firstAdjustment.fiscalInvoiceItemId } })).toBe(2);
    const creditNotes = await prisma.fiscalReviewNote.findMany({ where: { invoiceId: (await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } })).id }, orderBy: { createdAt: "asc" } });
    expect(creditNotes.map((note) => [note.kind, note.grossAmount.toFixed(2), note.taxAmount.toFixed(2)]))
      .toEqual([["CREDIT", "100.00", "11.11"], ["CREDIT", "200.00", "22.22"]]);
    expect(creditNotes.every((note) => reviewHash(note.snapshot) === note.sha256)).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "FISCAL_REVIEW_CREDIT_CAPTURED", entityId: { in: creditNotes.map((note) => note.id) } } })).toBe(2);
    expect((await getReviewDocument(cashier, creditNotes[0].invoiceId)).document.total).toBe("300.00");
    await expect(prisma.fiscalReviewNote.delete({ where: { id: creditNotes[0].id } })).rejects.toThrow();
    await expect(prisma.fiscalTaxReturnAdjustment.delete({ where: { id: secondAdjustment.id } })).rejects.toThrow();
  });

  it("stores supplier invoice evidence and restricts input VAT eligibility", async () => {
    const supplier = await createSupplier(owner, { name: `Tax supplier ${suffix}`, phone: "", notes: "", taxRegistrationNumber: `SYNTH-${suffix}` });
    const receipt = { supplierId: supplier.id, supplierReference: `SYNTH-${suffix}`, supplierTaxInvoiceNumber: `TEST-INVOICE-${suffix}`, supplierTaxInvoiceDate: new Date("2026-01-01T00:00:00.000Z"), notes: "", idempotencyKey: `tax-receipt-${suffix}`, items: [{ productId, quantity: "1", unitCost: "50.00", inputVatEligibility: InputVatEligibility.ELIGIBLE }] };
    await expect(postPurchaseReceipt({ ...owner, role: Role.WAREHOUSE_STAFF }, receipt)).rejects.toMatchObject({ code: "INPUT_VAT_EVIDENCE_REQUIRED" });
    const posted = await postPurchaseReceipt(owner, receipt);
    expect(posted.inputVatEligibility).toBe(InputVatEligibility.ELIGIBLE);
    expect(posted.supplierTaxRegistrationSnapshot).toBe(`SYNTH-${suffix}`);
    expect(posted.items[0].inputVatEligibility).toBe(InputVatEligibility.ELIGIBLE);
    expect((await postPurchaseReceipt(owner, receipt)).id).toBe(posted.id);
  });

  it("serializes simultaneous partial returns against one original tax snapshot", async () => {
    const sold = await finalizeSale(cashier, { ...input("concurrent-return"), items: [{ productId, quantity: "2" }] });
    const originalLineId = sold.sale.items[0].id;
    const command = (number: number) => ({
      sourceType: ReturnSourceType.SALE,
      sourceId: sold.sale.id,
      reason: `Synthetic concurrent return ${number}`,
      idempotencyKey: `tax-concurrent-return-${number}-${suffix}`,
      items: [{ originalLineId, quantity: "1", physicallyReturned: true, restockQuantity: "1" }],
    });
    const [a, b] = await Promise.all([processReturn(cashier, command(1)), processReturn(cashier, command(2))]);
    const adjustments = await prisma.fiscalTaxReturnAdjustment.findMany({
      where: { returnItemId: { in: [a.items[0].id, b.items[0].id] } },
    });
    expect(adjustments).toHaveLength(2);
    expect(adjustments.reduce((sum, row) => sum.add(row.taxAmountAdjustment), new Prisma.Decimal(0)).toFixed(2)).toBe("22.22");
    expect(adjustments.reduce((sum, row) => sum.add(row.grossAdjustment), new Prisma.Decimal(0)).toFixed(2)).toBe("200.00");
  });

  it("selects an effective rate version without rewriting older snapshots", async () => {
    await expect(createTaxRateVersion(cashier, { classification: TaxClassification.TAXABLE, effectiveFrom: new Date("2021-01-01T00:00:00.000Z"), ratePercent: "7.5000", evidence: "Cashier rate attempt" }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    const old = await prisma.fiscalInvoiceItem.findFirstOrThrow({ where: { taxClassification: TaxClassification.TAXABLE }, orderBy: { invoice: { capturedAt: "asc" } } });
    expect(old.taxRatePercent?.toFixed(4)).toBe("12.5000");
    const next = await createTaxRateVersion(owner, { classification: TaxClassification.TAXABLE, effectiveFrom: new Date("2021-01-01T00:00:00.000Z"), ratePercent: "7.5000", evidence: "Synthetic later rate" });
    const sold = await finalizeSale(cashier, input("later-rate"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id }, include: { items: true } });
    expect(invoice.items[0].taxRateVersionId).toBe(next.id);
    expect([invoice.items[0].taxRatePercent?.toFixed(4), invoice.taxAmount?.toFixed(2)]).toEqual(["7.5000", "6.98"]);
    expect((await prisma.fiscalInvoiceItem.findUniqueOrThrow({ where: { id: old.id } })).taxRatePercent?.toFixed(4)).toBe("12.5000");
    await expect(prisma.taxRateVersion.update({ where: { id: next.id }, data: { ratePercent: "1.0000" } })).rejects.toThrow();
  });

  it("captures configurable identities and renders all sizes from one immutable document", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    await configureReviewProfile(owner, { storeLocationId: storeId, sellerName: "PASALHO SYNTHETIC",
      sellerPan: "TEST-PAN", sellerVat: "TEST-VAT", branchLabel: "Test branch", fiscalYearLabel: "Synthetic year" });
    const sold = await finalizeSale(cashier, input("document"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id }, include: { document: true } });
    const { document, hash } = await getReviewDocument(cashier, invoice.id);
    expect(invoice.document?.sha256).toBe(hash);
    expect(reviewHash({ ...document, total: "0.01" })).not.toBe(hash);
    expect([document.internalNumber, document.total, document.taxAmount, document.seller.pan, document.payments[0].amount])
      .toEqual([String(invoice.internalNumber), "100.00", invoice.taxAmount!.toFixed(2), "TEST-PAN", "100.00"]);
    expect(document.taxableBase).toBe(invoice.taxBase!.toFixed(2));
    for (const size of ["58mm", "80mm", "a4"] as const) {
      const html = renderReviewInvoice(document, size);
      expect(html).toContain("NOT A TAX INVOICE");
      expect(html).toContain("PASALHO SYNTHETIC");
      expect(html).toContain(`size:${size === "a4" ? "210mm" : size}`);
    }
    const escaped = renderReviewInvoice({ ...document, seller: { ...document.seller, name: "<script>alert(1)</script>" } }, "a4");
    expect(escaped).toContain("&lt;script&gt;");
    expect(escaped).not.toContain("<script>");
    await configureReviewProfile(owner, { storeLocationId: storeId, sellerName: "CHANGED SELLER" });
    await prisma.product.update({ where: { id: productId }, data: { name: "Changed product" } });
    expect((await getReviewDocument(cashier, invoice.id)).document.seller.name).toBe("PASALHO SYNTHETIC");
    expect((await getReviewDocument(cashier, invoice.id)).document.lines[0].description).toBe("Fiscal review test product");
    expect((await searchReviewDocuments(cashier, sold.sale.receiptNumber)).map((row) => row.id)).toContain(invoice.id);
    const restarted = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/fiscal-document-restart-probe.ts", invoice.id], { encoding: "utf8", env: process.env });
    expect(restarted.status, restarted.stderr).toBe(0);
    await expect(getReviewDocument({ ...cashier, role: Role.WAREHOUSE_STAFF }, invoice.id)).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    await expect(prisma.fiscalReviewDocument.update({ where: { invoiceId: invoice.id }, data: { sha256: "a".repeat(64) } })).rejects.toThrow();
    await expect(prisma.fiscalInvoice.update({ where: { id: invoice.id }, data: { internalNumber: invoice.internalNumber + 1 } })).rejects.toThrow();
  });

  it("records reprints and print failure recovery without allocating numbers", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    const sold = await finalizeSale(cashier, input("printer"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } });
    const number = (await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber;
    const event = await recordReviewReprint(cashier, invoice.id, "58mm");
    expect(event.event).toBe("REPRINT_REQUESTED");
    const failed = await handoffReviewPrint(cashier, { invoiceId: invoice.id, requestKey: `fail-${suffix}`, template: "80mm" }, async () => { throw new Error("synthetic printer failure"); });
    expect(failed?.event).toBe("FAILED");
    const recovered = await handoffReviewPrint(cashier, { invoiceId: invoice.id, requestKey: `retry-${suffix}`, template: "80mm" }, async () => {});
    expect(recovered?.event).toBe("SUCCEEDED");
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(number);
    expect(await prisma.fiscalInvoice.count({ where: { saleId: sold.sale.id } })).toBe(1);
    expect((await getReviewDocument(cashier, invoice.id)).document.internalNumber).toBe(String(invoice.internalNumber));
  });

  it("bounds debit notes, replays a request and blocks unauthorized creation", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    const sold = await finalizeSale(cashier, input("debit"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } });
    const command = { invoiceId: invoice.id, requestKey: `debit-${suffix}`, grossAmount: "10.00", taxBase: "10.00", taxAmount: "0.00", reason: "Synthetic review correction" };
    const note = await createReviewDebitNote(owner, command);
    expect(await prisma.auditLog.count({ where: { action: "FISCAL_REVIEW_DEBIT_CREATED", entityId: note.id } })).toBe(1);
    expect((await createReviewDebitNote(owner, command)).id).toBe(note.id);
    await expect(createReviewDebitNote(owner, { ...command, grossAmount: "11.00", taxBase: "11.00" })).rejects.toMatchObject({ code: "FISCAL_NOTE_IDEMPOTENCY_CONFLICT" });
    await expect(createReviewDebitNote(cashier, { ...command, requestKey: "cashier" })).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    await expect(createReviewDebitNote(owner, { ...command, requestKey: `excess-${suffix}`, grossAmount: "1000.00", taxBase: "1000.00" })).rejects.toThrow();
    expect(await prisma.fiscalReviewNote.count({ where: { invoiceId: invoice.id, kind: "DEBIT" } })).toBe(1);
  });

  it("serializes concurrent debit adjustments against the original invoice", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    const sold = await finalizeSale(cashier, input("debit-race"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } });
    const command = (key: string) => createReviewDebitNote(owner, { invoiceId: invoice.id, requestKey: key,
      grossAmount: "60.00", taxBase: "60.00", taxAmount: "0.00", reason: "Synthetic debit race" });
    const results = await Promise.allSettled([command(`race-a-${suffix}`), command(`race-b-${suffix}`)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.fiscalReviewNote.count({ where: { invoiceId: invoice.id, kind: "DEBIT" } })).toBe(1);
    const retry = { invoiceId: invoice.id, requestKey: `race-retry-${suffix}`, grossAmount: "10.00",
      taxBase: "10.00", taxAmount: "0.00", reason: "Synthetic concurrent replay" };
    const [a, b] = await Promise.all([createReviewDebitNote(owner, retry), createReviewDebitNote(owner, retry)]);
    expect(a.id).toBe(b.id);
    expect(await prisma.fiscalReviewNote.count({ where: { invoiceId: invoice.id, kind: "DEBIT" } })).toBe(2);
  });

  it("reconciles review registers from immutable snapshots and logs authorized exports", async () => {
    const day = getNepalOperatingDateKey();
    const period = { kind: "DAY" as const, startDateKey: day, endDateKey: day };
    await expect(getFiscalReviewReport(cashier, period)).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    const report = await getFiscalReviewReport(owner, period);
    expect(report.marking).toBe("REVIEW ONLY — NOT FOR OFFICIAL FILING");
    expect(report.vatSalesRegister.some((row) => row.ratePercent === "12.5000")).toBe(true);
    expect(report.vatSalesRegister.some((row) => row.ratePercent === "7.5000")).toBe(true);
    expect(report.vatSalesRegister.some((row) => row.description === "Fiscal review test product")).toBe(true);
    expect(report.vatSalesRegister.some((row) => row.classification === TaxClassification.EXEMPT)).toBe(true);
    expect(report.vatSalesRegister.some((row) => row.classification === TaxClassification.ZERO_RATED)).toBe(true);
    expect(report.returnRegister.some((row) => row.reviewVatAdjustment !== null)).toBe(true);
    expect(report.noteRegister.some((row) => row.kind === "CREDIT")).toBe(true);
    expect(report.noteRegister.some((row) => row.kind === "DEBIT")).toBe(true);
    expect(report.purchaseRegister.some((row) => row.supplierInvoiceNumber === `TEST-INVOICE-${suffix}` &&
      row.eligibility === InputVatEligibility.ELIGIBLE)).toBe(true);
    expect(report.summary.documentedInputVatAmount).toBeNull();
    expect(report.summary.legallyClaimableInputVat).toBeNull();
    expect(report.sequenceRegister.find((row) => row.series === seriesKey)?.missingCount).toBe(0);
    expect(report.sequenceRegister.find((row) => row.series === seriesKey)?.duplicateCount).toBe(0);
    expect(report.summary.reviewOutputVatAfterNotes).toBe(new Prisma.Decimal(report.summary.outputVatBeforeNotes)
      .sub(report.summary.reviewCreditVat).add(report.summary.reviewDebitVat).toFixed(2));
    const year = Number(day.slice(0, 4));
    const month = Number(day.slice(5, 7));
    const monthStart = `${year}-${String(month).padStart(2, "0")}-01`;
    const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const monthly = await getFiscalReviewReport(owner, { kind: "MONTH_AD", startDateKey: monthStart, endDateKey: monthEnd });
    const yearReview = await getFiscalReviewReport(owner, { kind: "EXPLICIT_FISCAL_YEAR",
      startDateKey: `${year}-01-01`, endDateKey: `${year}-12-31`, label: "Synthetic explicit review year" });
    expect(monthly.salesRegister.length).toBeGreaterThanOrEqual(report.salesRegister.length);
    expect(yearReview.salesRegister.length).toBeGreaterThanOrEqual(monthly.salesRegister.length);
    const prior = await prisma.auditLog.count({ where: { action: "REGULATORY_REVIEW_EXPORT" } });
    await expect(createFiscalReviewExport(cashier, period, "vat-sales", "csv"))
      .rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    expect(await prisma.auditLog.count({ where: { action: "REGULATORY_REVIEW_EXPORT" } })).toBe(prior);
    const exported = await createFiscalReviewExport(owner, period, "vat-sales", "excel");
    expect(exported.csv.startsWith("\uFEFF")).toBe(true);
    expect(exported.csv).toContain("REVIEW ONLY — NOT FOR OFFICIAL FILING");
    expect(exported.rowCount).toBe(report.vatSalesRegister.length);
    expect(await prisma.auditLog.count({ where: { action: "REGULATORY_REVIEW_EXPORT" } })).toBe(prior + 1);
  });

  it("keeps sale, payment and invoice in one report snapshot during concurrent finalization", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    const day = getNepalOperatingDateKey();
    const period = { kind: "DAY" as const, startDateKey: day, endDateKey: day };
    const [report, sold] = await Promise.all([
      getFiscalReviewReport(owner, period),
      finalizeSale(cashier, input("report-race")),
    ]);
    const saleIncluded = report.salesRegister.some((row) => row.saleId === sold.sale.id);
    const invoiceIncluded = report.vatSalesRegister.some((row) => row.saleId === sold.sale.id);
    expect(invoiceIncluded).toBe(saleIncluded);
    expect((await getFiscalReviewReport(owner, period)).vatSalesRegister.some((row) => row.saleId === sold.sale.id)).toBe(true);
  });

  it("persists one export audit event for nonempty backup restoration", async () => {
    const day = getNepalOperatingDateKey();
    const period = { kind: "DAY" as const, startDateKey: day, endDateKey: day };
    const before = await prisma.auditLog.count({ where: { action: "REGULATORY_REVIEW_EXPORT" } });
    const output = await createFiscalReviewExport(owner, period, "vat-sales", "csv");
    expect(output.rowCount).toBeGreaterThan(0);
    expect(await prisma.auditLog.count({ where: { action: "REGULATORY_REVIEW_EXPORT" } })).toBe(before + 1);
  });

  it("restricts the synthetic adapter and processes concurrent workers without duplicates", async () => {
    expect(() => createLoopbackMockAdapter("http://127.0.0.1:12345/mock/cbms", "x".repeat(32))).toThrow();
    process.env.CBMS_SIMULATION_ENABLED = "true";
    expect(() => createLoopbackMockAdapter("https://cbapi.ird.gov.np/api/bill", "x".repeat(32))).toThrow();
    expect(() => createLoopbackMockAdapter("http://user:secret@127.0.0.1:12345/mock/cbms", "x".repeat(32))).toThrow();
    expect(() => createLoopbackMockAdapter("http://127.0.0.1:12345/mock/cbms?live=true", "x".repeat(32))).toThrow();
    const previousEnvironment = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    try { expect(() => createLoopbackMockAdapter("http://127.0.0.1:12345/mock/cbms", "x".repeat(32))).toThrow(); }
    finally { process.env.APP_ENV = previousEnvironment; }
    const mock = await startMockCbmsServer();
    try {
      const adapter = createLoopbackMockAdapter(mock.endpoint, mock.token);
      const [first, second] = await Promise.all([
        processCbmsReviewQueue(adapter, 50), processCbmsReviewQueue(adapter, 50),
      ]);
      const processed = [...first, ...second];
      expect(processed.length).toBeGreaterThan(2);
      expect(new Set(processed.map((row) => row.id)).size).toBe(processed.length);
      expect(new Set(mock.requests.map((row) => row.requestKey)).size).toBe(mock.requests.length);
      expect(processed.every((row) => row.status === "ACKNOWLEDGED" && row.attemptCount === 1)).toBe(true);
      expect(await processCbmsReviewQueue(adapter, 1)).toHaveLength(0);
      expect(await prisma.cbmsReviewAttempt.count({ where: { outboxId: processed[0].id } })).toBe(2);
      await expect(prisma.cbmsReviewOutbox.update({ where: { id: processed[0].id }, data: { status: "PENDING" } })).rejects.toThrow();
      const attempt = await prisma.cbmsReviewAttempt.findFirstOrThrow({ where: { outboxId: processed[0].id } });
      await expect(prisma.cbmsReviewAttempt.delete({ where: { id: attempt.id } })).rejects.toThrow();
    } finally { await mock.close(); }
  }, 15_000);

  it("classifies mock failures, retries only proven unsent requests, and retains late evidence", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    process.env.CBMS_SIMULATION_ENABLED = "true";
    await adjustInventory(owner, { productId, locationId: storeId, direction: "IN", quantity: "20",
      reason: "Synthetic CBMS failure test stock", idempotencyKey: `cbms-stock-${suffix}` });
    const mock = await startMockCbmsServer();
    try {
      for (const [scenario, status] of [["REJECT", "REJECTED"], ["AUTH", "UNRESOLVED"],
        ["DUPLICATE", "UNRESOLVED"], ["MALFORMED", "UNRESOLVED"],
        ["DROP", "UNRESOLVED"], ["TIMEOUT", "UNRESOLVED"]] as const) {
        const sold = await finalizeSale(cashier, input(`cbms-${scenario}`));
        const [row] = await processCbmsReviewQueue(createLoopbackMockAdapter(mock.endpoint, mock.token, scenario), 1);
        expect(row.invoiceId).toBe((await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } })).id);
        expect(row.status).toBe(status);
        expect(row.attemptCount).toBe(1);
        expect(await prisma.cbmsReviewAttempt.count({ where: { outboxId: row.id } })).toBe(2);
      }
      const sent = mock.requests.length;
      expect(await processCbmsReviewQueue(createLoopbackMockAdapter(mock.endpoint, mock.token), 10)).toHaveLength(0);
      expect(mock.requests).toHaveLength(sent);
      const sold = await finalizeSale(cashier, input("cbms-lease"));
      let release: ((value: { kind: "ACKNOWLEDGED"; code: string }) => void) | undefined;
      const running = processCbmsReviewQueue({ send: () => new Promise((resolve) => { release = resolve; }) }, 1);
      const outbox = await prisma.cbmsReviewOutbox.findFirstOrThrow({ where: { invoice: { saleId: sold.sale.id } } });
      for (let i = 0; i < 30 && !release; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(release).toBeDefined();
      expect(await recoverExpiredCbmsClaims(new Date(Date.now() + 31_000))).toBe(1);
      release!({ kind: "ACKNOWLEDGED", code: "MOCK_OK" });
      await running;
      expect((await prisma.cbmsReviewOutbox.findUniqueOrThrow({ where: { id: outbox.id } })).status).toBe("UNRESOLVED");
      expect((await prisma.cbmsReviewAttempt.findMany({ where: { outboxId: outbox.id } })).map((row) => row.event).sort())
        .toEqual(["LATE_RESULT", "RESULT", "STARTED"]);
      const deadMock = await startMockCbmsServer();
      await deadMock.close();
      const retrySale = await finalizeSale(cashier, input("cbms-connect-refused"));
      const retryAdapter = createLoopbackMockAdapter(deadMock.endpoint, deadMock.token);
      const retryInvoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: retrySale.sale.id } });
      let retryRow;
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        [retryRow] = await processCbmsReviewQueue(retryAdapter, 1, new Date(Date.now() + 120_000));
        expect(retryRow.invoiceId).toBe(retryInvoice.id);
        expect(retryRow.attemptCount).toBe(attempt);
        expect(retryRow.status).toBe(attempt < 4 ? "RETRY_WAIT" : "UNRESOLVED");
      }
      expect(await prisma.cbmsReviewAttempt.count({ where: { outboxId: retryRow!.id } })).toBe(8);
      expect(await processCbmsReviewQueue(retryAdapter, 1, new Date(Date.now() + 120_000))).toHaveLength(0);
      await expect(addCbmsManualReview(cashier, outbox.id, "Synthetic reviewer note")).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
      await addCbmsManualReview(owner, outbox.id, "Ambiguous local simulation; inspect evidence");
      expect((await getCbmsReviewDashboard(owner)).rows.find((row) => row.id === outbox.id)?.status).toBe("UNRESOLVED");
      await expect(getCbmsReviewDashboard(cashier)).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    } finally { await mock.close(); }
  }, 15_000);

  it("recovers a killed worker after restart without retransmitting its ambiguous claim", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    process.env.CBMS_SIMULATION_ENABLED = "true";
    const sold = await finalizeSale(cashier, input("cbms-crash"));
    const invoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } });
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/cbms-crash-worker.ts"], {
      cwd: process.cwd(), env: { ...process.env, CBMS_SIMULATION_ENABLED: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Synthetic worker did not claim an outbox row.")), 7_000);
        child.stdout.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("CBMS_CLAIMED")) { clearTimeout(timer); resolve(); }
        });
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`Synthetic worker exited before claim: ${code}`)));
      });
    } finally {
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
        child.once("exit", () => resolve());
        child.kill();
      });
    }
    const row = await prisma.cbmsReviewOutbox.findUniqueOrThrow({ where: { invoiceId: invoice.id } });
    expect(row.status).toBe("IN_FLIGHT");
    expect(await recoverExpiredCbmsClaims(new Date(Date.now() + 31_000))).toBe(1);
    expect((await prisma.cbmsReviewOutbox.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("UNRESOLVED");
    expect((await prisma.cbmsReviewAttempt.findMany({ where: { outboxId: row.id } })).map((entry) => entry.event).sort())
      .toEqual(["RESULT", "STARTED"]);
    expect(await processCbmsReviewQueue({ send: async () => ({ kind: "ACKNOWLEDGED", code: "MOCK_OK" }) }, 1)).toHaveLength(0);
  }, 15_000);

  it("preserves CBMS attempts and reviews for backup restoration", async () => {
    process.env.FISCAL_FOUNDATION_ENABLED = "true";
    process.env.FISCAL_REVIEW_SERIES_KEY = seriesKey;
    process.env.CBMS_SIMULATION_ENABLED = "true";
    const sold = await finalizeSale(cashier, input("cbms-backup"));
    const mock = await startMockCbmsServer();
    try {
      const rows = await processCbmsReviewQueue(createLoopbackMockAdapter(mock.endpoint, mock.token, "AUTH"), 50);
      const expectedInvoice = await prisma.fiscalInvoice.findUniqueOrThrow({ where: { saleId: sold.sale.id } });
      const backupRow = rows.find((entry) => entry.invoiceId === expectedInvoice.id);
      expect(backupRow).toBeDefined();
      expect(backupRow!.status).toBe("UNRESOLVED");
      await addCbmsManualReview(owner, backupRow!.id, "Synthetic authentication failure review");
      expect(await prisma.cbmsReviewAttempt.count({ where: { outboxId: backupRow!.id } })).toBe(2);
      expect(await prisma.cbmsReviewEvent.count({ where: { outboxId: backupRow!.id } })).toBe(1);
    } finally { await mock.close(); }
  });
});
