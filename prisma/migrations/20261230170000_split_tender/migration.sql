ALTER TYPE "PaymentMethod" ADD VALUE 'SPLIT';
ALTER TABLE "Payment" ADD COLUMN "cashPortion" DECIMAL(14,2),
 ADD CONSTRAINT "split_payment_bounds" CHECK (
   ("method"::text='SPLIT' AND "sourceType"='SALE' AND "cashPortion" IS NOT NULL AND "cashPortion">0 AND "cashPortion"<amount)
   OR ("method"::text<>'SPLIT' AND "cashPortion" IS NULL));
ALTER TABLE "Return" ADD COLUMN "cashPortion" DECIMAL(14,2),
 ADD CONSTRAINT "split_refund_bounds" CHECK (
  ("refundMethod"::text='SPLIT' AND "cashPortion" IS NOT NULL AND "cashPortion" BETWEEN 0 AND "refundAmount")
  OR ("refundMethod"::text IS DISTINCT FROM 'SPLIT' AND "cashPortion" IS NULL));
CREATE FUNCTION protect_split_amount() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Original split tender cannot change'; END $$;
CREATE TRIGGER payment_split_immutable BEFORE UPDATE OF "cashPortion" ON "Payment"
 FOR EACH ROW WHEN (OLD."cashPortion" IS DISTINCT FROM NEW."cashPortion") EXECUTE FUNCTION protect_split_amount();
