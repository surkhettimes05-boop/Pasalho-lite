import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getPool } from "../database/connection.js";

const identity = z.object({
  code: z.string().regex(/^[A-Z0-9_-]{3,30}$/),
  phone: z.string().regex(/^\+9779[6-9]\d{8}$/),
});
const body = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("register"),
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254).toLowerCase(),
    phone: identity.shape.phone,
    existing: identity.shape.code.optional(),
    actor: z.string().uuid(),
  }),
  identity.extend({ op: z.literal("summary") }),
  identity.extend({ op: z.literal("approve"), actor: z.string().uuid() }),
  identity.extend({
    op: z.literal("pay"),
    actor: z.string().uuid(),
    reference: z.string().trim().min(3).max(120).toUpperCase(),
    amount: z.string().regex(/^\d{1,12}\.\d{2}$/),
  }),
]);
export async function liteCreatorRoutes(app: FastifyInstance) {
  app.post(
    "/internal/lite-creators",
    { bodyLimit: 2048 },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      const token = process.env.LITE_CREATOR_TOKEN;
      if (!token || token.length < 32)
        return reply.code(503).send({ error: "Disabled" });
      const expected = Buffer.from("Bearer " + token),
        actual = Buffer.from(req.headers.authorization ?? "");
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(expected, actual)
      )
        return reply.code(401).send({ error: "Unauthorized" });
      const result = body.safeParse(req.body);
      if (!result.success)
        return reply.code(400).send({ error: "Invalid request" });
      const b = result.data,
        db = await getPool().connect();
      const conflict = async () => {
        await db.query("ROLLBACK");
        return reply.code(409).send({ error: "Check identity or settlement" });
      };
      try {
        await db.query("BEGIN");
        if (b.op === "register") {
          // Serialize identity checks with the website's existing admin creation path.
          await db.query("LOCK TABLE creators IN SHARE ROW EXCLUSIVE MODE");
          const match = await db.query(
            `SELECT * FROM creators WHERE lower(contact_email)=$1 OR right(regexp_replace(contact_phone,'[^0-9]','','g'),10)=$2 OR creator_code=$3`,
            [b.email, b.phone.slice(-10), b.existing ?? null],
          );
          const c = match.rows[0];
          if (
            match.rows.length > 1 ||
            (c &&
              (c.status !== "ACTIVE" ||
                c.contact_email?.toLowerCase() !== b.email ||
                c.contact_phone?.replace(/\D/g, "").slice(-10) !==
                  b.phone.slice(-10) ||
                c.display_name !== b.name ||
                (b.existing && b.existing !== c.creator_code)))
          )
            return await conflict();
          const code =
            c?.creator_code ??
            b.existing ??
            "PAS-" + randomBytes(6).toString("hex").toUpperCase();
          if (!c)
            await db.query(
              "INSERT INTO creators(creator_code,display_name,contact_phone,contact_email,referral_slug,created_by) VALUES($1,$2,$3,$4,$5,$6)",
              [
                code,
                b.name,
                b.phone,
                b.email,
                "c-" +
                  code.toLowerCase().replace(/_/g, "-") +
                  "-" +
                  randomBytes(3).toString("hex"),
                "Lite/" + b.actor,
              ],
            );
          await db.query("COMMIT");
          return { code };
        }
        const row = await db.query(
          "SELECT id,referral_slug,status FROM creators WHERE creator_code=$1 AND right(regexp_replace(contact_phone,'[^0-9]','','g'),10)=$2" +
            (b.op === "summary" ? "" : " FOR UPDATE"),
          [b.code, b.phone.slice(-10)],
        );
        if (!row.rowCount) return await conflict();
        const c = row.rows[0],
          id = c.id;
        if (b.op === "summary") {
          const summary = await db.query(
            `SELECT
 (SELECT count(*)::int FROM creator_referral_visits WHERE creator_id=$1) visits,
 (SELECT count(*)::int FROM founding_members WHERE referral_creator=$1) founders,
 (SELECT coalesce(json_agg(x),'[]') FROM (SELECT founder_number AS slot,display_name AS name FROM founding_members WHERE referral_creator=$1 ORDER BY joined_at DESC LIMIT 20)x) recent,
 coalesce(sum(eligible_spend_npr) FILTER(WHERE event_status<>'REVERSED' AND source_system='COMMERCE'),0)::text sales,
 coalesce(sum(reward_amount_npr) FILTER(WHERE event_status='PENDING'),0)::text pending,
 count(*) FILTER(WHERE event_status='PENDING' AND available_at<=now())::int ready,
 count(*) FILTER(WHERE source_system='POS')::int legacy,
 founder_payable($1)::numeric(14,2)::text due,
 (SELECT coalesce(sum(amount_npr),0)::text FROM creator_payouts WHERE creator_id=$1) paid,
 (SELECT coalesce(json_agg(p),'[]') FROM (SELECT payment_reference AS ref,amount_npr::text AS amount FROM creator_payouts WHERE creator_id=$1 ORDER BY settled_at DESC LIMIT 10)p) transfers
 FROM creator_purchase_events WHERE creator_id=$1`,
            [id],
          );
          await db.query("COMMIT");
          return {
            ...summary.rows[0],
            slug: c.referral_slug,
            active: c.status === "ACTIVE",
          };
        }
        if (c.status !== "ACTIVE") return await conflict();
        if (b.op === "approve") {
          await db.query(
            "UPDATE creator_purchase_events SET event_status='APPROVED',updated_at=now() WHERE creator_id=$1 AND source_system='COMMERCE' AND event_status='PENDING' AND available_at<=now()",
            [id],
          );
          await db.query("COMMIT");
          return { ok: true };
        }
        const key = "lite-bank:" + b.reference;
        const prior = await db.query(
          "SELECT creator_id, amount_npr::text FROM creator_payouts WHERE upper(payment_reference)=$1 OR idempotency_key=$2",
          [b.reference, key],
        );
        if (prior.rowCount) {
          if (
            prior.rowCount !== 1 ||
            prior.rows[0].creator_id !== id ||
            prior.rows[0].amount_npr !== b.amount
          )
            return await conflict();
          await db.query("COMMIT");
          return { ok: true };
        }
        const events = await db.query(
          "SELECT source_system,event_status,available_at<=now() AS mature FROM creator_purchase_events WHERE creator_id=$1 ORDER BY available_at,id FOR UPDATE",
          [id],
        );
        if (
          events.rows.some(
            (e) =>
              e.source_system !== "COMMERCE" ||
              (e.event_status === "APPROVED" && !e.mature),
          )
        )
          return await conflict();
        const balance = await db.query(
          "SELECT founder_payable($1)::numeric(14,2)::text AS due",
          [id],
        );
        if (balance.rows[0].due !== b.amount || b.amount === "0.00")
          return await conflict();
        const actor = "Lite/" + b.actor;
        await db.query(
          "INSERT INTO creator_payouts(creator_id,amount_npr,payment_method,payment_reference,idempotency_key,created_by) VALUES($1,$2,'BANK_TRANSFER',$3,$4,$5)",
          [id, b.amount, b.reference, key, actor],
        );
        await db.query(
          "UPDATE creator_purchase_events SET event_status='PAID',updated_at=now() WHERE creator_id=$1 AND event_status='APPROVED'",
          [id],
        );
        await db.query(
          "INSERT INTO creator_reward_ledger(creator_id,entry_type,amount_npr,idempotency_key,note,actor) VALUES($1,'PAYOUT',-$2::numeric,$3,$4,$5)",
          [id, b.amount, "creator-payout:" + key, b.reference, actor],
        );
        await db.query("COMMIT");
        return { ok: true };
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      } finally {
        db.release();
      }
    },
  );
}
