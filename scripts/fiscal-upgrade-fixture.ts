import { randomUUID } from "node:crypto";
import pg from "pg";

// Insert a representative pre-Stage-3A sale using only the old database shape.
// The current Prisma client intentionally cannot run against historical DDL.
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const { rows: [user] } = await client.query('SELECT "id" FROM "User" WHERE "email" = $1', [process.env.SEED_OWNER_EMAIL?.toLowerCase()]);
  const { rows: [store] } = await client.query('SELECT "id" FROM "Location" WHERE "code" = \'STORE_MAIN\'');
  if (!user || !store) throw new Error("Historical fixture requires the seed owner and store.");
  const token = randomUUID().slice(0, 8);
  const productId = randomUUID();
  const supplierId = randomUUID();
  const receiptId = randomUUID();
  const saleId = randomUUID();
  const now = new Date();
  await client.query("BEGIN");
  try {
    await client.query(`INSERT INTO "Product"("id", "sku", "name", "category", "unit", "costPrice",
      "sellingPrice", "mrp", "warehouseMinStock", "storeMinStock", "active", "updatedAt")
      VALUES ($1, $2, 'Historical fixture SKU', 'Test', 'pcs', 10, 25, 25, 0, 0, true, $3)`,
      [productId, `UPGRADE-${token}`, now]);
    await client.query(`INSERT INTO "Supplier"("id", "name", "active", "updatedAt")
      VALUES ($1, 'Historical synthetic supplier', true, $2)`, [supplierId, now]);
    await client.query(`INSERT INTO "PurchaseReceipt"("id", "receiptNumber", "supplierId",
      "supplierReference", "status", "receivedAt", "postedAt", "postedByUserId", "idempotencyKey")
      VALUES ($1, $2, $3, $4, 'POSTED', $5, $5, $6, $7)`,
      [receiptId, `UPGRADE-RECEIPT-${token}`, supplierId, `SUP-${token}`, now, user.id, `upgrade-receipt-${token}`]);
    await client.query(`INSERT INTO "PurchaseReceiptItem"("id", "purchaseReceiptId", "productId",
      "quantity", "unitCost", "lineTotal") VALUES ($1, $2, $3, 2, 10, 20)`,
      [randomUUID(), receiptId, productId]);
    await client.query(`INSERT INTO "StockBalance"("id", "productId", "locationId", "onHand", "reserved", "updatedAt")
      VALUES ($1, $2, $3, 1, 0, $4)`, [randomUUID(), productId, store.id, now]);
    for (const [type, delta, referenceId] of [["PURCHASE_RECEIPT", "2", receiptId], ["POS_SALE", "-1", saleId]]) {
      await client.query(`INSERT INTO "InventoryMovement"("id", "productId", "locationId", "type",
        "quantityDelta", "referenceType", "referenceId", "idempotencyKey", "actorUserId")
        VALUES ($1, $2, $3, $4, $5, 'TEST_FIXTURE', $6, $7, $8)`,
      [randomUUID(), productId, store.id, type, delta, referenceId, `${type}-${token}`, user.id]);
    }
    await client.query(`INSERT INTO "Sale"("id", "receiptNumber", "storeLocationId", "subtotal",
      "discountTotal", "total", "finalizedAt", "finalizedByUserId", "idempotencyKey", "updatedAt")
      VALUES ($1, $2, $3, 25, 0, 25, $4, $5, $6, $4)`,
      [saleId, `UPGRADE-SALE-${token}`, store.id, now, user.id, `upgrade-sale-${token}`]);
    await client.query(`INSERT INTO "SaleItem"("id", "saleId", "productId", "skuSnapshot",
      "productNameSnapshot", "quantity", "unitPrice", "regularUnitPrice", "appliedUnitPrice",
      "discountAmount", "lineTotal") VALUES ($1, $2, $3, $4, 'Historical fixture SKU', 1, 25, 25, 25, 0, 25)`,
      [randomUUID(), saleId, productId, `UPGRADE-${token}`]);
    await client.query(`INSERT INTO "Payment"("id", "sourceType", "sourceId", "method", "status",
      "amount", "collectedAt", "idempotencyKey", "recordedByUserId", "updatedAt")
      VALUES ($1, 'SALE', $2, 'CASH', 'PAID', 25, $3, $4, $5, $3)`,
      [randomUUID(), saleId, now, `upgrade-payment-${token}`, user.id]);
    await client.query("COMMIT");
    console.log(`Upgrade fixture sale ${saleId} with total 25.00.`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
} finally {
  await client.end();
}
