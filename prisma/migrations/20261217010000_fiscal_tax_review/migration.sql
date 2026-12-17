-- CreateEnum
CREATE TYPE "TaxClassification" AS ENUM ('UNCLASSIFIED', 'TAXABLE', 'EXEMPT', 'ZERO_RATED');

-- CreateEnum
CREATE TYPE "InputVatEligibility" AS ENUM ('UNREVIEWED', 'ELIGIBLE', 'INELIGIBLE', 'MIXED');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "taxClassification" "TaxClassification" NOT NULL DEFAULT 'UNCLASSIFIED',
ADD COLUMN     "taxClassificationEvidence" TEXT;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "taxRegistrationNumber" TEXT;

-- AlterTable
ALTER TABLE "PurchaseReceipt" ADD COLUMN     "inputVatEligibility" "InputVatEligibility" NOT NULL DEFAULT 'UNREVIEWED',
ADD COLUMN     "supplierTaxInvoiceDate" TIMESTAMP(3),
ADD COLUMN     "supplierTaxInvoiceNumber" TEXT,
ADD COLUMN     "supplierTaxRegistrationSnapshot" TEXT;

-- AlterTable
ALTER TABLE "PurchaseReceiptItem" ADD COLUMN     "inputVatEligibility" "InputVatEligibility" NOT NULL DEFAULT 'UNREVIEWED';

-- AlterTable
ALTER TABLE "FiscalInvoice" ADD COLUMN     "taxAmount" DECIMAL(14,2),
ADD COLUMN     "taxBase" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "FiscalInvoiceItem" ADD COLUMN     "taxAmount" DECIMAL(14,2),
ADD COLUMN     "taxBase" DECIMAL(14,2),
ADD COLUMN     "taxClassification" "TaxClassification",
ADD COLUMN     "taxRatePercent" DECIMAL(7,4),
ADD COLUMN     "taxRateVersionId" TEXT;

