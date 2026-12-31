import { randomUUID } from "node:crypto";
import { beforeAll, it, expect } from "vitest";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";
import { getNepalOperatingDateKey } from "@/lib/time";
import { getDailyClosePreview } from "@/modules/daily-close/daily-close.service";
import { createProduct } from "@/modules/products/product.service";
import { adjustInventory } from "@/modules/inventory/inventory.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createOffer, stopOffer, reconcile } from "@/modules/pos/checkout";
import { processReturn } from "@/modules/returns/return.service";

let owner: SessionUser;
beforeAll(async () => {
  owner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL },
  });
});
async function stock(unit = "pcs") {
  const sku = "E-" + randomUUID().slice(0, 10).toUpperCase();
  const product = await createProduct(owner, {
    sku,
    barcode: "",
    name: sku,
    category: "Test",
    unit,
    costPrice: "10",
    sellingPrice: "2305",
    mrp: "2400",
    warehouseMinStock: "0",
    storeMinStock: "0",
    active: true,
  });
  const locationId = (
    await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } })
  ).id;
  await adjustInventory(owner, {
    productId: product.id,
    locationId,
    direction: "IN",
    quantity: "30",
    reason: "Phase E stock",
    idempotencyKey: randomUUID(),
  });
  return product;
}
const day = getNepalOperatingDateKey();
function statement(
  ref: string,
  state: string,
  amount = "1305",
  key = randomUUID(),
) {
  return (
    "event,method,reference,amount,state\n" +
    [key, "QR", ref, amount, state].join(",")
  );
}
it("separates change and drawer cash, tolerates late success and rejects duplicate collection", async () => {
  const product = await stock();
  const qrRef = randomUUID().toUpperCase();
  const input = {
    items: [{ productId: product.id, quantity: "1" }],
    paymentMethod: "SPLIT" as const,
    cashPortion: "1000",
    tendered: "1500",
    qrRef,
    idempotencyKey: randomUUID(),
  };
  const before = (await getDailyClosePreview(day)).snapshot;
  const first = await finalizeSale(owner, input);
  expect((await finalizeSale(owner, input)).payment.id).toBe(first.payment.id);
  await expect(
    finalizeSale(owner, { ...input, tendered: "1600" }),
  ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  await expect(
    finalizeSale(owner, { ...input, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: "REFERENCE_USED" });
  const after = (await getDailyClosePreview(day)).snapshot;
  expect(after.cashPosSales.sub(before.cashPosSales).toNumber()).toBe(1000);
  expect(after.qrNonCashSales.sub(before.qrNonCashSales).toNumber()).toBe(1305);
  const leg = () =>
    prisma.paymentAllocation.findUniqueOrThrow({
      where: { method_reference: { method: "QR", reference: qrRef } },
    });
  expect((await leg()).state).toBe("PENDING");
  const confirm = statement(qrRef, "CONFIRMED");
  await expect(
    reconcile({ ...owner, role: "CASHIER_STORE" }, day, confirm),
  ).rejects.toThrow();
  expect(
    (await reconcile(owner, day, statement(qrRef, "CONFIRMED", "1304")))
      .exceptions,
  ).toBe(1);
  expect(
    (await reconcile(owner, day, statement(randomUUID(), "CONFIRMED")))
      .exceptions,
  ).toBe(1);
  await reconcile(owner, day, statement(qrRef, "FAILED"));
  expect((await leg()).state).toBe("FAILED");
  expect((await reconcile(owner, day, confirm)).exceptions).toBe(0);
  expect((await reconcile(owner, day, confirm)).duplicates).toBe(1);
  expect(
    (await reconcile(owner, day, statement(qrRef, "CONFIRMED"))).duplicates,
  ).toBe(1);
  await expect(
    reconcile(owner, day, confirm.replace("CONFIRMED", "FAILED")),
  ).rejects.toThrow();
  expect((await leg()).state).toBe("CONFIRMED");
  await reconcile(owner, day, statement(qrRef, "REVERSED"));
  expect(
    (await reconcile(owner, day, statement(qrRef, "CONFIRMED"))).exceptions,
  ).toBe(1);
  expect((await leg()).state).toBe("REVERSED");
});
it("allocates two returns across three original tenders without over-refunding", async () => {
  const product = await stock();
  const qrRef = randomUUID().toUpperCase();
  const { sale, payment } = await finalizeSale(owner, {
    items: [{ productId: product.id, quantity: "2" }],
    paymentMethod: "SPLIT" as const,
    cashPortion: "1000",
    cardPortion: "2305",
    cardRef: randomUUID(),
    qrRef,
    idempotencyKey: randomUUID(),
  });
  await reconcile(owner, day, statement(qrRef, "CONFIRMED"));
  const refund = () =>
    processReturn(owner, {
      sourceType: "SALE",
      sourceId: sale.id,
      reason: "Phase E return",
      idempotencyKey: randomUUID(),
      items: [
        {
          originalLineId: sale.items[0].id,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "1",
        },
      ],
    });
  const totals = async () =>
    Promise.all(
      ["CASH", "CARD", "QR"].map(
        async (method) =>
          (
            await prisma.refundAllocation.aggregate({
              where: { allocationId: payment.id + ":" + method },
              _sum: { amount: true },
            })
          )._sum.amount?.toNumber() ?? 0,
      ),
    );
  await refund();
  expect(await totals()).toEqual([1000, 1305, 0]);
  expect(
    (await reconcile(owner, day, statement(qrRef, "REFUNDED"))).exceptions,
  ).toBe(1);
  await refund();
  expect(await totals()).toEqual([1000, 2305, 1305]);
  expect(
    (await reconcile(owner, day, statement(qrRef, "REFUNDED"))).exceptions,
  ).toBe(0);
});
it("prices by unit and applies the strongest eligible offer only", async () => {
  const p = await stock(),
    kg = await stock("kg");
  const supplier = await prisma.supplier.create({ data: { name: p.sku } });
  const offer = {
    id: randomUUID(),
    name: "Partner deal",
    sku: p.sku,
    companion: kg.sku,
    supplierId: supplier.id,
    minQty: "2",
    discount: "105",
    startsAt: new Date(Date.now() - 10000),
    endsAt: new Date(Date.now() + 600000),
  };
  await expect(
    createOffer(owner, { ...offer, discount: "2300" }),
  ).rejects.toMatchObject({ code: "OFFER_INVALID" });
  await createOffer(owner, offer);
  await createOffer(owner, {
    ...offer,
    id: randomUUID(),
    discount: "5",
    companion: undefined,
  });
  const pay = (quantity: string, bundle = true) =>
    finalizeSale(owner, {
      items: [
        { productId: p.id, quantity },
        ...(bundle ? [{ productId: kg.id, quantity: "0.5" }] : []),
      ],
      paymentMethod: "CARD",
      cardRef: randomUUID(),
      idempotencyKey: randomUUID(),
    });
  await expect(pay("0.5")).rejects.toMatchObject({ code: "WHOLE_UNIT" });
  expect((await pay("1")).payment.amount.toNumber()).toBe(3457.5);
  expect((await pay("2", false)).payment.amount.toNumber()).toBe(4600);
  const { payment, sale } = await pay("2");
  expect(payment.amount.toNumber()).toBe(5552.5);
  const line = sale.items.find((i) => i.productId === p.id)!;
  expect(line.promotionReference).toBe(offer.id);
  await stopOffer(owner, offer.id);
  await processReturn(owner, {
    sourceType: "SALE",
    sourceId: sale.id,
    reason: "Partial deal return",
    idempotencyKey: randomUUID(),
    items: [
      {
        originalLineId: line.id,
        quantity: "1",
        physicallyReturned: true,
        restockQuantity: "1",
      },
    ],
  });
  expect(
    (
      await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })
    ).refundedAmount.toNumber(),
  ).toBe(2200);
  expect((await pay("2")).payment.amount.toNumber()).toBe(5752.5);
});
