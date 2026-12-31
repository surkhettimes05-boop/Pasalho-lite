import { query } from "../database/connection.js";

async function storeStatement(code: string, contact: string) {
  const token = process.env.CREATOR_STATEMENT_TOKEN;
  if (
    !token ||
    token.length < 32 ||
    token === process.env.LITE_CREATOR_TOKEN ||
    !contact
  )
    return null;
  try {
    const site = new URL(process.env.CREATOR_LITE_ORIGIN || "");
    if (
      site.protocol !== "https:" &&
      !(
        process.env.APP_ENV === "staging" &&
        process.env.PASALHO_DEMO === "sandbox-only" &&
        site.hostname === "127.0.0.1"
      )
    )
      return null;
    const res = await fetch(site.origin + "/api/internal/creator-statement", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({
        code,
        phone: contact.replace(/\D/g, "").slice(-10),
      }),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
export async function creatorStatement(
  id: string,
  code: string,
  contact: string,
) {
  const [web, store] = await Promise.all([
    query(
      `SELECT
 (SELECT count(*)::int FROM creator_referral_visits WHERE creator_id=$1) visits,
 (SELECT count(*)::int FROM founding_members WHERE referral_creator=$1) founders,
 count(*) FILTER(WHERE source_system='COMMERCE' AND event_status<>'REVERSED')::int purchases,
 coalesce(sum(eligible_spend_npr) FILTER(WHERE source_system='COMMERCE' AND event_status<>'REVERSED'),0)::text sales,
 count(*) FILTER(WHERE source_system='POS')::int legacy,
 coalesce(sum(reward_amount_npr) FILTER(WHERE event_status='PENDING'),0)::text pending,
 founder_payable($1)::text due,
 (SELECT coalesce(sum(amount_npr),0)::text FROM creator_payouts WHERE creator_id=$1) paid,
 (SELECT coalesce(sum(CASE WHEN entry_type='REVERSAL' THEN -abs(amount_npr) ELSE amount_npr END),0)::text FROM creator_reward_ledger WHERE creator_id=$1 AND entry_type<>'PAYOUT') earned,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT to_char(created_at AT TIME ZONE 'Asia/Kathmandu','YYYY-MM') AS month,sum(CASE WHEN entry_type='REVERSAL' THEN -abs(amount_npr) ELSE amount_npr END)::text earned FROM creator_reward_ledger WHERE creator_id=$1 AND entry_type<>'PAYOUT' GROUP BY 1 ORDER BY 1 DESC LIMIT 6)t) months,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT settled_at AS at, amount_npr::text amount FROM creator_payouts WHERE creator_id=$1 ORDER BY settled_at DESC LIMIT 10)t) transfers,
 (SELECT coalesce(json_agg(t),'[]') FROM (SELECT eligible_at AS at,eligible_spend_npr::text sales,CASE WHEN event_status='REVERSED' THEN '0' ELSE reward_amount_npr::text END earned,CASE WHEN event_status='REVERSED' THEN 'Reversed' ELSE 'Website' END label FROM creator_purchase_events WHERE creator_id=$1 AND source_system='COMMERCE' ORDER BY eligible_at DESC LIMIT 15)t) recent
 FROM creator_purchase_events WHERE creator_id=$1`,
      [id],
    ),
    storeStatement(code, contact),
  ]);
  return { web: web.rows[0], store };
}
