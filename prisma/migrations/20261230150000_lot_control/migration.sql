ALTER TABLE "StockBalance" ALTER COLUMN "averageUnitCost" TYPE DECIMAL(18,8);
ALTER TABLE "SaleItem" ALTER COLUMN "unitCostSnapshot" TYPE DECIMAL(18,8);
ALTER TABLE "TransferItem" ALTER COLUMN "unitCostSnapshot" TYPE DECIMAL(18,8);
ALTER TABLE "InventoryMovement" ALTER COLUMN "unitCostSnapshot" TYPE DECIMAL(18,8);
ALTER TABLE "Product" ADD COLUMN "trackLots" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PurchaseReceiptItem" ADD COLUMN "freeQuantity" DECIMAL(14,3) NOT NULL DEFAULT 0 CHECK ("freeQuantity" >= 0),
 ADD COLUMN "lotCode" TEXT, ADD COLUMN "expiresOn" DATE,
 ADD CHECK (("lotCode" IS NULL) = ("expiresOn" IS NULL));
CREATE TABLE "StockLot" (
 "id" TEXT PRIMARY KEY, "productId" TEXT NOT NULL REFERENCES "Product"("id"),
 "locationId" TEXT NOT NULL REFERENCES "Location"("id"),
 "movementId" TEXT NOT NULL UNIQUE REFERENCES "InventoryMovement"("id"),
 "code" TEXT NOT NULL, "expiresOn" DATE,
 "remaining" DECIMAL(14,3) NOT NULL CHECK ("remaining" >= 0),
 "quarantined" BOOLEAN NOT NULL DEFAULT false, CHECK ("quarantined" OR "expiresOn" IS NOT NULL)
);
CREATE INDEX "StockLot_productId_locationId_expiresOn_idx" ON "StockLot"("productId","locationId","expiresOn");
CREATE TABLE "LotUse" (
 "lotId" TEXT NOT NULL REFERENCES "StockLot"("id"),
 "movementId" TEXT NOT NULL REFERENCES "InventoryMovement"("id"),
 "quantity" DECIMAL(14,3) NOT NULL CHECK ("quantity" > 0), PRIMARY KEY ("lotId","movementId")
);
CREATE INDEX "LotUse_movementId_idx" ON "LotUse"("movementId");
CREATE FUNCTION prevent_lot_use_changes() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Posted lot allocations are immutable'; END $$;
CREATE TRIGGER lot_use_immutable BEFORE UPDATE OR DELETE ON "LotUse"
 FOR EACH ROW EXECUTE FUNCTION prevent_lot_use_changes();
