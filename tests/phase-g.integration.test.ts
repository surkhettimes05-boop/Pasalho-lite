import { describe, it, expect } from "vitest";
import { prisma } from "@/lib/db";
import { rolledBackForContention } from "@/lib/write-conflict";
import { pilot, recordPilot, streak } from "@/modules/reports/pilot";

describe("Pilot safeguards", () => {
  it("accepts confirmed transaction rollbacks only", () => {
    const failure = (originalCode: string) =>
      new Error("driver", {
        cause: { kind: "TransactionWriteConflict", originalCode },
      });
    expect(rolledBackForContention(failure("40001"))).toBe(true);
    expect(rolledBackForContention(failure("40P01"))).toBe(true);
    expect(rolledBackForContention(failure("08006"))).toBe(false);
    expect(rolledBackForContention(new Error("TransactionWriteConflict"))).toBe(
      false,
    );
    expect(rolledBackForContention(new Error("timeout"))).toBe(false);
  });
  it("requires an unbroken run of reconciled closes and invalidates a stale check", () => {
    const days = Array.from({ length: 14 }, (_, i) => ({
      day: String(i),
      closeId: "close" + i,
      variance: "0.00",
      documents: 10,
      unlinked: 0,
      pending: 0,
      unposted: 0,
      bank: 0,
      decision: "PILOT_CHECKED",
      note: "Reviewed",
    }));
    expect(streak(days)).toBe(14);
    for (const issue of [
      { closeId: null },
      { variance: "1" },
      { decision: "PILOT_STOP" },
      { decision: null },
      { bank: 1 },
      { pending: 1 },
      { unposted: 1 },
      { unlinked: 1 },
    ]) {
      expect(
        streak(days.map((d, i) => (i === 3 ? { ...d, ...issue } : d))),
      ).toBe(3);
    }
  });
  it("guards pilot decisions and rejects missing close evidence", async () => {
    const owner = await prisma.user.findUniqueOrThrow({
      where: { email: process.env.SEED_OWNER_EMAIL },
    });
    await expect(pilot("CASHIER_STORE")).rejects.toMatchObject({
      code: "UNAUTHORIZED_ACTION",
    });
    await expect(
      recordPilot({ ...owner, role: "CASHIER_STORE" }, {}),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
    expect((await pilot(owner.role)).rows.length).toBeLessThanOrEqual(14);
    await expect(
      recordPilot(owner, {
        id: crypto.randomUUID(),
        decision: "PILOT_STOP",
        note: "Missing close",
      }),
    ).rejects.toThrow(/Close changed/);
  });
});

it("two cashier identities racing for the last unit produce one receipt and one shortage", async () => {
  const { createProduct } = await import("@/modules/products/product.service");
  const { postPurchaseReceipt } =
    await import("@/modules/receiving/receipt.service");
  const { createSupplier } =
    await import("@/modules/receiving/supplier.service");
  const { finalizeSale } = await import("@/modules/pos/pos.service");
  const owner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL },
  });
  const sku = "G-" + crypto.randomUUID().slice(0, 10).toUpperCase();
  const product = await createProduct(owner, {
    sku,
    name: sku,
    category: "Test",
    barcode: "",
    unit: "pcs",
    sellingPrice: "120",
    costPrice: "100",
    mrp: "130",
    active: true,
    warehouseMinStock: "0",
    storeMinStock: "0",
  });
  const supplier = await createSupplier(owner, {
    name: sku,
    phone: "",
    notes: "",
  });
  await postPurchaseReceipt(owner, {
    supplierId: supplier.id,
    supplierReference: sku,
    notes: "",
    idempotencyKey: crypto.randomUUID(),
    items: [{ productId: product.id, quantity: "1", unitCost: "100" }],
  });
  const cashiers = await Promise.all(
    [1, 2].map((n) =>
      prisma.user.create({
        data: {
          name: "Test cashier " + n,
          role: "CASHIER_STORE",
          email: sku + n + "@example.invalid",
          passwordHash: "disabled",
        },
      }),
    ),
  );
  const results = await Promise.allSettled(
    cashiers.map((actor) =>
      finalizeSale(actor, {
        idempotencyKey: crypto.randomUUID(),
        paymentMethod: "CASH",
        items: [{ productId: product.id, quantity: "1" }],
      }),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
    code: "INSUFFICIENT_STOCK",
  });
  const sale = await prisma.saleItem.findMany({
    where: { productId: product.id },
  });
  expect(sale).toHaveLength(1);
  expect(
    await prisma.payment.count({ where: { sourceId: sale[0].saleId } }),
  ).toBe(1);
  expect(
    await prisma.inventoryMovement.count({
      where: { productId: product.id, type: "POS_SALE" },
    }),
  ).toBe(1);
  expect(
    (
      await prisma.stockBalance.findFirstOrThrow({
        where: { productId: product.id, location: { code: "STORE_MAIN" } },
      })
    ).onHand.toNumber(),
  ).toBe(0);
});
