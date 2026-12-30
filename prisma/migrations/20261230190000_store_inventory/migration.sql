-- DropIndex
ALTER TABLE "StockLot" DROP CONSTRAINT "StockLot_movementId_key";

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "brand" TEXT,
ADD COLUMN     "leadDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "parentCategory" TEXT,
ADD COLUMN     "reorderQty" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "shelf" TEXT,
ADD COLUMN     "taxClass" TEXT,
ADD COLUMN     "variantGroup" TEXT;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "termDays" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PurchaseReceipt" ADD COLUMN     "freight" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "useTerms" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "verifiedInvoice" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PurchaseReceiptItem" ADD COLUMN     "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "freightShare" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "lots" JSONB,
ADD COLUMN     "orderId" TEXT;

-- CreateTable
CREATE TABLE "PackCode" (
    "code" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "units" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "PackCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "received" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierCredit" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "lotId" TEXT,
    "reference" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockCount" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "lotId" TEXT,
    "cutoff" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "baseline" DECIMAL(14,3) NOT NULL,
    "threshold" DECIMAL(14,3) NOT NULL,
    "counted" DECIMAL(14,3),
    "recount" DECIMAL(14,3),
    "countedBy" TEXT,
    "reason" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "StockCount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PackCode_productId_idx" ON "PackCode"("productId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_productId_closed_idx" ON "PurchaseOrder"("productId", "closed");

-- CreateIndex
CREATE INDEX "SupplierCredit_itemId_idx" ON "SupplierCredit"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierCredit_receiptId_reference_itemId_key" ON "SupplierCredit"("receiptId", "reference", "itemId");

-- CreateIndex
CREATE INDEX "StockCount_approvedAt_idx" ON "StockCount"("approvedAt");

-- CreateIndex
CREATE INDEX "StockLot_movementId_idx" ON "StockLot"("movementId");

-- AddForeignKey
ALTER TABLE "PackCode" ADD CONSTRAINT "PackCode_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrder" ADD FOREIGN KEY ("productId") REFERENCES "Product"(id),
 ADD FOREIGN KEY ("supplierId") REFERENCES "Supplier"(id), ADD CHECK (quantity>0 AND received BETWEEN 0 AND quantity);
ALTER TABLE "PurchaseReceiptItem" ADD FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"(id);
ALTER TABLE "SupplierCredit" ADD FOREIGN KEY ("itemId") REFERENCES "PurchaseReceiptItem"(id),
 ADD FOREIGN KEY ("receiptId") REFERENCES "PurchaseReceipt"(id), ADD FOREIGN KEY ("lotId") REFERENCES "StockLot"(id),
 ADD FOREIGN KEY ("actorId") REFERENCES "User"(id), ADD CHECK (quantity>0 AND amount>=0);
ALTER TABLE "StockCount" ADD FOREIGN KEY ("productId") REFERENCES "Product"(id),
 ADD FOREIGN KEY ("locationId") REFERENCES "Location"(id), ADD FOREIGN KEY ("lotId") REFERENCES "StockLot"(id);
CREATE UNIQUE INDEX one_active_count ON "StockCount" ("productId","locationId",coalesce("lotId",'')) WHERE "approvedAt" IS NULL;
CREATE UNIQUE INDEX confirmed_invoice ON "PurchaseReceipt" ("supplierId",lower(trim("supplierReference")))
 WHERE ("verifiedInvoice" OR "dueOn" IS NOT NULL) AND status='POSTED';
CREATE TRIGGER supplier_credit_immutable BEFORE UPDATE OR DELETE ON "SupplierCredit"
 FOR EACH ROW EXECUTE FUNCTION protect_supplier_settlement();
CREATE FUNCTION guard_pack_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='Product' THEN
  IF EXISTS(SELECT 1 FROM "PackCode" WHERE code IN (upper(NEW.sku), upper(NEW.barcode))) THEN
   RAISE EXCEPTION 'Code assigned to a product pack';
  END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM "Product" WHERE upper(sku)=NEW.code OR upper(barcode)=NEW.code) THEN
   RAISE EXCEPTION 'Code assigned to a product';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER product_code_guard BEFORE INSERT OR UPDATE OF sku,barcode ON "Product" FOR EACH ROW EXECUTE FUNCTION guard_pack_code();
CREATE TRIGGER pack_code_guard BEFORE INSERT OR UPDATE ON "PackCode" FOR EACH ROW EXECUTE FUNCTION guard_pack_code();
