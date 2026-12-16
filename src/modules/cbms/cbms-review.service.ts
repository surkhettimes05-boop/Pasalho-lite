import { randomUUID } from "node:crypto";
import { CbmsReviewStatus, Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { assertCbmsSimulationEnabled, type MockCbmsAdapter, type MockDeliveryOutcome } from "./cbms-review-adapter";

const MAX_ATTEMPTS = 4;
const LEASE_MS = 30_000;

async function claimNext(now: Date) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM "CbmsReviewOutbox" o
      WHERE o."status" IN ('PENDING', 'RETRY_WAIT') AND o."nextAttemptAt" <= ${now}
        AND o."attemptCount" < ${MAX_ATTEMPTS}
        AND EXISTS (SELECT 1 FROM "FiscalReviewDocument" d
          WHERE d."invoiceId" = o."invoiceId" AND d.sha256 = o."documentSha256")
      ORDER BY o."nextAttemptAt", o."createdAt" LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
    if (!rows[0]) return null;
    const token = randomUUID();
    const outbox = await tx.cbmsReviewOutbox.update({ where: { id: rows[0].id }, data: {
      status: CbmsReviewStatus.IN_FLIGHT, claimToken: token,
      leaseUntil: new Date(Date.now() + LEASE_MS), attemptCount: { increment: 1 },
    } });
    await tx.cbmsReviewAttempt.create({ data: { outboxId: outbox.id, attemptNumber: outbox.attemptCount,
      event: "STARTED", outcome: "MOCK_DISPATCH_STARTED" } });
    return { outbox, token };
  });
}

function nextState(outcome: MockDeliveryOutcome, attemptCount: number, now: Date) {
  if (outcome.kind === "ACKNOWLEDGED") return { status: CbmsReviewStatus.ACKNOWLEDGED, nextAttemptAt: now };
  if (outcome.kind === "REJECTED") return { status: CbmsReviewStatus.REJECTED, nextAttemptAt: now };
  if (outcome.kind === "RETRYABLE_NOT_SENT" && attemptCount < MAX_ATTEMPTS) {
    return { status: CbmsReviewStatus.RETRY_WAIT,
      nextAttemptAt: new Date(now.getTime() + Math.min(1000 * 2 ** (attemptCount - 1), 60_000)) };
  }
  return { status: CbmsReviewStatus.UNRESOLVED, nextAttemptAt: now };
}

async function finishClaim(id: string, token: string, outcome: MockDeliveryOutcome, now: Date) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CbmsReviewOutbox" WHERE id = ${id} FOR UPDATE`;
    const outbox = await tx.cbmsReviewOutbox.findUniqueOrThrow({ where: { id } });
    const active = outbox.status === CbmsReviewStatus.IN_FLIGHT && outbox.claimToken === token;
    await tx.cbmsReviewAttempt.createMany({ data: [{ outboxId: id, attemptNumber: outbox.attemptCount,
      event: active ? "RESULT" : "LATE_RESULT", outcome: outcome.kind,
      httpStatus: outcome.httpStatus, responseCode: /^MOCK_[A-Z_]+$/.test(outcome.code) ? outcome.code : null,
      evidenceSha256: outcome.evidenceSha256 }], skipDuplicates: true });
    if (!active) return outbox;
    const state = nextState(outcome, outbox.attemptCount, now);
    const updated = await tx.cbmsReviewOutbox.update({ where: { id }, data: {
      ...state, claimToken: null, leaseUntil: null, lastOutcome: outcome.kind,
    } });
    await tx.auditLog.create({ data: { action: "CBMS_REVIEW_TRANSMISSION_RESULT",
      entityType: "CbmsReviewOutbox", entityId: id,
      afterData: { invoiceId: outbox.invoiceId, attemptCount: outbox.attemptCount,
        status: updated.status, outcome: outcome.kind,
        code: /^MOCK_[A-Z_]+$/.test(outcome.code) ? outcome.code : "MOCK_UNRECOGNIZED" } } });
    return updated;
  });
}

