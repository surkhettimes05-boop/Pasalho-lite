import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PaymentMethod, Prisma, Role } from "@/generated/prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { captureFiscalReviewInvoice, fiscalReviewSeriesKey } from "@/modules/fiscal/fiscal-review.service";
import { adjustInventory } from "@/modules/inventory/inventory.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { quotePosPricing } from "@/modules/pricing/pricing.service";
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
});