-- CreateTable
CREATE TABLE "TaxRateVersion" (
    "id" TEXT NOT NULL,
    "classification" "TaxClassification" NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "ratePercent" DECIMAL(7,4) NOT NULL,
    "evidence" TEXT NOT NULL,
    "configuredByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxRateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiscalTaxReturnAdjustment" (
    "id" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "fiscalInvoiceItemId" TEXT NOT NULL,
    "taxClassification" "TaxClassification" NOT NULL,
    "taxRatePercent" DECIMAL(7,4) NOT NULL,
    "grossAdjustment" DECIMAL(14,2) NOT NULL,
    "taxBaseAdjustment" DECIMAL(14,2) NOT NULL,
    "taxAmountAdjustment" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FiscalTaxReturnAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaxRateVersion_classification_version_key" ON "TaxRateVersion"("classification", "version");

-- CreateIndex
CREATE UNIQUE INDEX "TaxRateVersion_classification_effectiveFrom_key" ON "TaxRateVersion"("classification", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalTaxReturnAdjustment_returnItemId_key" ON "FiscalTaxReturnAdjustment"("returnItemId");

-- CreateIndex
CREATE INDEX "FiscalTaxReturnAdjustment_fiscalInvoiceItemId_idx" ON "FiscalTaxReturnAdjustment"("fiscalInvoiceItemId");

-- AddForeignKey
ALTER TABLE "FiscalInvoiceItem" ADD CONSTRAINT "FiscalInvoiceItem_taxRateVersionId_fkey" FOREIGN KEY ("taxRateVersionId") REFERENCES "TaxRateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxRateVersion" ADD CONSTRAINT "TaxRateVersion_configuredByUserId_fkey" FOREIGN KEY ("configuredByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalTaxReturnAdjustment" ADD CONSTRAINT "FiscalTaxReturnAdjustment_returnItemId_fkey" FOREIGN KEY ("returnItemId") REFERENCES "ReturnItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalTaxReturnAdjustment" ADD CONSTRAINT "FiscalTaxReturnAdjustment_fiscalInvoiceItemId_fkey" FOREIGN KEY ("fiscalInvoiceItemId") REFERENCES "FiscalInvoiceItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- No historical sale, receipt, return, or review row is rewritten. Existing
-- review invoices retain NULL tax fields; only new review inserts require tax.
ALTER TABLE "TaxRateVersion" ADD CONSTRAINT "TaxRateVersion_valid" CHECK (
  "classification" <> 'UNCLASSIFIED' AND "version" > 0
  AND "ratePercent" >= 0 AND "ratePercent" <= 100
  AND ("classification" = 'TAXABLE' OR "ratePercent" = 0)
  AND btrim("evidence") <> ''
);
ALTER TABLE "FiscalTaxReturnAdjustment" ADD CONSTRAINT "FiscalTaxReturnAdjustment_valid" CHECK (
  "taxClassification" <> 'UNCLASSIFIED' AND "taxRatePercent" >= 0
  AND "grossAdjustment" >= 0 AND "taxBaseAdjustment" >= 0
  AND "taxAmountAdjustment" >= 0
  AND "taxBaseAdjustment" + "taxAmountAdjustment" = "grossAdjustment"
);
ALTER TABLE "Product" ADD CONSTRAINT "Product_tax_evidence" CHECK (
  "taxClassification" = 'UNCLASSIFIED' OR
  ("taxClassificationEvidence" IS NOT NULL AND btrim("taxClassificationEvidence") <> '')
);
ALTER TABLE "PurchaseReceipt" ADD CONSTRAINT "PurchaseReceipt_input_vat_evidence" CHECK (
  "inputVatEligibility" NOT IN ('ELIGIBLE', 'MIXED') OR
  ("supplierTaxInvoiceNumber" IS NOT NULL AND btrim("supplierTaxInvoiceNumber") <> ''
   AND "supplierTaxInvoiceDate" IS NOT NULL
   AND "supplierTaxRegistrationSnapshot" IS NOT NULL
   AND btrim("supplierTaxRegistrationSnapshot") <> '')
);
ALTER TABLE "PurchaseReceiptItem" ADD CONSTRAINT "PurchaseReceiptItem_no_mixed" CHECK (
  "inputVatEligibility" <> 'MIXED'
);

CREATE TRIGGER "TaxRateVersion_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "TaxRateVersion"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "FiscalTaxReturnAdjustment_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalTaxReturnAdjustment"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();

CREATE FUNCTION "fiscal_tax_validate_rate_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  latest_version integer;
  latest_start timestamp;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tax-rate-version'), hashtext(NEW."classification"::text));
  SELECT "version", "effectiveFrom" INTO latest_version, latest_start
    FROM "TaxRateVersion" WHERE "classification" = NEW."classification"
    ORDER BY "version" DESC LIMIT 1;
  IF NEW."version" <> coalesce(latest_version, 0) + 1
     OR (latest_start IS NOT NULL AND NEW."effectiveFrom" <= latest_start) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Tax rate versions must append in effective-date order';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "TaxRateVersion_validate" BEFORE INSERT ON "TaxRateVersion"
FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_validate_rate_version"();

CREATE FUNCTION "fiscal_tax_validate_purchase_line"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  receipt_row "PurchaseReceipt"%ROWTYPE;
BEGIN
  IF NEW."inputVatEligibility" = 'ELIGIBLE' THEN
    SELECT * INTO receipt_row FROM "PurchaseReceipt" WHERE "id" = NEW."purchaseReceiptId";
    IF receipt_row."id" IS NULL OR receipt_row."inputVatEligibility" NOT IN ('ELIGIBLE', 'MIXED')
       OR receipt_row."supplierTaxInvoiceNumber" IS NULL
       OR receipt_row."supplierTaxInvoiceDate" IS NULL
       OR receipt_row."supplierTaxRegistrationSnapshot" IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Eligible input VAT line lacks supplier invoice evidence';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PurchaseReceiptItem_tax_validate" BEFORE INSERT ON "PurchaseReceiptItem"
FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_validate_purchase_line"();

CREATE FUNCTION "fiscal_tax_validate_invoice"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."taxBase" IS NULL OR NEW."taxAmount" IS NULL
     OR NEW."taxBase" < 0 OR NEW."taxAmount" < 0
     OR NEW."taxBase" + NEW."taxAmount" <> NEW."total" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review invoice tax totals are incomplete';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalInvoice_tax_validate" BEFORE INSERT ON "FiscalInvoice"
FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_validate_invoice"();

CREATE FUNCTION "fiscal_tax_validate_line"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sale_time timestamp;
  selected_rate "TaxRateVersion"%ROWTYPE;
BEGIN
  SELECT "saleFinalizedAt" INTO sale_time FROM "FiscalInvoice" WHERE "id" = NEW."invoiceId";
  IF NEW."taxClassification" IS NULL OR NEW."taxClassification" = 'UNCLASSIFIED'
     OR NEW."taxRatePercent" IS NULL OR NEW."taxBase" IS NULL OR NEW."taxAmount" IS NULL
     OR NEW."taxBase" < 0 OR NEW."taxAmount" < 0
     OR NEW."taxBase" + NEW."taxAmount" <> NEW."lineTotal" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review line tax snapshot is incomplete';
  END IF;
  IF NEW."taxClassification" = 'TAXABLE' THEN
    SELECT * INTO selected_rate FROM "TaxRateVersion"
      WHERE "classification" = 'TAXABLE' AND "effectiveFrom" <= sale_time
      ORDER BY "effectiveFrom" DESC LIMIT 1;
    IF selected_rate."id" IS NULL OR NEW."taxRateVersionId" IS DISTINCT FROM selected_rate."id"
       OR NEW."taxRatePercent" <> selected_rate."ratePercent"
       OR NEW."taxAmount" <> round(NEW."lineTotal" * NEW."taxRatePercent" /
          (100 + NEW."taxRatePercent"), 2) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review line tax rate or calculation does not match effective version';
    END IF;
  ELSIF NEW."taxRateVersionId" IS NOT NULL OR NEW."taxRatePercent" <> 0 OR NEW."taxAmount" <> 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Zero or exempt review line must have zero tax';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalInvoiceItem_tax_validate" BEFORE INSERT ON "FiscalInvoiceItem"
FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_validate_line"();

CREATE OR REPLACE FUNCTION "fiscal_review_check_complete"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  expected_count integer;
  actual_count integer;
  actual_total numeric;
  actual_base numeric;
  actual_tax numeric;
  taxed_count integer;
BEGIN
  SELECT count(*) INTO expected_count FROM "SaleItem" WHERE "saleId" = NEW."saleId";
  SELECT count(*), coalesce(sum("lineTotal"), 0), coalesce(sum("taxBase"), 0),
         coalesce(sum("taxAmount"), 0), count("taxBase")
    INTO actual_count, actual_total, actual_base, actual_tax, taxed_count
    FROM "FiscalInvoiceItem" WHERE "invoiceId" = NEW."id";
  IF expected_count = 0 OR actual_count <> expected_count OR actual_total <> NEW."total"
     OR taxed_count <> actual_count OR actual_base <> NEW."taxBase"
     OR actual_tax <> NEW."taxAmount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review invoice lines or tax totals are incomplete';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION "fiscal_tax_validate_return_adjustment"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  original "FiscalInvoiceItem"%ROWTYPE;
  returned "ReturnItem"%ROWTYPE;
  return_source_type "ReturnSourceType";
  return_source_id text;
  original_sale_id text;
  prior_gross numeric;
  prior_tax numeric;
  cumulative_gross numeric;
  expected_tax numeric;
BEGIN
  SELECT * INTO original FROM "FiscalInvoiceItem" WHERE "id" = NEW."fiscalInvoiceItemId" FOR UPDATE;
  SELECT * INTO returned FROM "ReturnItem" WHERE "id" = NEW."returnItemId";
  SELECT "sourceType", "sourceId" INTO return_source_type, return_source_id
    FROM "Return" WHERE "id" = returned."returnId";
  SELECT "saleId" INTO original_sale_id FROM "FiscalInvoice" WHERE "id" = original."invoiceId";
  IF original."id" IS NULL OR returned."id" IS NULL OR original."taxAmount" IS NULL
     OR return_source_type <> 'SALE' OR return_source_id <> original_sale_id
     OR returned."originalLineId" <> original."saleItemId"
     OR NEW."taxClassification" <> original."taxClassification"
     OR NEW."taxRatePercent" <> original."taxRatePercent"
     OR NEW."grossAdjustment" <> returned."refundAmount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Return tax adjustment does not match original review evidence';
  END IF;
  SELECT coalesce(sum("grossAdjustment"), 0), coalesce(sum("taxAmountAdjustment"), 0)
    INTO prior_gross, prior_tax FROM "FiscalTaxReturnAdjustment"
    WHERE "fiscalInvoiceItemId" = original."id";
  cumulative_gross := prior_gross + NEW."grossAdjustment";
  IF original."lineTotal" <= 0 OR cumulative_gross > original."lineTotal" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Return tax adjustment exceeds original gross';
  END IF;
  expected_tax := CASE WHEN cumulative_gross = original."lineTotal" THEN original."taxAmount"
    ELSE round(original."taxAmount" * cumulative_gross / original."lineTotal", 2) END;
  IF NEW."taxAmountAdjustment" <> expected_tax - prior_tax THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Return tax adjustment is not proportional';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalTaxReturnAdjustment_validate" BEFORE INSERT ON "FiscalTaxReturnAdjustment"
FOR EACH ROW EXECUTE FUNCTION "fiscal_tax_validate_return_adjustment"();

REVOKE ALL ON "TaxRateVersion", "FiscalTaxReturnAdjustment" FROM PUBLIC;
REVOKE ALL ON FUNCTION "fiscal_tax_validate_invoice"(), "fiscal_tax_validate_line"(),
  "fiscal_tax_validate_return_adjustment"(), "fiscal_tax_validate_rate_version"(),
  "fiscal_tax_validate_purchase_line"() FROM PUBLIC;
