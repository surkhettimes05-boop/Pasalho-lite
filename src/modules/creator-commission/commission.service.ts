import { anniversary, settlementDate } from "../membership/founder";
import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

const rate = new Prisma.Decimal("1.00");


function commission(spend: Prisma.Decimal, ratePercent: Prisma.Decimal) {
  return spend.mul(ratePercent).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export async function recordCreatorEarn(tx: Prisma.TransactionClient, input: {
  customerId: string;
  sourceType: "SALE" | "CUSTOMER_ORDER";
  sourceId: string;
  eligibleSpend: Prisma.Decimal;
  occurredAt: Date;
}) {
  if (!input.eligibleSpend.greaterThan(0)) return null;
  const customer = await tx.customer.findUnique({ where: { id: input.customerId }, include: { creator: true } });
  if (!customer?.creator || customer.membershipNumber === null || customer.membershipStatus !== "ACTIVE") return null;
  if (customer.membershipTier !== "FOUNDING_1000" || !customer.phoneVerifiedAt || !customer.active) return null;
  const [link] = await tx.$queryRaw<{ joined: Date }[]>`SELECT joined FROM "FounderLink"
    WHERE customer=${customer.id} AND creator=${customer.creator.id}`;
  if (!link || input.occurredAt < link.joined || input.occurredAt >= anniversary(link.joined)) return null;
  // Pausing a creator stops new referrals, not commission on previously linked customers.
  return tx.creatorCommissionEntry.create({
    data: {
      creatorId: customer.creator.id,
      customerId: customer.id,
      eventType: "EARN",
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      eligibleSpend: input.eligibleSpend,
      ratePercent: rate,
      amount: commission(input.eligibleSpend, rate),
      availableAt: settlementDate(input.occurredAt),
      idempotencyKey: `creator-earn:${input.sourceType}:${input.sourceId}`,
    },
  });
}

export async function recordCreatorReversal(tx: Prisma.TransactionClient, input: {
  originalSourceType: "SALE" | "CUSTOMER_ORDER";
  originalSourceId: string;
  returnId: string;
  refundedMerchandise: Prisma.Decimal;
  occurredAt: Date;
}) {
  const original = await tx.creatorCommissionEntry.findUnique({
    where: { idempotencyKey: `creator-earn:${input.originalSourceType}:${input.originalSourceId}` },
  });
  if (!original || !input.refundedMerchandise.greaterThan(0)) return null;
  const prior = await tx.creatorCommissionEntry.aggregate({
    where: { eventType: "REVERSAL", originSourceId: input.originalSourceId, sourceType: input.originalSourceType },
    _sum: { eligibleSpend: true, amount: true },
  });
  const previouslyRefunded = (prior._sum.eligibleSpend ?? new Prisma.Decimal(0)).abs();
  const newCumulativeRefund = Prisma.Decimal.min(original.eligibleSpend, previouslyRefunded.add(input.refundedMerchandise));
  const targetReversal = commission(newCumulativeRefund, original.ratePercent);
  const previouslyReversed = (prior._sum.amount ?? new Prisma.Decimal(0)).abs();
  const amount = targetReversal.sub(previouslyReversed);
  if (amount.lessThan(0)) throw new Error("Creator commission reversal exceeds earned commission.");
  return tx.creatorCommissionEntry.create({
    data: {
      creatorId: original.creatorId,
      customerId: original.customerId,
      eventType: "REVERSAL",
      sourceType: input.originalSourceType,
      sourceId: input.returnId,
      originSourceId: input.originalSourceId,
      eligibleSpend: newCumulativeRefund.sub(previouslyRefunded).negated(),
      ratePercent: original.ratePercent,
      amount: amount.negated(),
      availableAt: input.occurredAt,
      idempotencyKey: `creator-reversal:${input.returnId}`,
    },
  });
}

export async function getCreatorCommissionSummary(creatorId: string) {
  const [creator, entries] = await Promise.all([
    prisma.creator.findUnique({ where: { id: creatorId } }),
    prisma.creatorCommissionEntry.findMany({ where: { creatorId }, orderBy: { createdAt: "desc" } }),
  ]);
  if (!creator) return null;
  const now = new Date();
  const zero = new Prisma.Decimal(0);
  const total = entries.reduce((sum, entry) => sum.add(entry.amount), zero);
  const earnedBySource = new Map(entries.filter((entry) => entry.eventType === "EARN")
    .map((entry) => [entry.sourceId, entry]));
  const pending = entries.reduce((sum, entry) => {
    const original = entry.eventType === "EARN" ? entry : earnedBySource.get(entry.originSourceId ?? "");
    return original && original.availableAt > now ? sum.add(entry.amount) : sum;
  }, zero);
  const [payments] = await prisma.$queryRaw<{settled:Prisma.Decimal}[]>`
    SELECT settled FROM finance_creator WHERE id=${creatorId}`;
  const settled = payments?.settled ?? zero;
  const balance = total.sub(settled);
  return { creator, total: balance, pending, settled, available: balance.sub(pending), entries };
}
