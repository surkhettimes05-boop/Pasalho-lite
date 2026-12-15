import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InputVatEligibility, PaymentMethod, Prisma, ReturnSourceType, Role, TaxClassification } from "@/generated/prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { captureFiscalReviewInvoice, fiscalReviewSeriesKey } from "@/modules/fiscal/fiscal-review.service";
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
    productId, locationId: storeId, direction: "IN", quantity: "12",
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

    await expect(prisma.fiscalInvoice.update({ where: { id: invoice.id }, data: { total: "1.00" } })).rejects.toThrow();
    await expect(prisma.fiscalInvoiceItem.delete({ where: { id: invoice.items[0].id } })).rejects.toThrow();
    await prisma.product.update({ where: { id: productId }, data: { sellingPrice: "120.00" } });
    expect((await prisma.fiscalInvoiceItem.findUniqueOrThrow({ where: { id: invoice.items[0].id } })).lineTotal.toFixed(2)).toBe("100.00");
    await prisma.product.update({ where: { id: productId }, data: { sellingPrice: "100.00" } });
  });

  it("rolls back sale, payment, stock and number when the series is unavailable", async () => {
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
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { seriesKey } })).lastNumber).toBe(1);

    const [a, b] = await Promise.all([
      finalizeSale(cashier, input("concurrent-a")),
      finalizeSale(cashier, input("concurrent-b")),
    ]);
    const invoices = await prisma.fiscalInvoice.findMany({
      where: { saleId: { in: [a.sale.id, b.sale.id] } }, orderBy: { internalNumber: "asc" },
    });
    expect(invoices.map((invoice) => invoice.internalNumber)).toEqual([2, 3]);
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
});
