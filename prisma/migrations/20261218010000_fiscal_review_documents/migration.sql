-- Stage 3C adds review evidence only; historical sales, payments and invoices are untouched.
ALTER TABLE "Customer" ADD COLUMN "reviewPan" TEXT, ADD COLUMN "reviewVat" TEXT;

CREATE TABLE "FiscalReviewProfile" (
  "id" TEXT PRIMARY KEY, "storeLocationId" TEXT NOT NULL, "version" INTEGER NOT NULL,
  "sellerName" TEXT NOT NULL, "sellerPan" TEXT, "sellerVat" TEXT,
  "branchLabel" TEXT, "fiscalYearLabel" TEXT, "address" TEXT, "phone" TEXT,
  "configuredByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FiscalReviewProfile_storeLocationId_version_key" UNIQUE ("storeLocationId", "version"),
  CONSTRAINT "FiscalReviewProfile_store_fkey" FOREIGN KEY ("storeLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewProfile_user_fkey" FOREIGN KEY ("configuredByUserId") REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewProfile_valid" CHECK ("version" > 0 AND btrim("sellerName") <> '')
);
CREATE TABLE "FiscalReviewDocument" (
  "id" TEXT PRIMARY KEY, "invoiceId" TEXT NOT NULL UNIQUE,
  "snapshot" JSONB NOT NULL, "sha256" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FiscalReviewDocument_invoice_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FiscalInvoice"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewDocument_hash_valid" CHECK ("sha256" ~ '^[a-f0-9]{64}$')
);
CREATE TABLE "FiscalReviewPrintEvent" (
  "id" TEXT PRIMARY KEY, "invoiceId" TEXT NOT NULL, "requestKey" TEXT NOT NULL,
  "event" TEXT NOT NULL, "template" TEXT NOT NULL, "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FiscalReviewPrintEvent_invoice_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FiscalInvoice"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewPrintEvent_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewPrintEvent_valid" CHECK ("event" IN ('REPRINT_REQUESTED', 'REQUESTED', 'SUCCEEDED', 'FAILED') AND "template" IN ('58mm', '80mm', 'a4')),
  CONSTRAINT "FiscalReviewPrintEvent_requestKey_event_key" UNIQUE ("requestKey", "event")
);
CREATE INDEX "FiscalReviewPrintEvent_invoiceId_createdAt_idx" ON "FiscalReviewPrintEvent"("invoiceId", "createdAt");
CREATE TABLE "FiscalReviewNote" (
  "id" TEXT PRIMARY KEY, "invoiceId" TEXT NOT NULL, "returnId" TEXT UNIQUE,
  "requestKey" TEXT NOT NULL UNIQUE, "kind" TEXT NOT NULL,
  "grossAmount" DECIMAL(14,2) NOT NULL, "taxBase" DECIMAL(14,2) NOT NULL,
  "taxAmount" DECIMAL(14,2) NOT NULL, "reason" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL, "sha256" TEXT NOT NULL, "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FiscalReviewNote_invoice_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FiscalInvoice"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewNote_return_fkey" FOREIGN KEY ("returnId") REFERENCES "Return"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewNote_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "FiscalReviewNote_valid" CHECK (
    "kind" IN ('CREDIT', 'DEBIT') AND "grossAmount" > 0 AND "taxBase" >= 0 AND "taxAmount" >= 0
    AND "taxBase" + "taxAmount" = "grossAmount" AND btrim("reason") <> ''
    AND "sha256" ~ '^[a-f0-9]{64}$' AND ("returnId" IS NULL OR "kind" = 'CREDIT')
  )
);
CREATE INDEX "FiscalReviewNote_invoiceId_createdAt_idx" ON "FiscalReviewNote"("invoiceId", "createdAt");

