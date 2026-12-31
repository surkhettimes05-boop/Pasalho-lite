import "server-only";
import { LOYALTY_THRESHOLD } from "@/modules/loyalty/loyalty.service";
import { Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";
import { getNepalOperatingDateKey, nepalOperatingDayBounds } from "@/lib/time";

type Summary = { net: Prisma.Decimal; cost: Prisma.Decimal; missing: number; provisional: number };
type Lot = { sku:string; code:string; expiry:string | null; units:string; state:string; supplier:string | null };
type ExceptionCount = { loyaltySources:number; returns:number; loyalty:number; commissions:number; ambiguous:number; missingEarn:number; stock:number; reservations:number; offline:number; payments:number; lots:number };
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
      WITH originals AS (
        SELECT id, "saleId" AS ref, 'SALE' AS kind, "productId", quantity FROM "SaleItem"
        UNION ALL SELECT id, "customerOrderId", 'CUSTOMER_ORDER', "productId", quantity FROM "CustomerOrderItem"
      ), returned AS (
        SELECT i."originalLineId", r."sourceId", r."sourceType", i."productId",
          sum(i.quantity) AS qty, bool_or(i."restockQuantity" > i.quantity OR
            (NOT i."physicallyReturned" AND i."restockQuantity" <> 0)) AS invalid
        FROM "ReturnItem" i JOIN "Return" r ON r.id=i."returnId" GROUP BY 1,2,3,4
      ), refunds AS (
        SELECT "sourceType"::text AS kind, "sourceId" AS ref, sum("refundAmount") AS amount,
          sum(coalesce("cashPortion", CASE WHEN "refundMethod"='CASH' THEN "refundAmount" ELSE 0 END)) AS cash
        FROM "Return" WHERE kind='REFUND' GROUP BY 1,2
      ), points AS (
        SELECT "customerId", sum("pointsDelta") AS points, sum("eligibleSpendDelta") AS spend
        FROM "LoyaltyTransaction" GROUP BY 1
      ), earnings AS (
        SELECT "sourceId", "customerId" FROM "LoyaltyTransaction" WHERE "sourceType"='SALE' AND type='EARN'
      ), merchandise AS (
        SELECT id AS ref, 'SALE' AS kind, "customerId", total AS amount FROM "Sale"
        UNION ALL SELECT id,'CUSTOMER_ORDER',"customerId",subtotal-"discountTotal"
        FROM "CustomerOrder" WHERE status='DELIVERED'
      ), earnedSpend AS (
        SELECT "sourceType"::text AS kind, "sourceId" AS ref, "customerId",
          count(*) FILTER (WHERE type='EARN') AS earns, sum("eligibleSpendDelta") AS net
        FROM "LoyaltyTransaction" WHERE "sourceType" IN ('SALE','CUSTOMER_ORDER') AND type IN ('EARN','REVERSAL')
        GROUP BY 1,2,3
      ), commissions AS (
        SELECT "sourceType" AS kind, coalesce("originSourceId","sourceId") AS ref, "creatorId","customerId",
          count(*) FILTER (WHERE "eventType"='EARN') AS earns,
          max("eligibleSpend") FILTER (WHERE "eventType"='EARN') AS base,
          max("ratePercent") FILTER (WHERE "eventType"='EARN') AS rate,
          sum("eligibleSpend") AS spend, sum(amount) AS net
        FROM "CreatorCommissionEntry" GROUP BY 1,2,3,4
      ), totals AS (
        SELECT "productId", "locationId", sum("quantityDelta") AS qty FROM "InventoryMovement" GROUP BY 1,2
      ), held AS (
        SELECT "productId", "locationId", sum(quantity) AS qty FROM "InventoryReservation" WHERE status='ACTIVE' GROUP BY 1,2
      ), batches AS (
        SELECT "productId", "locationId", sum(remaining) AS qty FROM "StockLot" GROUP BY 1,2
      ), balances AS (
        SELECT * FROM "StockBalance" JOIN "Location" l ON l.id="locationId" WHERE l.code='STORE_MAIN'
      )
      SELECT
      (SELECT count(*)::int FROM returned r LEFT JOIN originals o ON o.id=r."originalLineId"
        AND o.kind=r."sourceType"::text AND o.ref=r."sourceId" AND o."productId"=r."productId"
        WHERE o.id IS NULL OR r.qty>o.quantity OR r.invalid) AS returns,
      (SELECT count(*)::int FROM points t FULL JOIN "LoyaltyAccount" a USING ("customerId")
        WHERE a.id IS NULL OR a."pointBalance"<>coalesce(t.points,0)
        OR a."pointBalance"<>floor(coalesce(t.spend,0)/${LOYALTY_THRESHOLD}::numeric)
        OR a."spendRemainder"<>mod(coalesce(t.spend,0),${LOYALTY_THRESHOLD}::numeric)) AS loyalty,
      (SELECT count(*)::int FROM "Sale" s LEFT JOIN earnings e ON e."sourceId"=s.id AND e."customerId"=s."customerId"
        WHERE s."customerId" IS NOT NULL AND s."loyaltyExpected" IS NULL AND e."sourceId" IS NULL) AS ambiguous,
      (SELECT count(*)::int FROM "Sale" s LEFT JOIN earnings e ON e."sourceId"=s.id AND e."customerId"=s."customerId"
        WHERE s."loyaltyExpected" AND e."sourceId" IS NULL) AS "missingEarn",
      (SELECT count(*)::int FROM earnedSpend e LEFT JOIN refunds f USING (kind,ref)
        LEFT JOIN merchandise m USING (kind,ref,"customerId")
        WHERE e.earns<>1 OR m.amount IS NULL OR e.net<>m.amount-coalesce(f.amount,0)) AS "loyaltySources",
      (SELECT count(*)::int FROM commissions c LEFT JOIN refunds f USING (kind,ref)
        LEFT JOIN merchandise m USING (kind,ref,"customerId")
        WHERE c.earns<>1 OR c.base IS DISTINCT FROM m.amount OR c.spend<>greatest(0,c.base-coalesce(f.amount,0))
          OR c.net<>round(c.base*c.rate/100,2)-round(least(c.base,coalesce(f.amount,0))*c.rate/100,2)) AS commissions,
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
        LEFT JOIN refunds f ON f.kind=x.kind AND f.ref=x.id
        LEFT JOIN (SELECT "paymentId",sum(amount) AS total FROM "PaymentAllocation" GROUP BY "paymentId") a
          ON a."paymentId"=p.id
        LEFT JOIN (SELECT t."paymentId",sum(r.amount) AS total FROM "RefundAllocation" r
          JOIN "PaymentAllocation" t ON t.id=r."allocationId" GROUP BY t."paymentId") ra ON ra."paymentId"=p.id
        WHERE (x.kind='SALE' AND (p.amount<>coalesce(a.total,0) OR p."refundedAmount"<>coalesce(ra.total,0)))
          OR p.id IS NULL OR p.amount<>x.total OR p."collectedAt" IS NULL
          OR p."refundedAmount"<>coalesce(f.amount,0) OR p."refundedAmount">p.amount
          OR (p.method='SPLIT' AND coalesce(f.cash,0)<>least(p."cashPortion",p."refundedAmount"))) AS payments`;
    const receipts = await tx.$queryRaw<{id:string; receipt:string; expected:boolean|null}[]>`
      SELECT s.id, s."receiptNumber" AS receipt, s."loyaltyExpected" AS expected
      FROM "Sale" s WHERE s."customerId" IS NOT NULL AND s."loyaltyExpected" IS DISTINCT FROM false
        AND NOT EXISTS (SELECT 1 FROM "LoyaltyTransaction" e WHERE e."sourceType"='SALE'
          AND e.type='EARN' AND e."sourceId"=s.id AND e."customerId"=s."customerId")
      ORDER BY s."finalizedAt" DESC LIMIT 50`;
    const [valuation] = await tx.$queryRaw<{reference:Prisma.Decimal; weighted:Prisma.Decimal; unknown:number}[]>`
      SELECT coalesce(sum(b."onHand"*p."costPrice"),0)::numeric AS reference,
        coalesce(sum(b."onHand"*b."averageUnitCost"),0)::numeric AS weighted,
        count(*) FILTER (WHERE b."averageUnitCost" IS NULL)::int AS unknown
      FROM "StockBalance" b JOIN "Product" p ON p.id=b."productId" JOIN "Location" l ON l.id=b."locationId"
      WHERE l.code='STORE_MAIN' AND b."onHand">0`;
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
    return { summary, receipts, valuation, issues, lots, margin: summary.missing || summary.provisional ? null : summary.net.sub(summary.cost) };
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
}
