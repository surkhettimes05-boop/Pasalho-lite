import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { z } from "zod";

const reply = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
export async function POST(req: Request) {
  const key = process.env.CREATOR_STATEMENT_TOKEN;
  if (!key || key.length < 32 || key === process.env.LITE_CREATOR_TOKEN)
    return reply({}, 503);
  const auth = Buffer.from(req.headers.get("authorization") ?? ""),
    expected = Buffer.from("Bearer " + key);
  if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
    return reply({}, 401);
  const input = z
    .object({
      code: z.string().regex(/^[A-Z0-9_-]{3,30}$/),
      phone: z.string().regex(/^[9][6-9]\d{8}$/),
    })
    .strict()
    .safeParse(await req.json().catch(() => null));
  if (!input.success) return reply({}, 400);
  const [row] = await prisma.$queryRaw<
    object[]
  >`SELECT f.pending::text, (f.matured-f.settled)::text due, f.settled::text paid,
 (f.matured+f.pending)::text earned,
 (SELECT count(*)::int FROM "FounderLink" WHERE creator=c.id) AS linked,
 (SELECT count(*)::int FROM "CreatorCommissionEntry" WHERE "creatorId"=c.id AND "eventType"='EARN') purchases,
 (SELECT coalesce(sum("eligibleSpend"),0)::text FROM "CreatorCommissionEntry" WHERE "creatorId"=c.id) sales,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT to_char("createdAt"+interval '345 minutes','YYYY-MM') AS month,sum(amount)::text earned
 FROM "CreatorCommissionEntry" WHERE "creatorId"=c.id GROUP BY 1 ORDER BY 1 DESC LIMIT 6)t) months,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT "createdAt" AS at,"eligibleSpend"::text AS sales, amount::text AS earned,
 CASE WHEN "eventType"='REVERSAL' THEN 'Return' WHEN "sourceType"='SALE' THEN 'Store' ELSE 'COD' END AS label
 FROM "CreatorCommissionEntry" WHERE "creatorId"=c.id ORDER BY "createdAt" DESC LIMIT 15)t) recent,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT posted AS at, CASE WHEN debit='CommissionDue' THEN amount ELSE -amount END::text amount
 FROM "BookEntry" WHERE creator=c.id ORDER BY posted DESC LIMIT 10)t) transfers
 FROM "Creator" c JOIN finance_creator f ON c.id=f.id
 WHERE c.code=${input.data.code} AND c.phone=${"+977" + input.data.phone} AND c.status='ACTIVE'`;
  return row ? reply(row) : reply({}, 404);
}
