-- CreateTable
CREATE TABLE "FiscalSeries" (
    "id" TEXT NOT NULL,
    "seriesKey" TEXT NOT NULL,
    "storeLocationId" TEXT NOT NULL,
    "lastNumber" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FiscalSeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiscalInvoice" (
    "id" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "internalNumber" INTEGER NOT NULL DEFAULT 0,
    "recordStatus" TEXT NOT NULL DEFAULT 'REVIEW_ONLY',
    "currency" TEXT NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discountTotal" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL,
    "saleFinalizedAt" TIMESTAMP(3) NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "capturedByUserId" TEXT NOT NULL,

    CONSTRAINT "FiscalInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiscalInvoiceItem" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "saleItemId" TEXT NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "productNameSnapshot" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "regularUnitPrice" DECIMAL(12,2) NOT NULL,
    "appliedUnitPrice" DECIMAL(12,2) NOT NULL,
    "discountAmount" DECIMAL(14,2) NOT NULL,
    "lineTotal" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "FiscalInvoiceItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FiscalSeries_seriesKey_key" ON "FiscalSeries"("seriesKey");

-- CreateIndex
CREATE INDEX "FiscalSeries_storeLocationId_idx" ON "FiscalSeries"("storeLocationId");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalInvoice_saleId_key" ON "FiscalInvoice"("saleId");

-- CreateIndex
CREATE INDEX "FiscalInvoice_capturedAt_idx" ON "FiscalInvoice"("capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalInvoice_seriesId_internalNumber_key" ON "FiscalInvoice"("seriesId", "internalNumber");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalInvoiceItem_saleItemId_key" ON "FiscalInvoiceItem"("saleItemId");

-- CreateIndex
CREATE INDEX "FiscalInvoiceItem_invoiceId_idx" ON "FiscalInvoiceItem"("invoiceId");

-- AddForeignKey
ALTER TABLE "FiscalSeries" ADD CONSTRAINT "FiscalSeries_storeLocationId_fkey" FOREIGN KEY ("storeLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalInvoice" ADD CONSTRAINT "FiscalInvoice_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalInvoice" ADD CONSTRAINT "FiscalInvoice_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "FiscalSeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalInvoice" ADD CONSTRAINT "FiscalInvoice_capturedByUserId_fkey" FOREIGN KEY ("capturedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalInvoiceItem" ADD CONSTRAINT "FiscalInvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FiscalInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalInvoiceItem" ADD CONSTRAINT "FiscalInvoiceItem_saleItemId_fkey" FOREIGN KEY ("saleItemId") REFERENCES "SaleItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- All new objects are additive. No historical sale, payment or stock row changes.
ALTER TABLE "FiscalSeries" ADD CONSTRAINT "FiscalSeries_valid" CHECK (btrim("seriesKey") <> '' AND "lastNumber" >= 0);
ALTER TABLE "FiscalInvoice" ADD CONSTRAINT "FiscalInvoice_review_only" CHECK (
  "recordStatus" = 'REVIEW_ONLY' AND "internalNumber" > 0 AND "currency" = 'NPR'
  AND "subtotal" >= 0 AND "discountTotal" >= 0 AND "total" >= 0
  AND "subtotal" - "discountTotal" = "total"
);
ALTER TABLE "FiscalInvoiceItem" ADD CONSTRAINT "FiscalInvoiceItem_valid" CHECK (
  btrim("skuSnapshot") <> '' AND btrim("productNameSnapshot") <> ''
  AND "quantity" > 0 AND "regularUnitPrice" >= 0 AND "appliedUnitPrice" >= 0
  AND "discountAmount" >= 0 AND "lineTotal" >= 0
);

CREATE FUNCTION "fiscal_review_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Fiscal review evidence is append-only';
END;
$$;
CREATE TRIGGER "FiscalInvoice_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalInvoice"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "FiscalInvoiceItem_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "FiscalInvoiceItem"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();

CREATE FUNCTION "fiscal_review_protect_series"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Fiscal review series cannot be removed';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."seriesKey" <> OLD."seriesKey"
     OR NEW."storeLocationId" <> OLD."storeLocationId"
     OR NEW."createdAt" <> OLD."createdAt"
     OR NEW."lastNumber" <> OLD."lastNumber" + 1 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Fiscal review series facts cannot be rewritten';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalSeries_protect" BEFORE UPDATE OR DELETE ON "FiscalSeries"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_protect_series"();
CREATE TRIGGER "FiscalSeries_no_truncate" BEFORE TRUNCATE ON "FiscalSeries"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();

-- The trigger owns the counter change. Application DML has no UPDATE privilege
-- on FiscalSeries, and the counter rolls back with its POS transaction.
CREATE FUNCTION "fiscal_review_allocate_on_insert"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  configured_store text;
  sale_row "Sale"%ROWTYPE;
  payment_row "Payment"%ROWTYPE;
BEGIN
  IF NEW."internalNumber" <> 0 OR NEW."recordStatus" <> 'REVIEW_ONLY' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Only unnumbered review records may be inserted';
  END IF;
  SELECT "storeLocationId" INTO configured_store FROM "FiscalSeries"
    WHERE "id" = NEW."seriesId" FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Review series is not configured';
  END IF;
  SELECT * INTO sale_row FROM "Sale" WHERE "id" = NEW."saleId";
  SELECT * INTO payment_row FROM "Payment"
    WHERE "sourceType" = 'SALE' AND "sourceId" = NEW."saleId";
  IF sale_row."id" IS NULL OR sale_row."status" <> 'FINALIZED'
     OR payment_row."id" IS NULL OR payment_row."status" <> 'PAID'
     OR configured_store <> sale_row."storeLocationId"
     OR NEW."capturedByUserId" <> sale_row."finalizedByUserId"
     OR NEW."saleFinalizedAt" <> sale_row."finalizedAt"
     OR (NEW."subtotal", NEW."discountTotal", NEW."total", NEW."currency")
       IS DISTINCT FROM (sale_row."subtotal", sale_row."discountTotal", sale_row."total", sale_row."currency")
     OR (NEW."paymentMethod", NEW."total") IS DISTINCT FROM (payment_row."method", payment_row."amount") THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Review invoice does not match finalized sale and payment';
  END IF;
  UPDATE "FiscalSeries" SET "lastNumber" = "lastNumber" + 1
    WHERE "id" = NEW."seriesId" RETURNING "lastNumber" INTO NEW."internalNumber";
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalInvoice_allocate" BEFORE INSERT ON "FiscalInvoice"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_allocate_on_insert"();

CREATE FUNCTION "fiscal_review_validate_line"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  original "SaleItem"%ROWTYPE;
  invoice_sale text;
BEGIN
  SELECT "saleId" INTO invoice_sale FROM "FiscalInvoice" WHERE "id" = NEW."invoiceId";
  SELECT * INTO original FROM "SaleItem" WHERE "id" = NEW."saleItemId";
  IF original."id" IS NULL OR invoice_sale IS NULL OR original."saleId" <> invoice_sale
     OR (NEW."skuSnapshot", NEW."productNameSnapshot", NEW."quantity",
         NEW."regularUnitPrice", NEW."appliedUnitPrice", NEW."discountAmount", NEW."lineTotal")
       IS DISTINCT FROM
        (original."skuSnapshot", original."productNameSnapshot", original."quantity",
         coalesce(original."regularUnitPrice", original."unitPrice"),
         coalesce(original."appliedUnitPrice", original."unitPrice"),
         original."discountAmount", original."lineTotal" - original."discountAmount") THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Review invoice line does not match sale line';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FiscalInvoiceItem_validate" BEFORE INSERT ON "FiscalInvoiceItem"
FOR EACH ROW EXECUTE FUNCTION "fiscal_review_validate_line"();

CREATE FUNCTION "fiscal_review_check_complete"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  expected_count integer;
  actual_count integer;
  actual_total numeric;
BEGIN
  SELECT count(*) INTO expected_count FROM "SaleItem" WHERE "saleId" = NEW."saleId";
  SELECT count(*), coalesce(sum("lineTotal"), 0) INTO actual_count, actual_total
    FROM "FiscalInvoiceItem" WHERE "invoiceId" = NEW."id";
  IF expected_count = 0 OR actual_count <> expected_count OR actual_total <> NEW."total" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Review invoice is incomplete';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "FiscalInvoice_complete" AFTER INSERT ON "FiscalInvoice"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "fiscal_review_check_complete"();

REVOKE ALL ON "FiscalSeries", "FiscalInvoice", "FiscalInvoiceItem" FROM PUBLIC;
REVOKE ALL ON FUNCTION "fiscal_review_reject_mutation"(), "fiscal_review_protect_series"(),
  "fiscal_review_allocate_on_insert"(), "fiscal_review_validate_line"(),
  "fiscal_review_check_complete"() FROM PUBLIC;
