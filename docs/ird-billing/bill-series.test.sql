-- Run in a fresh, disposable session after bill-series.sql. No persistent objects.
BEGIN;
INSERT INTO lite_review_bill_series(series_key) VALUES ('sample-a'), ('sample-b');
DO $$
BEGIN
  ASSERT pg_temp.lite_review_allocate_bill('sample-a', 'sale-one') = 1;
  ASSERT pg_temp.lite_review_allocate_bill('sample-a', 'sale-one') = 1;
  ASSERT pg_temp.lite_review_allocate_bill('sample-a', 'sale-two') = 2;
  ASSERT pg_temp.lite_review_allocate_bill('sample-b', 'sale-three') = 1;
  BEGIN
    PERFORM pg_temp.lite_review_allocate_bill('sample-b', 'sale-one');
    RAISE EXCEPTION 'Expected wrong-series rejection';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM pg_temp.lite_review_allocate_bill('missing', 'sale-four');
    RAISE EXCEPTION 'Expected missing-series rejection';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM pg_temp.lite_review_allocate_bill('sample-a', 'rollback-sale');
    RAISE EXCEPTION USING ERRCODE = 'P4321', MESSAGE = 'simulate checkout rollback';
  EXCEPTION WHEN SQLSTATE 'P4321' THEN NULL;
  END;
  ASSERT NOT EXISTS(SELECT 1 FROM lite_review_bills WHERE sale_id = 'rollback-sale');
  ASSERT pg_temp.lite_review_allocate_bill('sample-a', 'sale-four') = 3;
  ASSERT pg_temp.lite_review_allocate_bill('sample-b', 'sale-five') = 2;
  ASSERT (SELECT count(*) FROM lite_review_bills) = 5;
END;
$$;
ROLLBACK;
