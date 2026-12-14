-- REVIEW ONLY. Never load this prototype into a live database.
-- Temporary tables and function are confined to the session.
CREATE TEMP TABLE lite_review_bill_series (
  series_key text PRIMARY KEY CHECK (btrim(series_key) <> ''),
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
CREATE TEMP TABLE lite_review_bills (
  sale_id text PRIMARY KEY CHECK (btrim(sale_id) <> ''),
  series_key text NOT NULL REFERENCES lite_review_bill_series(series_key),
  bill_number integer NOT NULL CHECK (bill_number > 0),
  UNIQUE (series_key, bill_number)
);

-- Caller selects a preconfigured series. No implicit creation or calendar rules.
-- Call in the same transaction as the sale when eventually integrated.
CREATE FUNCTION pg_temp.lite_review_allocate_bill(p_series text, p_sale text)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  previous_bill pg_temp.lite_review_bills%ROWTYPE;
  next_number integer;
BEGIN
  IF p_series IS NULL OR btrim(p_series) = '' OR p_sale IS NULL OR btrim(p_sale) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A series and sale are required';
  END IF;

  -- Serialize allocation within a series; a rolled-back sale consumes no number.
  PERFORM 1 FROM pg_temp.lite_review_bill_series
  WHERE series_key = p_series FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bill series is not configured';
  END IF;

  SELECT * INTO previous_bill FROM pg_temp.lite_review_bills WHERE sale_id = p_sale;
  IF FOUND THEN
    IF previous_bill.series_key <> p_series THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Sale already belongs to a different series';
    END IF;
    RETURN previous_bill.bill_number;
  END IF;

  UPDATE pg_temp.lite_review_bill_series SET last_number = last_number + 1
  WHERE series_key = p_series RETURNING last_number INTO next_number;
  INSERT INTO pg_temp.lite_review_bills (sale_id, series_key, bill_number)
  VALUES (p_sale, p_series, next_number);
  RETURN next_number;
END;
$$;
