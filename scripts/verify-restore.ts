import pg from "pg";
import {createHash} from "node:crypto";

const { Client } = pg;

const sourceUrl = process.env.SOURCE_DATABASE_URL;
const restoreUrl = process.env.RESTORE_DATABASE_URL;

if (!sourceUrl || !restoreUrl) {
  throw new Error("SOURCE_DATABASE_URL and RESTORE_DATABASE_URL are required.");
}

const dbIdentity=(url:string)=>{
  const u=new URL(url);
  return [u.hostname,u.port||"5432",u.pathname].join("|");
};
if(dbIdentity(sourceUrl)===dbIdentity(restoreUrl)) throw new Error("Use a separate restored database.");
const required = [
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
  "FounderLink",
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
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const catalog=await client.query<{tablename:string}>(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE "C"`);
    const tables=catalog.rows.map(row=>row.tablename);
    if(required.some(name=>!tables.includes(name)))throw new Error("Missing required store tables.");
    const counts: Record<string, number> = Object.create(null);
    const digests: Record<string, string> = Object.create(null);

    for (const table of tables) {
      // Sort fixed-size row digests in PostgreSQL. No personal fields leave the server.
      const name=pg.escapeIdentifier(table);
      await client.query(`DECLARE rows_check CURSOR FOR SELECT sha256(convert_to(to_jsonb(t)::text,'UTF8')) AS digest
        FROM public.${name} t ORDER BY 1`);
      const hash=createHash("sha256");
      counts[table]=0;
      while(true){
        const batch=await client.query<{digest:Buffer}>("FETCH 4096 FROM rows_check");
        for(const row of batch.rows)hash.update(row.digest);
        counts[table]+=batch.rows.length;
        if(batch.rows.length<4096)break;
      }
      await client.query("CLOSE rows_check");
      digests[table]=hash.digest("hex");
    }

    const integrity = await client.query(`
      SELECT
        COALESCE((SELECT SUM(total) FROM "Sale"),0)::text AS gross_pos,
        COALESCE((SELECT SUM(total) FROM "CustomerOrder" WHERE "deliveredAt" IS NOT NULL),0)::text AS delivered_cod,
        COALESCE((SELECT SUM("refundAmount") FROM "Return"),0)::text AS refunds,
        COALESCE((SELECT SUM("actualCash") FROM "DailyClose"),0)::text AS close_actual,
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

    await client.query("COMMIT");
    return { counts, digests, integrity: integrity.rows[0] };
  } finally {
    await client.end();
  }
}

const source = await snapshot(sourceUrl);
const restored = await snapshot(restoreUrl);

if (JSON.stringify(source) !== JSON.stringify(restored)) {
  console.error("Mismatched tables",Object.keys({...source.counts,...restored.counts}).filter(t=>source.digests[t]!==restored.digests[t]));
  throw new Error("Backup restore verification failed.");
}

console.log(
  JSON.stringify({
    status: "ok",
    tablesVerified: Object.keys(source.counts).length,
    source:{counts:source.counts,integrity:source.integrity},
  }),
);
