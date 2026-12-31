import { createHash } from "node:crypto";
import { getPool, query } from "../database/connection.js";
import type { VerifiedFirebaseGoogleIdentity } from "./firebaseIdentityService.js";

const PROVIDER = "FIREBASE_GOOGLE";

export interface LinkedFirebaseGoogleCustomer {
  customer_id: string;
}

export async function findOrCreateFirebaseGoogleCustomer(
  identity: VerifiedFirebaseGoogleIdentity,
  referralToken?: string,
): Promise<{ customerId: string; created: boolean }> {
  if (!identity.emailVerified || !identity.email) {
    throw new Error("A verified Google email is required");
  }
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `firebase-google-customer:${identity.subject}`,
    ]);
    const existing = await client.query(
      `SELECT customer_id FROM customer_external_identities
        WHERE provider = $1 AND provider_subject = $2`,
      [PROVIDER, identity.subject],
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      return { customerId: String(existing.rows[0].customer_id), created: false };
    }
    const created = await client.query(
      `INSERT INTO customers (
         preferred_name, email, verification_status, enrollment_source,
         enrollment_channel, enrolled_by
       ) VALUES ($1, $2, 'VERIFIED', 'WEB_GOOGLE_REGISTRATION', 'WEB', 'GOOGLE_ID_TOKEN')
       RETURNING id`,
      [identity.displayName ?? null, identity.email],
    );
    const customerId = String(created.rows[0].id);
    await client.query(
      `INSERT INTO customer_external_identities (
         customer_id, provider, provider_subject, email, email_verified,
         display_name, avatar_url, last_login_at
       ) VALUES ($1, $2, $3, $4, TRUE, $5, $6, CURRENT_TIMESTAMP)`,
      [customerId, PROVIDER, identity.subject, identity.email,
       identity.displayName ?? null, identity.avatarUrl ?? null],
    );
    await client.query(
      `INSERT INTO customer_audit_log
         (customer_id, entity_type, entity_id, action, new_values, performed_by)
       VALUES ($1, 'CUSTOMER', $1, 'CREATE', $2::jsonb, 'GOOGLE_ID_TOKEN')`,
      [customerId, JSON.stringify({ email: identity.email, provider: PROVIDER })],
    );
    if (referralToken && /^[a-f0-9]{64}$/i.test(referralToken)) {
      const visitHash = createHash("sha256").update(referralToken).digest("hex");
      const visit = await client.query(
        `SELECT v.id, v.creator_id FROM creator_referral_visits v
           JOIN creators c ON c.id = v.creator_id AND c.status = 'ACTIVE'
          WHERE v.visit_token_hash = $1 AND v.expires_at > NOW()
            AND v.converted_customer_id IS NULL
          FOR UPDATE OF v`,
        [visitHash],
      );
      if (visit.rowCount) {
        await client.query(
          `INSERT INTO creator_customer_attributions
             (customer_id, creator_id, referral_visit_id, attribution_method, created_by)
           VALUES ($1, $2, $3, 'LINK', 'GOOGLE_CUSTOMER_REGISTRATION')`,
          [customerId, visit.rows[0].creator_id, visit.rows[0].id],
        );
        await client.query(
          "UPDATE creator_referral_visits SET converted_customer_id = $2 WHERE id = $1",
          [visit.rows[0].id, customerId],
        );
      }
    }
    await client.query("COMMIT");
    return { customerId, created: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function findCustomerByFirebaseGoogleSubject(
  subject: string,
): Promise<LinkedFirebaseGoogleCustomer | null> {
  const result = await query(
    `SELECT customer_id
       FROM customer_external_identities
      WHERE provider = $1 AND provider_subject = $2
      LIMIT 1`,
    [PROVIDER, subject],
  );
  return result.rows[0] ?? null;
}

export async function linkFirebaseGoogleIdentityToCustomer(
  customerId: string,
  identity: VerifiedFirebaseGoogleIdentity,
): Promise<void> {
  const inserted = await query(
    `INSERT INTO customer_external_identities (
       customer_id, provider, provider_subject, email, email_verified,
       display_name, avatar_url, last_login_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
     ON CONFLICT (provider, provider_subject) DO NOTHING
     RETURNING customer_id`,
    [
      customerId,
      PROVIDER,
      identity.subject,
      identity.email ?? null,
      identity.emailVerified,
      identity.displayName ?? null,
      identity.avatarUrl ?? null,
    ],
  );

  if (inserted.rowCount === 0) {
    const existing = await findCustomerByFirebaseGoogleSubject(identity.subject);
    if (!existing || existing.customer_id !== customerId) {
      throw new Error(
        "Firebase Google identity is already linked to another customer",
      );
    }
    await touchFirebaseGoogleIdentity(identity.subject, identity);
  }
}

export async function touchFirebaseGoogleIdentity(
  subject: string,
  identity: VerifiedFirebaseGoogleIdentity,
): Promise<void> {
  await query(
    `UPDATE customer_external_identities
        SET email = COALESCE($3, email),
            email_verified = $4,
            display_name = COALESCE($5, display_name),
            avatar_url = COALESCE($6, avatar_url),
            updated_at = CURRENT_TIMESTAMP,
            last_login_at = CURRENT_TIMESTAMP
      WHERE provider = $1 AND provider_subject = $2`,
    [
      PROVIDER,
      subject,
      identity.email ?? null,
      identity.emailVerified,
      identity.displayName ?? null,
      identity.avatarUrl ?? null,
    ],
  );
}
