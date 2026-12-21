-- Add review signals without changing historical audit, transaction or fiscal rows.
ALTER TABLE "AuditLog" ADD COLUMN "reviewSignalCode" TEXT;
CREATE INDEX "AuditLog_reviewSignalCode_createdAt_idx" ON "AuditLog"("reviewSignalCode", "createdAt");
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_review_signal_valid" CHECK (
  "reviewSignalCode" IS NULL OR "reviewSignalCode" IN
  ('CASH_VARIANCE', 'CASH_MANUAL_OUTFLOW', 'DAILY_CLOSE_REOPENED', 'REFUND_WITHOUT_GOODS', 'MANUAL_STOCK_ADJUSTMENT')
);

-- Existing row triggers guard UPDATE/DELETE; these close the TRUNCATE bypass.
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_append_only_mutation"();
CREATE TRIGGER "CashMovement_no_truncate" BEFORE TRUNCATE ON "CashMovement"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_append_only_mutation"();
CREATE TRIGGER "InventoryMovement_no_truncate" BEFORE TRUNCATE ON "InventoryMovement"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_append_only_mutation"();

REVOKE ALL ON "AuditLog", "CashMovement", "InventoryMovement" FROM PUBLIC;
