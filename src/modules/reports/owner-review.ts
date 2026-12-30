import "server-only";
import { Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";
import { getNepalOperatingDateKey, nepalOperatingDayBounds } from "@/lib/time";

type Summary = { net: Prisma.Decimal; cost: Prisma.Decimal; missing: number; provisional: number };
type Lot = { sku:string; code:string; expiry:string | null; units:string; state:string; supplier:string | null };
type ExceptionCount = { stock:number; reservations:number; offline:number; payments:number; lots:number };
export async function ownerReview(role:Role, from:string, to:string) {
  assertRole(role, [Role.OWNER_ADMIN]);
  const {start} = nepalOperatingDayBounds(from);
  const {end} = nepalOperatingDayBounds(to);
  if (end <= start || end.getTime()-start.getTime() > 31*86400000) throw new Error("Invalid report dates");
  const today = getNepalOperatingDateKey();
  return prisma.$transaction(async tx => {
    // Use original movement costs for all channels. Old receipts without evidence stay unknown.
    const [summary] = await tx.$queryRaw<Summary[]>`
      WITH lines AS (
        SELECT s.id AS ref, i."productId" AS sku, 'POS_SALE' AS kind,
          i."lineTotal"-i."discountAmount" AS amount, i.quantity AS units,
          s."pricingQuoteSnapshot" ? 'offlineSnapshotId' AS provisional
        FROM "Sale" s JOIN "SaleItem" i ON i."saleId"=s.id
        WHERE s."finalizedAt" >= ${start} AND s."finalizedAt" < ${end}
        UNION ALL
        SELECT o.id, i."productId", 'COD_DISPATCH', i."lineTotal", i.quantity, false
        FROM "CustomerOrder" o JOIN "CustomerOrderItem" i ON i."customerOrderId"=o.id
        WHERE o."deliveredAt" >= ${start} AND o."deliveredAt" < ${end} AND o.status='DELIVERED'
        UNION ALL
        SELECT r."sourceId", i."productId", CASE WHEN r."sourceType"='SALE' THEN 'POS_SALE' ELSE 'COD_DISPATCH' END,
          -i."refundAmount", -i."restockQuantity", s."pricingQuoteSnapshot" ? 'offlineSnapshotId'
        FROM "Return" r JOIN "ReturnItem" i ON i."returnId"=r.id
        LEFT JOIN "Sale" s ON r."sourceType"='SALE' AND s.id=r."sourceId"
        WHERE r.kind='REFUND' AND r."completedAt">=${start} AND r."completedAt"<${end}
      )
      SELECT coalesce(sum(amount),0)::numeric AS net,
        coalesce(sum(units * m."unitCostSnapshot"),0)::numeric AS cost,
        count(*) FILTER (WHERE units<>0 AND m."unitCostSnapshot" IS NULL)::int AS missing,
        count(*) FILTER (WHERE provisional)::int AS provisional
      FROM lines l LEFT JOIN "InventoryMovement" m ON m."referenceId"=l.ref AND m."productId"=l.sku AND m.type::text=l.kind`;
    const [issues] = await tx.$queryRaw<ExceptionCount[]>`
      WITH totals AS (
        SELECT "productId", "locationId", sum("quantityDelta") AS qty FROM "InventoryMovement" GROUP BY 1,2
      ), held AS (
        SELECT "productId", "locationId", sum(quantity) AS qty FROM "InventoryReservation" WHERE status='ACTIVE' GROUP BY 1,2
      ), batches AS (
        SELECT "productId", "locationId", sum(remaining) AS qty FROM "StockLot" GROUP BY 1,2
      ), balances AS (
        SELECT * FROM "StockBalance" JOIN "Location" l ON l.id="locationId" WHERE l.code='STORE_MAIN'
      )
      SELECT
      (SELECT count(*)::int FROM "StockBalance" b FULL JOIN totals t USING ("productId","locationId")
        WHERE coalesce(b."onHand",0)<>coalesce(t.qty,0)) AS stock,
      (SELECT count(*)::int FROM "StockBalance" b FULL JOIN held h USING ("productId","locationId")
        WHERE coalesce(b.reserved,0)<>coalesce(h.qty,0)) AS reservations,
      (SELECT count(*)::int FROM balances b JOIN "Product" p ON p.id=b."productId"
        LEFT JOIN batches a ON a."productId"=b."productId" AND a."locationId"=b."locationId"
        WHERE p."trackLots" AND b."onHand"<>coalesce(a.qty,0)) AS lots,
      (SELECT count(*)::int FROM "OfflineSubmission" s LEFT JOIN "OfflineResolution" r USING ("transactionId")
        WHERE s.status IN ('CONFLICT','REQUIRES_REVIEW') AND r.id IS NULL) AS offline,
      (SELECT count(*)::int FROM (
        SELECT id,total,'SALE' AS kind FROM "Sale"
        UNION ALL SELECT id,total,'CUSTOMER_ORDER' FROM "CustomerOrder" WHERE status='DELIVERED'
      ) x LEFT JOIN "Payment" p ON p."sourceId"=x.id AND p."sourceType"::text=x.kind
        WHERE p.id IS NULL OR p.amount<>x.total OR p."collectedAt" IS NULL) AS payments`;
    const lots = await tx.$queryRaw<Lot[]>`
      SELECT p.sku, l.code, l."expiresOn"::text AS expiry, l.remaining::text AS units, s.name AS supplier,
        CASE WHEN l.quarantined THEN 'Quarantine' WHEN l."expiresOn"<=${today}::date THEN 'Expired'
          WHEN l."expiresOn"<=${today}::date+30 THEN 'Within 30 days'
          WHEN l."expiresOn"<=${today}::date+60 THEN 'Within 60 days' ELSE 'Within 90 days' END AS state
      FROM "StockLot" l JOIN "Product" p ON p.id=l."productId"
      JOIN "InventoryMovement" m ON m.id=l."movementId"
      LEFT JOIN "PurchaseReceipt" r ON m.type='PURCHASE_RECEIPT' AND r.id=m."referenceId"
      LEFT JOIN "Supplier" s ON s.id=r."supplierId"
      WHERE l.remaining>0 AND (l.quarantined OR l."expiresOn"<=${today}::date+90)
      ORDER BY l.quarantined DESC,l."expiresOn",p.sku LIMIT 100`;
    return { summary, issues, lots, margin: summary.missing || summary.provisional ? null : summary.net.sub(summary.cost) };
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
}
