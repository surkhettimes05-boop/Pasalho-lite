import { it, expect, beforeAll } from "vitest";
import { randomUUID as uuid } from "node:crypto";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";
import { createProduct } from "@/modules/products/product.service";
import { createSupplier } from "@/modules/receiving/supplier.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { getNepalOperatingDateKey } from "@/lib/time";
import { book, finance, sections } from "@/modules/reports/books";
let owner: SessionUser;
const today = getNepalOperatingDateKey();
const prior = "2001-04-30";
const post = (input: unknown, day = today) => book(owner, day, day, input);
const journal = {
  op: "journal",
  id: uuid(),
  debit: "Bank",
  credit: "Capital",
  amount: "1500",
  memo: "Opening by bank receipt",
};
beforeAll(async () => {
  owner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL },
  });
});
it("restricts the books, matches the bank and locks a complete period", async () => {
  await expect(
    book({ ...owner, role: "CASHIER_STORE" }, prior, prior, journal),
  ).rejects.toThrow();
  await expect(
    finance("CASHIER_STORE", prior, prior, "Bank"),
  ).rejects.toThrow();
  const key = await post(journal, prior);
  const close = { op: "close", confirm: "yes" };
  await expect(post(close, prior)).rejects.toThrow(/unmatched/);
  const match = {
    op: "match",
    side: "IN",
    key,
    reference: uuid(),
    amount: "1500",
  };
  await expect(post({ ...match, side: "OUT" })).rejects.toThrow();
  await post(match);
  await expect(post({ ...match, reference: uuid() })).rejects.toThrow();
  await post(close, prior);
  await expect(post({ ...journal, id: uuid() }, prior)).rejects.toThrow();
  const result = await finance(owner.role, prior, prior, "Bank");
  expect(result.statements["Closing assets"].toNumber()).toBe(1500);
  expect(result.statements["Balance difference"].toNumber()).toBe(0);
  expect(result.checks).toEqual({
    open: 0,
    changed: 0,
    unmatched: 0,
    missing: 0,
  });
  const reversal = { op: "reverse", key, memo: "Reversal in open period" };
  await post(reversal);
  await expect(post(reversal)).rejects.toThrow();
  expect((await finance(owner.role, prior, prior, "Journal")).rows.length).toBe(
    1,
  );
});
it("ties two receipts and a sale to weighted cost, prevents reposting and reconciles invoice IDs", async () => {
  const sku = "F-" + uuid().slice(0, 8).toUpperCase();
  const supplierId = (
    await createSupplier(owner, { name: sku, phone: "", notes: "" })
  ).id;
  const productId = (
    await createProduct(owner, {
      sku,
      name: sku,
      unit: "pcs",
      barcode: "",
      category: "Test",
      sellingPrice: "180",
      costPrice: "100",
      mrp: "200",
      active: true,
      warehouseMinStock: "0",
      storeMinStock: "0",
    })
  ).id;
  await post({ op: "post" });
  const before = await finance(owner.role, today, today, "Sources");
  for (const unitCost of ["100", "150"])
    await postPurchaseReceipt(owner, {
      supplierId,
      notes: "",
      supplierReference: uuid(),
      idempotencyKey: uuid(),
      useTerms: true,
      items: [{ productId, quantity: "100", unitCost }],
    });
  const { sale } = await finalizeSale(owner, {
    idempotencyKey: uuid(),
    paymentMethod: "CASH",
    items: [{ productId, quantity: "100" }],
  });
  const link = {
    op: "invoice",
    key: "POS/" + sale.id,
    reference: uuid(),
    amount: "18000",
  };
  await expect(post({ ...link, amount: "17900" })).rejects.toThrow();
  await post(link);
  await expect(post({ ...link, reference: uuid() })).rejects.toThrow();
  await Promise.all([post({ op: "post" }), post({ op: "post" })]);
  const after = await finance(owner.role, today, today, "Journal");
  expect(
    after.statements["Gross profit"]
      .sub(before.statements["Gross profit"])
      .toNumber(),
  ).toBe(5500);
  expect(
    after.statements["Trial debits"].eq(after.statements["Trial credits"]),
  ).toBe(true);
  expect(
    after.trial
      .find((a) => a.code === "Inventory")!
      .closing.sub(before.trial.find((a) => a.code === "Inventory")!.closing)
      .toNumber(),
  ).toBe(12500);
  for (const tab of sections) {
    const report = await finance(owner.role, today, today, tab, 1, true);
    if (tab === "SKU")
      expect(
        Number(report.rows.find((r) => r.label === sku)?.contribution),
      ).toBe(5500);
    if (tab === "Stock")
      expect(Number(report.rows.find((r) => r.sku === sku)?.valuation)).toBe(
        12500,
      );
  }
}, 30000);

it("deducts a verified creator transfer once and restores availability only by reversal", async () => {
  const { getCreatorCommissionSummary } =
    await import("@/modules/creator-commission/commission.service");
  const creator = await prisma.creator.create({
    data: { name: "Book review", code: "F" + uuid().slice(0, 8).toUpperCase() },
  });
  const phone =
    "98" +
    Math.floor(Math.random() * 1e8)
      .toString()
      .padStart(8, "0");
  const customer = await prisma.customer.create({
    data: {
      phoneNormalized: phone,
      phoneDisplay: phone,
      creatorId: creator.id,
    },
  });
  const base = {
    creatorId: creator.id,
    customerId: customer.id,
    sourceType: "SALE",
    sourceId: uuid(),
    eventType: "EARN",
    eligibleSpend: 1000,
    ratePercent: 1,
    amount: 10,
    idempotencyKey: uuid(),
  };
  await prisma.creatorCommissionEntry.create({
    data: { ...base, availableAt: new Date(Date.now() - 1000) },
  });
  await prisma.creatorCommissionEntry.create({
    data: {
      ...base,
      sourceId: uuid(),
      idempotencyKey: uuid(),
      availableAt: new Date(Date.now() + 86400000),
    },
  });
  const payout = {
    op: "payout",
    creator: creator.id,
    reference: uuid(),
    amount: "8",
  };
  await expect(post({ ...payout, amount: "11" })).rejects.toThrow();
  const key = await post(payout);
  await expect(post(payout)).rejects.toThrow();
  const summary = await getCreatorCommissionSummary(creator.id);
  expect(summary?.pending.toNumber()).toBe(10);
  expect(summary?.available.toNumber()).toBe(2);
  await post({ op: "reverse", key, memo: "Transfer returned by bank" });
  expect(
    (await getCreatorCommissionSummary(creator.id))?.available.toNumber(),
  ).toBe(10);
});
