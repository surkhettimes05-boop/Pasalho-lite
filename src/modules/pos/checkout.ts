import "server-only";
import { z } from "zod";
import { Role, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/authorization";
import { BusinessError } from "@/lib/business-error";
import { getNepalOperatingDateKey, parseOperatingDate } from "@/lib/time";

const D = Prisma.Decimal;
const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9._-]{3,80}$/);
const money = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/)
  .refine((n) => Number(n) > 0);
const offerSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(60),
  sku: z.string().trim().toUpperCase().min(1),
  companion: z.string().trim().toUpperCase().optional(),
  supplierId: z.string().uuid().optional(),
  minQty: z
    .string()
    .regex(/^\d{1,8}(\.\d{1,3})?$/)
    .refine((n) => Number(n) > 0),
  discount: money,
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
});

export async function createOffer(actor: SessionUser, input: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const c = offerSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUniqueOrThrow({
      where: { sku: c.sku, active: true },
      include: {
        stockBalances: { where: { location: { code: "STORE_MAIN" } } },
      },
    });
    const partner = c.companion
      ? await tx.product.findUniqueOrThrow({
          where: { sku: c.companion, active: true },
        })
      : null;
    if (c.supplierId)
      await tx.supplier.findUniqueOrThrow({
        where: { id: c.supplierId, active: true },
      });
    const floor = D.max(
      product.costPrice,
      product.stockBalances[0]?.averageUnitCost ?? 0,
    );
    const price = product.sellingPrice.sub(c.discount);
    if (
      price.lt(floor) ||
      price.lte(0) ||
      partner?.id === product.id ||
      c.startsAt >= c.endsAt
    )
      throw new BusinessError(
        "OFFER_INVALID",
        "Check the date range, companion and minimum price.",
      );
    const row = await tx.offer.create({
      data: {
        id: c.id,
        productId: product.id,
        name: c.name,
        minQty: c.minQty,
        discount: c.discount,
        companionId: partner?.id,
        supplierId: c.supplierId,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
      },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: "OFFER_CREATED",
        entityType: "Offer",
        entityId: row.id,
        afterData: JSON.parse(JSON.stringify(row)),
      },
    });
    return row;
  });
}
export async function stopOffer(actor: SessionUser, id: string) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  await prisma.$transaction([
    prisma.offer.update({
      where: { id, active: true },
      data: { active: false },
    }),
    prisma.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: "OFFER_STOPPED",
        entityType: "Offer",
        entityId: id,
      },
    }),
  ]);
}

const event = z.object({
  eventKey: code,
  method: z.enum(["QR", "CARD"]),
  reference: code,
  amount: money,
  state: z.enum(["PENDING", "CONFIRMED", "FAILED", "REVERSED", "REFUNDED"]),
});
const next: Record<string, string[]> = {
  PENDING: ["CONFIRMED", "FAILED", "REVERSED"],
  FAILED: ["CONFIRMED"],
  CONFIRMED: ["REVERSED", "REFUNDED"],
  REVERSED: [],
  REFUNDED: [],
};
export async function reconcile(
  actor: SessionUser,
  day: string,
  statement: string,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const date = parseOperatingDate(day);
  if (day > getNepalOperatingDateKey() || statement.length > 150000)
    throw new BusinessError("IMPORT", "Invalid statement date or size.");
  const lines = statement.trim().split(/\r?\n/);
  if (
    lines.length < 2 ||
    lines.length > 501 ||
    lines.shift()?.replace(/^\uFEFF/, "") !==
      "event,method,reference,amount,state"
  )
    throw new BusinessError(
      "IMPORT",
      "Check header and limit the file to 500 events.",
    );
  const entries = lines.map((line, i) => {
    const parts = line.split(",").map((s) => s.trim());
    const [eventKey, method, reference, amount, state] = parts;
    const row = event.safeParse({ eventKey, method, reference, amount, state });
    if (!row.success || parts.length !== 5)
      throw new BusinessError("IMPORT", "Invalid statement row " + (i + 2));
    return row.data;
  });
  return prisma.$transaction(
    async (tx) => {
      let exceptions = 0,
        duplicates = 0;
      for (const e of entries) {
        const existing = await tx.settlementEvent.findUnique({
          where: { eventKey: e.eventKey },
        });
        if (existing) {
          if (
            existing.method !== e.method ||
            existing.reference !== e.reference ||
            !existing.amount.eq(e.amount) ||
            existing.state !== e.state ||
            existing.day.getTime() !== date.getTime()
          )
            throw new BusinessError(
              "IMPORT",
              "Event ID reused with changed details.",
            );
          duplicates++;
          continue;
        }
        const leg = await tx.paymentAllocation.findUnique({
          where: {
            method_reference: { method: e.method, reference: e.reference },
          },
        });
        let result = "UNMATCHED";
        if (leg) {
          const refunded =
            e.state === "REFUNDED"
              ? (
                  await tx.refundAllocation.aggregate({
                    where: { allocationId: leg.id },
                    _sum: { amount: true },
                  })
                )._sum.amount
              : null;
          if (!leg.amount.eq(e.amount)) result = "AMOUNT_MISMATCH";
          else if (e.state === "REFUNDED" && !refunded?.eq(leg.amount))
            result = "CHECK_REFUND";
          else if (leg.state === e.state) result = "DUPLICATE";
          else if (!next[leg.state]?.includes(e.state))
            result = "CHECK_SEQUENCE";
          else {
            await tx.paymentAllocation.update({
              where: { id: leg.id },
              data: { state: e.state },
            });
            result = "MATCHED";
          }
        }
        if (result === "DUPLICATE") duplicates++;
        else if (
          result !== "MATCHED" ||
          ["FAILED", "REVERSED"].includes(e.state)
        )
          exceptions++;
        await tx.settlementEvent.create({
          data: { ...e, day: date, result, actorId: actor.id },
        });
      }
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: "SETTLEMENT_IMPORT",
          entityType: "Statement",
          entityId: day,
          metadata: { rows: entries.length, duplicates, exceptions },
        },
      });
      return { duplicates, exceptions };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30000,
    },
  );
}
