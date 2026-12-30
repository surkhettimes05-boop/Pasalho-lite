ALTER TABLE "PurchaseReceipt" ADD COLUMN "dueOn" DATE;
CREATE UNIQUE INDEX "supplier_credit_invoice" ON "PurchaseReceipt" ("supplierId",lower(trim("supplierReference")))
WHERE "dueOn" IS NOT NULL AND "status"='POSTED';
CREATE TABLE "SupplierSettlement" (
 "id" TEXT PRIMARY KEY, "receiptId" TEXT NOT NULL REFERENCES "PurchaseReceipt"("id"),
 "amount" DECIMAL(14,2) NOT NULL CHECK ("amount">0),
 "method" TEXT NOT NULL CHECK ("method" IN ('CASH','BANK')),
 "reference" TEXT NOT NULL, "actorId" TEXT NOT NULL REFERENCES "User"("id"),
 "idempotencyKey" TEXT NOT NULL UNIQUE, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE ("receiptId","reference")
);
CREATE FUNCTION protect_supplier_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Posted supplier settlement facts are immutable'; END $$;
CREATE TRIGGER supplier_payment_immutable BEFORE UPDATE OR DELETE ON "SupplierSettlement"
 FOR EACH ROW EXECUTE FUNCTION protect_supplier_settlement();
CREATE TRIGGER supplier_due_immutable BEFORE UPDATE OF "dueOn" ON "PurchaseReceipt"
 FOR EACH ROW WHEN (OLD."dueOn" IS DISTINCT FROM NEW."dueOn") EXECUTE FUNCTION protect_supplier_settlement();
