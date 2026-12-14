-- Review-only evidence model, not a migration or an approved invoice format.
-- Run in a fresh disposable session after bill-series.sql.
CREATE TEMP TABLE lite_review_invoice (
  sale_id text PRIMARY KEY REFERENCES pg_temp.lite_review_bills(sale_id),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  gross_minor bigint NOT NULL CHECK (gross_minor > 0),
  issued_by text NOT NULL CHECK (btrim(issued_by) <> ''),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TEMP TABLE lite_review_print (
  request_id text PRIMARY KEY CHECK (btrim(request_id) <> ''),
  sale_id text NOT NULL REFERENCES pg_temp.lite_review_invoice(sale_id),
  print_number integer NOT NULL CHECK (print_number > 0),
  printed_by text NOT NULL CHECK (btrim(printed_by) <> ''),
  printed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (sale_id, print_number)
);
CREATE TEMP TABLE lite_review_credit (
  adjustment_id text PRIMARY KEY CHECK (btrim(adjustment_id) <> ''),
  sale_id text NOT NULL REFERENCES pg_temp.lite_review_invoice(sale_id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  recorded_by text NOT NULL CHECK (btrim(recorded_by) <> ''),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION pg_temp.lite_review_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Review fiscal records are append-only';
END;
$$;
CREATE TRIGGER immutable_bill BEFORE UPDATE OR DELETE OR TRUNCATE ON pg_temp.lite_review_bills
FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.lite_review_immutable();
CREATE TRIGGER immutable_invoice BEFORE UPDATE OR DELETE OR TRUNCATE ON pg_temp.lite_review_invoice
FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.lite_review_immutable();
CREATE TRIGGER immutable_print BEFORE UPDATE OR DELETE OR TRUNCATE ON pg_temp.lite_review_print
FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.lite_review_immutable();
CREATE TRIGGER immutable_credit BEFORE UPDATE OR DELETE OR TRUNCATE ON pg_temp.lite_review_credit
FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.lite_review_immutable();

CREATE FUNCTION pg_temp.lite_review_issue(
  p_series text, p_sale text, p_snapshot jsonb, p_gross bigint, p_actor text
) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  serial integer;
  old pg_temp.lite_review_invoice%ROWTYPE;
BEGIN
  serial := pg_temp.lite_review_allocate_bill(p_series, p_sale);
  SELECT * INTO old FROM pg_temp.lite_review_invoice WHERE sale_id = p_sale;
  IF FOUND THEN
    IF (old.snapshot, old.gross_minor, old.issued_by)
      IS DISTINCT FROM (p_snapshot, p_gross, p_actor) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Sale replay differs from original';
    END IF;
  ELSE
    INSERT INTO pg_temp.lite_review_invoice(sale_id,snapshot,gross_minor,issued_by)
    VALUES (p_sale,p_snapshot,p_gross,p_actor);
  END IF;
  RETURN serial;
END;
$$;

CREATE FUNCTION pg_temp.lite_review_record_print(p_sale text, p_request text, p_actor text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  old pg_temp.lite_review_print%ROWTYPE;
  n integer;
BEGIN
  -- Lock the retained invoice to serialize print and credit events for this sale.
  PERFORM 1 FROM pg_temp.lite_review_invoice WHERE sale_id = p_sale FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Original invoice not found';
  END IF;
  SELECT * INTO old FROM pg_temp.lite_review_print WHERE request_id = p_request;
  IF FOUND THEN
    IF (old.sale_id,old.printed_by) IS DISTINCT FROM (p_sale,p_actor) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Print request already used';
    END IF;
    n := old.print_number;
  ELSE
    SELECT coalesce(max(print_number),0) + 1 INTO n FROM pg_temp.lite_review_print WHERE sale_id = p_sale;
    INSERT INTO pg_temp.lite_review_print(request_id,sale_id,print_number,printed_by)
    VALUES (p_request,p_sale,n,p_actor);
  END IF;
  RETURN CASE WHEN n = 1 THEN 'Original' ELSE format('Copy of Original (%s)',n - 1) END;
END;
$$;

-- This records an adjustment reference, not an official credit-note number or tax computation.
CREATE FUNCTION pg_temp.lite_review_record_credit(
  p_sale text, p_adjustment text, p_amount bigint, p_reason text, p_actor text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  gross bigint;
  already_credited numeric;
  old pg_temp.lite_review_credit%ROWTYPE;
BEGIN
  SELECT gross_minor INTO gross FROM pg_temp.lite_review_invoice WHERE sale_id = p_sale FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Original invoice not found';
  END IF;
  SELECT * INTO old FROM pg_temp.lite_review_credit WHERE adjustment_id = p_adjustment;
  IF FOUND THEN
    IF (old.sale_id,old.amount_minor,old.reason,old.recorded_by)
      IS DISTINCT FROM (p_sale,p_amount,p_reason,p_actor) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credit replay differs from original';
    END IF;
    RETURN;
  END IF;
  SELECT coalesce(sum(amount_minor),0) INTO already_credited FROM pg_temp.lite_review_credit WHERE sale_id = p_sale;
  IF p_amount IS NULL OR p_amount <= 0 OR already_credited + p_amount > gross THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credit exceeds remaining amount or is invalid';
  END IF;
  INSERT INTO pg_temp.lite_review_credit(adjustment_id,sale_id,amount_minor,reason,recorded_by)
  VALUES (p_adjustment,p_sale,p_amount,p_reason,p_actor);
END;
$$;

-- Evidence view only, NOT the regulator's Annex 5 standard export.
CREATE TEMP VIEW lite_review_invoice_evidence AS
SELECT i.*, b.series_key, b.bill_number,
  (SELECT count(*) FROM pg_temp.lite_review_print p WHERE p.sale_id = i.sale_id) AS print_count,
  (SELECT coalesce(sum(amount_minor),0) FROM pg_temp.lite_review_credit c WHERE c.sale_id = i.sale_id) AS credit_minor
FROM pg_temp.lite_review_invoice i JOIN pg_temp.lite_review_bills b USING (sale_id);