export async function recoverExpiredCbmsClaims(now = new Date()) {
  assertCbmsSimulationEnabled();
  const expired = await prisma.cbmsReviewOutbox.findMany({ where: {
    status: CbmsReviewStatus.IN_FLIGHT, leaseUntil: { lt: now },
  }, select: { id: true, claimToken: true }, take: 100 });
  let recovered = 0;
  for (const claim of expired) {
    const result = await finishClaim(claim.id, claim.claimToken!, { kind: "AMBIGUOUS", code: "MOCK_LEASE_EXPIRED" }, now);
    if (result.status === CbmsReviewStatus.UNRESOLVED) recovered += 1;
  }
  return recovered;
}

export async function processCbmsReviewQueue(adapter: MockCbmsAdapter, limit = 10, now = new Date()) {
  assertCbmsSimulationEnabled();
  await recoverExpiredCbmsClaims(now);
  const processed = [];
  for (let index = 0; index < Math.min(Math.max(limit, 1), 50); index += 1) {
    const claim = await claimNext(now);
    if (!claim) break;
    let outcome: MockDeliveryOutcome;
    try {
      outcome = await adapter.send({ invoiceId: claim.outbox.invoiceId,
        documentSha256: claim.outbox.documentSha256, requestKey: claim.outbox.id });
    } catch {
      outcome = { kind: "AMBIGUOUS", code: "MOCK_ADAPTER_EXCEPTION" };
    }
    processed.push(await finishClaim(claim.outbox.id, claim.token, outcome, new Date()));
  }
  return processed;
}

export async function addCbmsManualReview(actor: SessionUser, outboxId: string, reason: string) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const clean = reason.trim();
  if (clean.length < 3 || clean.length > 500) throw new BusinessError("CBMS_REVIEW_REASON", "Review reason must be 3–500 characters.");
  return prisma.$transaction(async (tx) => {
    const outbox = await tx.cbmsReviewOutbox.findUniqueOrThrow({ where: { id: outboxId } });
    if (outbox.status !== CbmsReviewStatus.UNRESOLVED && outbox.status !== CbmsReviewStatus.REJECTED) {
      throw new BusinessError("CBMS_REVIEW_STATUS", "Only unresolved or rejected simulations need manual review.");
    }
    const event = await tx.cbmsReviewEvent.create({ data: { outboxId, actorUserId: actor.id, reason: clean } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "CBMS_REVIEW_MANUAL_NOTE",
      entityType: "CbmsReviewOutbox", entityId: outboxId,
      afterData: { reviewEventId: event.id, invoiceId: outbox.invoiceId, status: outbox.status, reason: clean } } });
    return event;
  });
}

export async function getCbmsReviewDashboard(actor: SessionUser) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  return prisma.$transaction(async (tx) => {
  const [outboxes, invoiceCount, outboxCount, statusGroups] = await Promise.all([
    tx.cbmsReviewOutbox.findMany({ include: {
      invoice: { select: { id: true, internalNumber: true, series: { select: { seriesKey: true } },
        document: { select: { sha256: true } } } },
      attempts: { orderBy: { createdAt: "desc" }, take: 2 },
      _count: { select: { reviews: true } },
    }, orderBy: { createdAt: "desc" }, take: 200 }),
    tx.fiscalInvoice.count(), tx.cbmsReviewOutbox.count(),
    tx.cbmsReviewOutbox.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(Object.values(CbmsReviewStatus).map((status) =>
    [status, statusGroups.find((group) => group.status === status)?._count._all ?? 0]));
  return { rows: outboxes.map((row) => ({
    id: row.id, invoiceId: row.invoiceId, series: row.invoice.series.seriesKey,
    internalNumber: row.invoice.internalNumber, status: row.status, attemptCount: row.attemptCount,
    nextAttemptAt: row.nextAttemptAt, lastOutcome: row.lastOutcome, createdAt: row.createdAt,
    documentHashMatches: row.documentSha256 === row.invoice.document?.sha256,
    lastAttempt: row.attempts[0] ? { event: row.attempts[0].event, outcome: row.attempts[0].outcome,
      createdAt: row.attempts[0].createdAt } : null,
    manualReviewCount: row._count.reviews,
  })), counts, missingOutboxCount: Math.max(0, invoiceCount - outboxCount),
  hashMismatchCount: outboxes.filter((row) => row.documentSha256 !== row.invoice.document?.sha256).length };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
