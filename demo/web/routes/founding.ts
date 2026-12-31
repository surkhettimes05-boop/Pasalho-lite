import { founderMobile, founderPass } from "../services/founderPass.js";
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
      `SELECT capacity, allocated_count, active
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
      remaining: Math.max(
        0,
        Number(row.capacity) - Number(row.allocated_count),
      ),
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
        `SELECT founder_number, display_name, ward, acquisition_source, joined_at, mobile_digest, referral_code
           FROM founding_members
          WHERE campaign_key = $1 AND customer_id = $2`,
        [CAMPAIGN_KEY, customerId(request)],
      );
      if (!result.rowCount) {
        return reply.status(404).send({ error: "Not a Founding Customer" });
      }
      return { member: dto(result.rows[0]) };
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

        const existing = await client.query(
          `SELECT founder_number, display_name, ward, acquisition_source, joined_at, mobile_digest, referral_code
             FROM founding_members
            WHERE campaign_key = $1 AND customer_id = $2`,
          [CAMPAIGN_KEY, authenticatedCustomerId],
        );
        if (existing.rowCount) {
          await client.query("COMMIT");
          return { member: dto(existing.rows[0]), existing: true };
        }

        const state = await client.query(
          `SELECT capacity, allocated_count, active
             FROM founding_campaign_state
            WHERE campaign_key = $1
            FOR UPDATE`,
          [CAMPAIGN_KEY],
        );
        if (!state.rowCount || !state.rows[0].active) {
          await client.query("ROLLBACK");
          return reply
            .status(409)
            .send({ error: "Founding campaign is closed" });
        }

        // Recheck after acquiring the campaign lock, including concurrent retries.
        const retry = await client.query(
          `SELECT * FROM founding_members WHERE campaign_key=$1 AND customer_id=$2`,
          [CAMPAIGN_KEY, authenticatedCustomerId],
        );
        if (retry.rowCount) {
          await client.query("COMMIT");
          return { member: dto(retry.rows[0]), existing: true };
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
        const allocated = Number(state.rows[0].allocated_count);
        if (allocated >= Math.min(capacity, 1000)) {
          await client.query("ROLLBACK");
          return reply
            .status(409)
            .send({ error: "All Founding Customer spots are filled" });
        }

        const founderNumber = allocated + 1;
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
              SET allocated_count = $2, updated_at = NOW()
            WHERE campaign_key = $1`,
          [CAMPAIGN_KEY, founderNumber],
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
