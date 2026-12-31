import "server-only";
import { Role, Prisma } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";
import { getNepalOperatingDateKey } from "@/lib/time";
import { ownerReview } from "./owner-review";
import { z } from "zod";

type Day = {
  day: string;
  closeId: string | null;
  variance: string | null;
  documents: number;
  unlinked: number;
  pending: number;
  unposted: number;
  bank: number;
  decision: string | null;
  note: string | null;
};
async function days(db: Prisma.TransactionClient) {
  return db.$queryRaw<Day[]>`
 WITH docs AS (
 SELECT (d.occurred+interval '345 minutes')::date AS dt,count(*)::int documents,
 count(*) FILTER(WHERE i.source IS NULL)::int unlinked
 FROM finance_documents d LEFT JOIN "InvoiceLink" i ON i.source=d.source GROUP BY 1 ORDER BY 1 DESC LIMIT 14
 ), p AS (
 SELECT (s."finalizedAt"+interval '345 minutes')::date dt,count(*)::int pending FROM "PaymentAllocation" a
 JOIN "Payment" t ON t.id=a."paymentId" JOIN "Sale" s ON t."sourceId"=s.id
 WHERE a.state NOT IN ('CONFIRMED','REFUNDED') GROUP BY 1
 ), u AS (
 SELECT e.day dt,count(*)::int unposted FROM finance_events e LEFT JOIN "BookEntry" b ON b.key=e.key
 WHERE b.key IS NULL OR b.amount<>e.amount OR b.debit<>e.debit OR b.credit<>e.credit GROUP BY 1
 ), bank AS (
 SELECT b.day dt,count(*)::int AS n FROM "BookEntry" b LEFT JOIN "BankMatch" m ON m.entry=b.key
 WHERE 'Bank' IN (b.debit,b.credit) AND m.entry IS NULL GROUP BY 1
 )
 SELECT d.dt::text AS day,c.id AS "closeId",c.variance::text,d.documents,d.unlinked,coalesce(p.pending,0) pending,
 coalesce(u.unposted,0) unposted,coalesce(bank.n,0) bank,h.decision,h.note
 FROM docs d LEFT JOIN "DailyClose" c ON c."operatingDate"=d.dt AND c.status='CLOSED'
 LEFT JOIN p ON p.dt=d.dt LEFT JOIN u ON u.dt=d.dt LEFT JOIN bank ON bank.dt=d.dt
 LEFT JOIN LATERAL (SELECT a.action AS decision,a.metadata->>'note' AS note FROM "AuditLog" a
 WHERE a."entityType"='PilotDay' AND a."entityId"=c.id AND a.action IN ('PILOT_CHECKED','PILOT_STOP')
 ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1) h ON true ORDER BY d.dt DESC`;
}
export function clearDay(d: Day) {
  return (
    !!d.closeId &&
    d.variance !== null &&
    Number(d.variance) === 0 &&
    !d.unlinked &&
    !d.pending &&
    !d.unposted &&
    !d.bank
  );
}
export function streak(rows: Day[]) {
  let n = 0;
  for (const row of rows) {
    if (!clearDay(row) || row.decision !== "PILOT_CHECKED") break;
    n++;
  }
  return n;
}
export async function pilot(role: Role) {
  assertRole(role, [Role.OWNER_ADMIN]);
  const rows = await days(prisma);
  const today = getNepalOperatingDateKey();
  const review = await ownerReview(
    role,
    rows[0]?.day ?? today,
    rows[0]?.day ?? today,
  );
  return {
    rows,
    streak: streak(rows),
    issues: Object.entries({
      ...review.issues,
      unknownStockValues: review.valuation.unknown,
    }).filter(([, v]) => v > 0),
  };
}
export async function recordPilot(actor: SessionUser, input: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const { id, note, decision } = z
    .object({
      id: z.string().uuid(),
      note: z.string().trim().min(8).max(240),
      decision: z.enum(["PILOT_CHECKED", "PILOT_STOP"]),
    })
    .parse(input);
  if (decision === "PILOT_CHECKED" && (await pilot(actor.role)).issues.length)
    throw new Error("Review exceptions first.");
  return prisma.$transaction(
    async (tx) => {
      const day = (await days(tx)).find((d) => d.closeId === id);
      if (!day || (decision === "PILOT_CHECKED" && !clearDay(day)))
        throw new Error("Close changed or unresolved");
      if (day.decision === decision && day.note === note) return;
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: decision,
          entityType: "PilotDay",
          entityId: id,
          metadata: { day: day.day, note },
        },
      });
    },
    { isolationLevel: "Serializable", timeout: 15000 },
  );
}
