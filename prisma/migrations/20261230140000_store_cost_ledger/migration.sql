-- No inferred historical costs or eligibility for legacy receipts.
ALTER TABLE "Sale" ADD COLUMN "loyaltyExpected" BOOLEAN;
ALTER TABLE "InventoryMovement" ADD COLUMN "unitCostSnapshot" DECIMAL(12,2)
  CHECK ("unitCostSnapshot" >= 0);
CREATE FUNCTION protect_loyalty_expectation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."loyaltyExpected" IS DISTINCT FROM OLD."loyaltyExpected" THEN
    RAISE EXCEPTION 'The original earning decision cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Sale_earning_decision" BEFORE UPDATE OF "loyaltyExpected" ON "Sale"
FOR EACH ROW EXECUTE FUNCTION protect_loyalty_expectation();
