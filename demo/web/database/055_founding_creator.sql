-- Only verified new registrations with an actual referral visit can earn.
ALTER TABLE founding_members
  ADD COLUMN mobile_digest text,
  ADD COLUMN referral_creator uuid REFERENCES creators(id),
  ADD COLUMN referral_code varchar(30);
CREATE UNIQUE INDEX founder_mobile_once ON founding_members(mobile_digest);
ALTER TABLE founding_members ADD CONSTRAINT valid_founder_creator CHECK (
 (referral_creator IS NULL AND referral_code IS NULL) OR
 (referral_creator IS NOT NULL AND referral_code IS NOT NULL AND mobile_digest IS NOT NULL)
);
CREATE FUNCTION protect_founder_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Founding registration is permanent';
END $$;
CREATE TRIGGER founder_registration_fixed BEFORE UPDATE OF
  campaign_key, customer_id, founder_number, joined_at, mobile_digest, referral_creator, referral_code
  OR DELETE ON founding_members FOR EACH ROW EXECUTE FUNCTION protect_founder_registration();

CREATE FUNCTION founder_eligible(joined timestamptz, sale_time timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT sale_time >= joined AND sale_time <
  (((joined AT TIME ZONE 'Asia/Kathmandu') + interval '12 months') AT TIME ZONE 'Asia/Kathmandu')
$$;
CREATE FUNCTION creator_settlement(sale_time timestamptz, hold integer)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
 SELECT (date_trunc('month', (sale_time AT TIME ZONE 'Asia/Kathmandu') + make_interval(days => hold))
    + interval '1 month') AT TIME ZONE 'Asia/Kathmandu'
$$;

-- Refunds can arrive after settlement or expiry. Preserve the original ledger.
CREATE FUNCTION reverse_founder_web_reward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status::text IN ('CANCELLED','REFUNDED') OR NEW.payment_status::text='REFUNDED' THEN
  WITH reversed AS (
    UPDATE creator_purchase_events SET event_status='REVERSED', updated_at=now()
     WHERE source_system='COMMERCE' AND source_transaction_id=NEW.id::text
       AND event_status <> 'REVERSED'
     RETURNING id,creator_id,reward_amount_npr
  )
  INSERT INTO creator_reward_ledger(creator_id,purchase_event_id,entry_type,amount_npr,idempotency_key,note)
   SELECT creator_id,id,'REVERSAL',-reward_amount_npr,'creator-reversal:COMMERCE:'||NEW.id::text,
          'Online cancellation or refund' FROM reversed WHERE reward_amount_npr>0;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reverse_web_creator AFTER UPDATE OF status,payment_status ON web_orders
 FOR EACH ROW EXECUTE FUNCTION reverse_founder_web_reward();

UPDATE creator_reward_settings SET default_rate_percent=1.00 WHERE id=1;
-- Net out paid rewards subsequently refunded. Pending sales cannot fund a payout.
CREATE FUNCTION founder_payable(who uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
 SELECT greatest(0,least(
   coalesce(sum(reward_amount_npr) FILTER (WHERE event_status='APPROVED'),0),
   coalesce((SELECT sum(CASE WHEN entry_type IN ('REVERSAL','PAYOUT')
        THEN -abs(amount_npr) ELSE amount_npr END) FROM creator_reward_ledger WHERE creator_id=who),0)
     -coalesce(sum(reward_amount_npr) FILTER (WHERE event_status='PENDING'),0)
 )) FROM creator_purchase_events WHERE creator_id=who
$$;
