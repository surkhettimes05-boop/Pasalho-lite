import { founderMobile, founderPass, keyMarker } from "../services/founderPass.js";
import { FastifyInstance } from "fastify";
import { z } from "zod";
import { getPool } from "../database/connection.js";
import {
  authenticateCustomer,
  customerId,
} from "../middleware/customerAuthentication.js";

const CAMPAIGN_KEY = "FOUNDING_1000";

const joinSchema = z.object({
  display_name: z.string().trim().min(2).max(120),
  mobile: z
    .string()
    .trim()
    .regex(/^9[6-9]\d{8}$/),
  ward: z.string().trim().min(1).max(80),
  source: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{1,64}$/)
    .default("direct"),
});

function dto(row: Record<string, unknown>) {
  return {
    founder_number: Number(row.founder_number),
    display_name: String(row.display_name),
    ward: String(row.ward),
    acquisition_source: String(row.acquisition_source),
    joined_at: row.joined_at,
    pass: founderPass(row),
  };
}

export async function publicFoundingRoutes(fastify: FastifyInstance) {
  fastify.get("/founders/status", async (_request, reply) => {
    reply.header(
      "cache-control",
      "public, max-age=15, stale-while-revalidate=30",
    );
    const result = await getPool().query(
      `SELECT capacity, allocated_count, active,
              (SELECT count(*) FROM founder_public_slots(campaign_key, capacity)) AS available
         FROM founding_campaign_state
        WHERE campaign_key = $1`,
      [CAMPAIGN_KEY],
    );
    if (!result.rowCount) {
      return reply.status(503).send({ error: "Founding campaign unavailable" });
    }
    const row = result.rows[0];
    return {
      capacity: Number(row.capacity),
      joined: Number(row.allocated_count),
      remaining: Number(row.available),
      active: Boolean(row.active),
    };
  });
}

