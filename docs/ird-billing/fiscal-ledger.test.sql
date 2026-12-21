BEGIN;
INSERT INTO lite_review_bill_series(series_key) VALUES ('dummy-branch/fiscal-year');
DO $$
DECLARE doc jsonb := '{"testOnly":true,"items":[{"sku":"SAMPLE","qty":1}]}';
BEGIN
  ASSERT pg_temp.lite_review_issue('dummy-branch/fiscal-year','sample-sale',doc,50000,'test-cashier') = 1;
  ASSERT pg_temp.lite_review_issue('dummy-branch/fiscal-year','sample-sale',doc,50000,'test-cashier') = 1;

  BEGIN
    PERFORM pg_temp.lite_review_issue('dummy-branch/fiscal-year','sample-sale',doc,51000,'test-cashier');
    RAISE EXCEPTION 'Changed sale replay was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM pg_temp.lite_review_issue('dummy-branch/fiscal-year','invalid-sale',doc,0,'test-cashier');
    RAISE EXCEPTION 'Invalid snapshot was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  ASSERT pg_temp.lite_review_issue('dummy-branch/fiscal-year','next-sale',doc,50000,'test-cashier') = 2;

  ASSERT pg_temp.lite_review_record_print('sample-sale','print-one','test-cashier') = 'Original';
  ASSERT pg_temp.lite_review_record_print('sample-sale','print-one','test-cashier') = 'Original';
  ASSERT pg_temp.lite_review_record_print('sample-sale','print-two','test-cashier') = 'Copy of Original (1)';
  ASSERT pg_temp.lite_review_record_print('sample-sale','print-three','test-owner') = 'Copy of Original (2)';
  BEGIN
    PERFORM pg_temp.lite_review_record_print('next-sale','print-two','test-cashier');
    RAISE EXCEPTION 'Print request was reused for a different sale';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  PERFORM pg_temp.lite_review_record_credit('sample-sale','return-one',12000,'test partial return','test-owner');
  PERFORM pg_temp.lite_review_record_credit('sample-sale','return-one',12000,'test partial return','test-owner');
  BEGIN
    PERFORM pg_temp.lite_review_record_credit('sample-sale','return-one',11000,'test partial return','test-owner');
    RAISE EXCEPTION 'Changed credit replay was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM pg_temp.lite_review_record_credit('sample-sale','invalid-return',38001,'test over-credit','test-owner');
    RAISE EXCEPTION 'Over-credit was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM pg_temp.lite_review_record_credit('sample-sale','return-two',38000,'test remaining return','test-owner');

  BEGIN
    UPDATE lite_review_invoice SET gross_minor = 1 WHERE sale_id = 'sample-sale';
    RAISE EXCEPTION 'An original invoice was rewritten';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    DELETE FROM lite_review_credit WHERE adjustment_id = 'return-one';
    RAISE EXCEPTION 'An adjustment was deleted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    TRUNCATE lite_review_print;
    RAISE EXCEPTION 'The print log was removed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM lite_review_print) = 3;
  ASSERT (SELECT count(*) FROM lite_review_credit) = 2;
  ASSERT EXISTS(SELECT 1 FROM lite_review_invoice_evidence WHERE sale_id='sample-sale'
    AND bill_number=1 AND gross_minor=50000 AND credit_minor=50000 AND print_count=3 AND snapshot=doc);
END;
$$;
ROLLBACK;
