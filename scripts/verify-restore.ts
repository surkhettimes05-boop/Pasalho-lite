import pg from "pg";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const { Client } = pg;

export const tables = [
  "User",
  "Location",
  "Product",
  "StockBalance",
  "InventoryMovement",
  "PurchaseReceipt",
  "PurchaseReceiptItem",
  "Supplier",
  "Transfer",
  "Customer",
  "Creator",
  "MemberPriceRule",
  "LocalPricingQuote",
  "CreatorCommissionEntry",
  "LoyaltyAccount",
  "LoyaltyTransaction",
  "Sale",
  "OfflineTerminal",
  "OfflineSnapshot",
  "OfflineSubmission",
  "OfflineResolution",
  "FiscalSeries",
  "FiscalInvoice",
  "FiscalInvoiceItem",
  "TaxRateVersion",
  "FiscalTaxReturnAdjustment",
  "FiscalReviewProfile",
  "FiscalReviewDocument",
  "FiscalReviewPrintEvent",
  "FiscalReviewNote",
  "CbmsReviewOutbox",
  "CbmsReviewAttempt",
  "CbmsReviewEvent",
  "Payment",
  "CustomerOrder",
  "InventoryReservation",
  "Return",
  "CashMovement",
  "DailyClose",
  "AuditLog",
  "ProductImportBatch",
];

export async function collectSnapshot(client: pg.Client) {
    const counts: Record<string, number> = {};
    const digests: Record<string, string> = {};

    // Older signed backups predate the throttle table. Reproduce their
    // original evidence exactly when restoring an older schema.
    const throttle = await client.query(`SELECT to_regclass('public."LoginThrottle"') IS NOT NULL AS present`);
    for (const table of throttle.rows[0].present ? [...tables, "LoginThrottle"] : tables) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM "${table}"`,
      );
      counts[table] = Number(result.rows[0].count);
      const sortColumn = ["OfflineSubmission", "OfflineResolution"].includes(table) ? "transactionId" : "id";
      const digest = await client.query(`SELECT md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY t."${sortColumn}"), '')) AS digest FROM "${table}" t`);
      digests[table] = digest.rows[0].digest;
    }

    const integrity = await client.query(`
      SELECT
        COALESCE((SELECT SUM("onHand") FROM "StockBalance"), 0)::text AS stock_on_hand,
        COALESCE((SELECT SUM("reserved") FROM "StockBalance"), 0)::text AS stock_reserved,
        COALESCE((SELECT SUM("amount") FROM "Payment"), 0)::text AS payment_amount,
        COALESCE((SELECT SUM("refundedAmount") FROM "Payment"), 0)::text AS payment_refunded,
        COALESCE((SELECT SUM("pointBalance") FROM "LoyaltyAccount"), 0)::text AS loyalty_points,
        COALESCE((SELECT SUM("expectedCash") FROM "DailyClose"), 0)::text AS close_expected,
        COALESCE((SELECT COUNT(*) FROM "Customer" WHERE "membershipNumber" IS NOT NULL), 0)::text AS members,
        COALESCE((SELECT SUM("amount") FROM "CreatorCommissionEntry"), 0)::text AS creator_commission_balance,
        COALESCE((SELECT SUM("lastNumber") FROM "FiscalSeries"), 0)::text AS fiscal_last_number,
        COALESCE((SELECT SUM("total") FROM "FiscalInvoice"), 0)::text AS fiscal_review_total,
        COALESCE((SELECT SUM("lineTotal") FROM "FiscalInvoiceItem"), 0)::text AS fiscal_review_line_total
        ,COALESCE((SELECT SUM("taxAmount") FROM "FiscalInvoice"), 0)::text AS fiscal_tax_total
        ,COALESCE((SELECT SUM("taxAmount") FROM "FiscalInvoiceItem"), 0)::text AS fiscal_line_tax_total
        ,COALESCE((SELECT SUM("taxAmountAdjustment") FROM "FiscalTaxReturnAdjustment"), 0)::text AS fiscal_return_tax_total
        ,(SELECT COUNT(*)::text FROM "FiscalReviewDocument") AS fiscal_document_count
        ,(SELECT COUNT(*)::text FROM "FiscalReviewPrintEvent") AS fiscal_print_event_count
        ,(SELECT COUNT(*)::text FROM "FiscalReviewNote") AS fiscal_note_count
        ,(SELECT COUNT(*)::text FROM "CbmsReviewOutbox") AS cbms_outbox_count
        ,(SELECT COUNT(*)::text FROM "CbmsReviewAttempt") AS cbms_attempt_count
        ,(SELECT COUNT(*)::text FROM "CbmsReviewEvent") AS cbms_review_count
        ,(SELECT COUNT(*)::text FROM "OfflineSubmission") AS offline_submission_count
        ,(SELECT COUNT(*)::text FROM "OfflineSubmission" WHERE status = 'SYNCED') AS offline_synced_count
        ,(SELECT COUNT(*)::text FROM "OfflineResolution") AS offline_resolution_count
        ,(SELECT COUNT(*)::text FROM "AuditLog" WHERE "reviewSignalCode" IS NOT NULL) AS financial_review_signal_count
        ,(SELECT COUNT(*)::text FROM "Product" WHERE "taxClassification" = 'UNCLASSIFIED') AS unclassified_products
        ,(SELECT COUNT(*)::text FROM "PurchaseReceiptItem" WHERE "inputVatEligibility" = 'ELIGIBLE') AS eligible_purchase_lines
    `);

    return { counts, digests, integrity: integrity.rows[0] };
}

export async function snapshot(connectionString: string) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await collectSnapshot(client);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { await client.end(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  const restoreUrl = process.env.RESTORE_DATABASE_URL;
  if (!sourceUrl || !restoreUrl) throw new Error("SOURCE_DATABASE_URL and RESTORE_DATABASE_URL are required.");
  const source = await snapshot(sourceUrl);
  const restored = await snapshot(restoreUrl);
  if (JSON.stringify(source) !== JSON.stringify(restored)) {
    throw new Error("Backup restore financial evidence mismatch.");
  }
  console.log(JSON.stringify({ status: "ok", tablesVerified: Object.keys(source.counts).length, rowsVerified: Object.values(source.counts).reduce((sum, count) => sum + count, 0) }));
}