export async function foundingRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/founders/me",
    { onRequest: authenticateCustomer },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const result = await getPool().query(
        `SELECT f.founder_number, f.display_name, f.ward, f.acquisition_source, f.joined_at, f.mobile_digest, f.referral_code, s.registration_key_marker
           FROM founding_members f JOIN founding_campaign_state s USING (campaign_key)
          WHERE f.campaign_key = $1 AND f.customer_id = $2`,
        [CAMPAIGN_KEY, customerId(request)],
      );
      if (!result.rowCount) {
        return reply.status(404).send({ error: "Not a Founding Customer" });
      }
      const row = result.rows[0];
      const key = process.env.FOUNDER_PASS_SECRET;
      if (row.mobile_digest && (!key || key.length < 32 || row.registration_key_marker !== keyMarker(key))) {
        return reply.status(503).send({ error: "Membership verification temporarily unavailable" });
      }
      return { member: dto(row) };
    },
  );

  fastify.post(
    "/founders/join",
    {
      onRequest: authenticateCustomer,
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const key = process.env.FOUNDER_PASS_SECRET;
      if (!key || key.length < 32)
        return reply
          .status(503)
          .send({ error: "Membership verification unavailable" });
      const parsed = joinSchema.safeParse(request.body);
      if (!parsed.success)
        return reply
          .status(400)
          .send({ error: "Check name, ward and Nepal mobile number" });
      const input = parsed.data;
      const digest = founderMobile(key, input.mobile);
      const authenticatedCustomerId = customerId(request);
      const client = await getPool().connect();

      try {
        await client.query("BEGIN");

        const state = await client.query(
          `SELECT capacity, allocated_count, active, registration_key_marker
             FROM founding_campaign_state
            WHERE campaign_key = $1
            FOR UPDATE`,
          [CAMPAIGN_KEY],
        );
        if (!state.rowCount) {
          await client.query("ROLLBACK");
          return reply
            .status(409)
            .send({ error: "Founding campaign is closed" });
        }

        const marker = keyMarker(key);
        if (state.rows[0].registration_key_marker !== marker) {
          const previous = await client.query(
            "SELECT 1 FROM founding_members WHERE campaign_key=$1 AND mobile_digest IS NOT NULL LIMIT 1",
            [CAMPAIGN_KEY],
          );
          if (state.rows[0].registration_key_marker || previous.rowCount) {
            await client.query("ROLLBACK");
            return reply.status(503).send({ error: "Membership verification temporarily unavailable" });
          }
        }
        // Under the campaign lock, repeat requests always retrieve the same slot.
        const retry = await client.query(
          `SELECT * FROM founding_members WHERE campaign_key=$1 AND customer_id=$2`,
          [CAMPAIGN_KEY, authenticatedCustomerId],
        );
        if (retry.rowCount) {
          await client.query("COMMIT");
          return { member: dto(retry.rows[0]), existing: true };
        }
        if (!state.rows[0].active) {
          await client.query("ROLLBACK");
          return reply.status(409).send({ error: "Founding campaign is closed" });
        }
        const identity = await client.query(
          `SELECT c.id, r.id AS creator, upper(r.creator_code) AS code,
                  right(regexp_replace(r.contact_phone,'[^0-9]','','g'),10) AS creator_phone,
                  lower(r.contact_email)=lower(c.email) AS same_email
             FROM customers c
             LEFT JOIN creator_customer_attributions a ON a.customer_id=c.id AND a.attribution_method='LINK'
             LEFT JOIN creator_referral_visits v ON v.id=a.referral_visit_id AND v.creator_id=a.creator_id
                   AND v.converted_customer_id=c.id AND a.attributed_at <= v.expires_at
             LEFT JOIN creators r ON r.id=v.creator_id AND r.status='ACTIVE'
            WHERE c.id=$1 AND c.status='ACTIVE' AND c.verification_status='VERIFIED' AND c.deleted_at IS NULL`,
          [authenticatedCustomerId],
        );
        const linked = identity.rows[0];
        if (
          !linked ||
          linked.same_email ||
          linked.creator_phone === input.mobile ||
          (linked.creator && !/^[A-Z0-9_-]{3,30}$/.test(linked.code))
        ) {
          await client.query("ROLLBACK");
          return reply
            .status(403)
            .send({ error: "Check verified account and referral eligibility" });
        }
        const capacity = Number(state.rows[0].capacity);
        // The campaign row is locked. Skip holds and previously issued numbers.
        const slots = await client.query(
          "SELECT min(slot) AS next_slot FROM founder_public_slots($1, $2)",
          [CAMPAIGN_KEY, capacity],
        );
        if (slots.rows[0].next_slot == null) {
          await client.query("ROLLBACK");
          return reply
            .status(409)
            .send({ error: "No public founding numbers remain" });
        }

        const founderNumber = Number(slots.rows[0].next_slot);
        const created = await client.query(
          `INSERT INTO founding_members (
             campaign_key, customer_id, founder_number, display_name, ward, acquisition_source, mobile_digest, referral_creator, referral_code, joined_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, date_trunc('milliseconds', clock_timestamp()))
           ON CONFLICT (mobile_digest) DO NOTHING
           RETURNING founder_number, display_name, ward, acquisition_source, joined_at, mobile_digest, referral_code`,
          [
            CAMPAIGN_KEY,
            authenticatedCustomerId,
            founderNumber,
            input.display_name,
            input.ward,
            linked.creator ? "creator" : "direct",
            digest,
            linked.creator,
            linked.code,
          ],
        );

        if (!created.rowCount) {
          await client.query("ROLLBACK");
          return reply
            .status(409)
            .send({ error: "This mobile is already registered" });
        }
        await client.query(
          `UPDATE founding_campaign_state
              SET allocated_count = allocated_count + 1, registration_key_marker = $2, updated_at = NOW()
            WHERE campaign_key = $1`,
          [CAMPAIGN_KEY, marker],
        );
        await client.query("COMMIT");
        return reply.status(201).send({
          member: dto(created.rows[0]),
          existing: false,
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  );
}