CREATE TRIGGER "FiscalReviewProfile_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalReviewProfile"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "FiscalReviewDocument_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalReviewDocument"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "FiscalReviewPrintEvent_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalReviewPrintEvent"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "FiscalReviewNote_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalReviewNote"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();

CREATE FUNCTION "fiscal_review_validate_profile"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('fiscal-review-profile'), hashtext(NEW."storeLocationId"));
  SELECT max("version") INTO latest FROM "FiscalReviewProfile" WHERE "storeLocationId" = NEW."storeLocationId";
  IF NEW."version" <> coalesce(latest, 0) + 1 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review profile versions must append';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalReviewProfile_validate" BEFORE INSERT ON "FiscalReviewProfile"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_validate_profile"();

CREATE FUNCTION "fiscal_review_validate_document"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invoice_row "FiscalInvoice"%ROWTYPE;
BEGIN
  SELECT * INTO invoice_row FROM "FiscalInvoice" WHERE "id" = NEW."invoiceId";
  IF invoice_row."id" IS NULL OR NEW."snapshot"->>'invoiceId' <> NEW."invoiceId"
     OR NEW."snapshot"->>'internalNumber' <> invoice_row."internalNumber"::text
     OR NEW."snapshot"->>'total' <> invoice_row."total"::text
     OR NEW."snapshot"->>'saleId' <> invoice_row."saleId" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review document does not match invoice';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalReviewDocument_validate" BEFORE INSERT ON "FiscalReviewDocument"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_validate_document"();

CREATE FUNCTION "fiscal_review_require_document"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "FiscalReviewDocument" WHERE "invoiceId" = NEW."id") THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review invoice document is missing';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "FiscalInvoice_document_complete" AFTER INSERT ON "FiscalInvoice"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fiscal_review_require_document"();

CREATE FUNCTION "fiscal_review_validate_note"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE original "FiscalInvoice"%ROWTYPE; prior numeric; returned "Return"%ROWTYPE;
  returned_gross numeric; returned_base numeric; returned_tax numeric;
BEGIN
  SELECT * INTO original FROM "FiscalInvoice" WHERE "id" = NEW."invoiceId" FOR UPDATE;
  IF original."id" IS NULL OR original."taxAmount" IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Original review invoice is missing';
  END IF;
  SELECT coalesce(sum("grossAmount"), 0) INTO prior FROM "FiscalReviewNote"
    WHERE "invoiceId" = NEW."invoiceId" AND "kind" = NEW."kind";
  IF prior + NEW."grossAmount" > original."total" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review note exceeds original invoice';
  END IF;
  IF NEW."returnId" IS NOT NULL THEN
    SELECT * INTO returned FROM "Return" WHERE "id" = NEW."returnId";
    SELECT coalesce(sum(a."grossAdjustment"),0), coalesce(sum(a."taxBaseAdjustment"),0),
      coalesce(sum(a."taxAmountAdjustment"),0) INTO returned_gross, returned_base, returned_tax
      FROM "FiscalTaxReturnAdjustment" a JOIN "ReturnItem" i ON i."id" = a."returnItemId"
      WHERE i."returnId" = NEW."returnId";
    IF returned."id" IS NULL OR returned."sourceType" <> 'SALE'
       OR returned."sourceId" <> original."saleId" OR returned."refundAmount" <> returned_gross
       OR (NEW."grossAmount", NEW."taxBase", NEW."taxAmount")
          IS DISTINCT FROM (returned_gross, returned_base, returned_tax) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review credit note does not match return';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalReviewNote_validate" BEFORE INSERT ON "FiscalReviewNote"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_validate_note"();

REVOKE ALL ON "FiscalReviewProfile", "FiscalReviewDocument", "FiscalReviewPrintEvent", "FiscalReviewNote" FROM PUBLIC;
REVOKE ALL ON FUNCTION "fiscal_review_validate_profile"(), "fiscal_review_validate_document"(), "fiscal_review_require_document"(), "fiscal_review_validate_note"() FROM PUBLIC;
