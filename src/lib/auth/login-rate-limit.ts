import { createHmac, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";

export function getLoginRateLimitKey(email: string) {
  // Only the normalized identifier matters. Forwarded headers are untrusted.
  return createHmac("sha256", env.AUTH_SECRET)
    .update("pasalho:login:v1\0")
    .update(email.trim().toLowerCase())
    .digest("hex");
}

// Reserve before verifying credentials. Concurrent attempts cannot all pass
// an independent read followed by a later increment. Use the database clock.
export async function reserveLoginAttempt(email: string) {
  const id = getLoginRateLimitKey(email);
  const reservation = randomUUID();
  const rows = await prisma.$queryRaw<{ reservation: string }[]>`
    WITH expired AS (
      SELECT "id" FROM "LoginThrottle"
       WHERE "expiresAt" <= statement_timestamp() AND "id" <> ${id}
       ORDER BY "expiresAt" LIMIT 32 FOR UPDATE SKIP LOCKED
    ), cleaned AS (
      DELETE FROM "LoginThrottle" t USING expired e WHERE t."id" = e."id"
    )
    INSERT INTO "LoginThrottle" AS t ("id", "attempts", "reservation", "expiresAt")
    VALUES (${id}, 1, ${reservation}::uuid, statement_timestamp() + interval '15 minutes')
    ON CONFLICT ("id") DO UPDATE SET
      "attempts" = CASE WHEN t."expiresAt" <= statement_timestamp() THEN 1 ELSE t."attempts" + 1 END,
      "expiresAt" = CASE WHEN t."expiresAt" <= statement_timestamp()
                         THEN EXCLUDED."expiresAt" ELSE t."expiresAt" END,
      "reservation" = EXCLUDED."reservation"
    WHERE t."expiresAt" <= statement_timestamp() OR t."attempts" < 5
    RETURNING "reservation"
  `;
  return rows[0]?.reservation === reservation ? { id, reservation } : null;
}

export async function clearLoginFailures(attempt: { id: string; reservation: string }) {
  // A slow successful response must never erase a newer attempt or window.
  await prisma.loginThrottle.deleteMany({ where: attempt });
}
