import pg from "pg";

const { Client } = pg;

const sourceUrl = process.env.SOURCE_DATABASE_URL;
const restoreUrl = process.env.RESTORE_DATABASE_URL;

if (!sourceUrl || !restoreUrl) {
  throw new Error("SOURCE_DATABASE_URL and RESTORE_DATABASE_URL are required.");
}

const tables = [
  "User",
  "CashierShift",
  "Location",
  "Product",
  "StockBalance",
  "StockLot",
  "SupplierCredit",
  "PackCode",
  "StockCount",
  "PurchaseOrder",
  "LotUse",
  "Supplier",
  "SupplierSettlement",
  "PurchaseReceiptItem",
  "SaleItem",
  "CustomerOrderItem",
  "TransferItem",
  "ReturnItem",
  "OfflineTerminal",
  "OfflineSnapshot",
  "OfflineSubmission",
  "OfflineResolution",
  "InventoryMovement",
  "PurchaseReceipt",
  "Transfer",
  "Customer",
  "Creator",
  "MemberPriceRule",
  "LocalPricingQuote",
  "CreatorCommissionEntry",
  "LoyaltyAccount",
  "LoyaltyTransaction",
  "Sale",
  "Payment",
  "BookAccount","BookEntry","BookClose","BankMatch","InvoiceLink",
  "PaymentAllocation",
  "RefundAllocation",
  "SettlementEvent",
  "Offer",
  "CustomerOrder",
  "InventoryReservation",
  "Return",
  "CashMovement",
  "DailyClose",
  "AuditLog",
  "ProductImportBatch",
];

async function snapshot(connectionString: string) {
  const client = new Client({ connectionString });
  await client.connect();

  try {
    const counts: Record<string, number> = {};

    for (const table of tables) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM "${table}"`,
      );
      counts[table] = Number(result.rows[0].count);
    }

    const integrity = await client.query(`
      SELECT
        COALESCE((SELECT SUM(counted) FROM "CashierShift"), 0)::text AS drawer_counted,
        COALESCE((SELECT SUM(expected) FROM "CashierShift"), 0)::text AS drawer_expected,
        (SELECT COUNT(*) FROM "CashierShift" WHERE "approvedAt" IS NULL)::int AS pending_shifts,
        COALESCE((SELECT SUM("amount") FROM "SupplierSettlement"), 0)::text AS supplier_payments,
        COALESCE((SELECT SUM(amount) FROM "SupplierCredit"),0)::text AS supplier_credits,
        COALESCE((SELECT SUM(quantity-received) FROM "PurchaseOrder" WHERE NOT closed),0)::text AS on_order,
        COALESCE((SELECT SUM("remaining") FROM "StockLot"), 0)::text AS lot_quantity,
        COALESCE((SELECT SUM("quantity") FROM "LotUse"), 0)::text AS lot_usage,
        COALESCE((SELECT SUM("onHand" * "averageUnitCost") FROM "StockBalance"), 0)::text AS valued_stock,
        COALESCE((SELECT SUM("onHand") FROM "StockBalance"), 0)::text AS stock_on_hand,
        COALESCE((SELECT SUM("reserved") FROM "StockBalance"), 0)::text AS stock_reserved,
        COALESCE((SELECT SUM("amount") FROM "Payment"), 0)::text AS payment_amount,
        COALESCE((SELECT SUM(amount) FROM "BookEntry"), 0)::text AS journal_amount,
        COALESCE((SELECT SUM(amount) FROM "PaymentAllocation"), 0)::text AS tender_amount,
        COALESCE((SELECT SUM(amount) FROM "RefundAllocation"), 0)::text AS refund_allocation,
        COALESCE((SELECT SUM(amount) FROM "PaymentAllocation" WHERE state = 'PENDING'), 0)::text AS pending_amount,
        COALESCE((SELECT SUM("refundedAmount") FROM "Payment"), 0)::text AS payment_refunded,
        COALESCE((SELECT SUM("pointBalance") FROM "LoyaltyAccount"), 0)::text AS loyalty_points,
        COALESCE((SELECT SUM("expectedCash") FROM "DailyClose"), 0)::text AS close_expected,
        COALESCE((SELECT COUNT(*) FROM "Customer" WHERE "membershipNumber" IS NOT NULL), 0)::text AS members,
        COALESCE((SELECT SUM("amount") FROM "CreatorCommissionEntry"), 0)::text AS creator_commission_balance
    `);

    return { counts, integrity: integrity.rows[0] };
  } finally {
    await client.end();
  }
}

const source = await snapshot(sourceUrl);
const restored = await snapshot(restoreUrl);

if (JSON.stringify(source) !== JSON.stringify(restored)) {
  console.error("Source snapshot:", source);
  console.error("Restored snapshot:", restored);
  throw new Error("Backup restore verification failed.");
}

console.log(
  JSON.stringify({
    status: "ok",
    tablesVerified: tables.length,
    source,
  }),
);
