CREATE TABLE "BookAccount"(code text PRIMARY KEY, kind text NOT NULL);
INSERT INTO "BookAccount" VALUES
('Cash','Asset'),('Bank','Asset'),('Merchant','Asset'),('Inventory','Asset'),('Transit','Asset'),
('Payables','Liability'),('CommissionDue','Liability'),('PurchaseClearing','Liability'),
('Capital','Equity'),('Suspense','Equity'),('Sales','Income'),('Refunds','Income'),
('CostOfSales','Expense'),('Expense','Expense'),('Commission','Expense'),('StockVariance','Expense');
CREATE TABLE "BookEntry"(
 key text PRIMARY KEY, day date NOT NULL, debit text NOT NULL REFERENCES "BookAccount",
 credit text NOT NULL REFERENCES "BookAccount", amount numeric(22,2) NOT NULL CHECK(amount>0),
 memo text NOT NULL, actor text NOT NULL REFERENCES "User", origin text UNIQUE REFERENCES "BookEntry",
 creator text REFERENCES "Creator", posted timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(debit<>credit));
CREATE INDEX "BookEntry_day_key_idx" ON "BookEntry"(day,key);
CREATE TABLE "BookClose"(until date PRIMARY KEY, actor text NOT NULL REFERENCES "User", posted timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "BankMatch"(reference text PRIMARY KEY, entry text UNIQUE NOT NULL REFERENCES "BookEntry", actor text NOT NULL REFERENCES "User", posted timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "InvoiceLink"(source text PRIMARY KEY, external text UNIQUE NOT NULL, actor text NOT NULL REFERENCES "User", posted timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE FUNCTION book_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Append only books'; END IF;
 IF TG_TABLE_NAME IN ('BookEntry','BookClose') THEN
   PERFORM pg_advisory_xact_lock(731094);
   IF TG_TABLE_NAME='BookEntry' THEN
     IF EXISTS(SELECT FROM "BookClose" WHERE until>=NEW.day) THEN RAISE EXCEPTION 'Closed period'; END IF;
     IF NEW.origin IS NOT NULL AND NOT EXISTS(SELECT FROM "BookEntry" b WHERE b.key=NEW.origin AND
       b.origin IS NULL AND b.day<=NEW.day AND b.debit=NEW.credit AND b.credit=NEW.debit AND b.amount=NEW.amount AND b.creator IS NOT DISTINCT FROM NEW.creator)
       THEN RAISE EXCEPTION 'Invalid reversal'; END IF;
   ELSIF EXISTS(SELECT FROM "BookClose" WHERE until>=NEW.until) THEN RAISE EXCEPTION 'Already closed'; END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text;
BEGIN FOREACH t IN ARRAY ARRAY['BookEntry','BookClose','BankMatch','InvoiceLink','BookAccount'] LOOP
 EXECUTE format('CREATE TRIGGER protect_book BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION book_guard()',t);
END LOOP; END $$;

-- Each source maps to one balanced pair per economic effect. PostgreSQL timestamps here represent UTC.
CREATE VIEW finance_events AS
WITH raw(key,at_time,debit,credit,amount,memo) AS (
 SELECT 'pos/'||a.id,s."finalizedAt",CASE WHEN a.method='CASH' THEN 'Cash' ELSE 'Merchant' END,
 'Sales',a.amount,s."receiptNumber"||' '||a.method FROM "PaymentAllocation" a
 JOIN "Payment" p ON p.id=a."paymentId" JOIN "Sale" s ON s.id=p."sourceId"
 UNION ALL SELECT 'cod/'||id,"deliveredAt",'Cash','Sales',total,"orderNumber" FROM "CustomerOrder" WHERE "deliveredAt" IS NOT NULL
 UNION ALL SELECT 'refund/'||r.id||'/'||a.id,r."completedAt",'Refunds',CASE WHEN a.method='CASH' THEN 'Cash' ELSE 'Merchant' END,
 f.amount,r."returnNumber" FROM "RefundAllocation" f JOIN "Return" r ON r.id=f."returnId" JOIN "PaymentAllocation" a ON a.id=f."allocationId"
 UNION ALL SELECT 'cod-refund/'||id,"completedAt",'Refunds','Cash',"refundAmount","returnNumber" FROM "Return" WHERE kind='REFUND' AND "sourceType"='CUSTOMER_ORDER'
 UNION ALL SELECT 'buy/'||r.id,r."postedAt",'Inventory',CASE WHEN r."dueOn" IS NULL THEN 'PurchaseClearing' ELSE 'Payables' END,
 sum(i."lineTotal"),r."receiptNumber" FROM "PurchaseReceipt" r JOIN "PurchaseReceiptItem" i ON i."purchaseReceiptId"=r.id WHERE r.status='POSTED' GROUP BY r.id
 UNION ALL SELECT 'settle/'||id,"createdAt",'Payables',CASE method WHEN 'BANK' THEN 'Bank' ELSE 'Cash' END,amount,reference FROM "SupplierSettlement"
 UNION ALL SELECT 'credit/'||c.id,c."createdAt",CASE WHEN r."dueOn" IS NULL THEN 'PurchaseClearing' ELSE 'Payables' END,
 'StockVariance',c.amount,c.reference FROM "SupplierCredit" c JOIN "PurchaseReceipt" r ON c."receiptId"=r.id
 UNION ALL SELECT 'move/'||m.id,m."createdAt",
 CASE m.type WHEN 'POS_SALE' THEN 'CostOfSales' WHEN 'COD_DISPATCH' THEN 'Transit' WHEN 'ADJUSTMENT_OUT' THEN 'StockVariance' ELSE 'Inventory' END,
 CASE WHEN m.type='RETURN_IN' THEN CASE WHEN r.kind='RECOVERY' THEN 'Transit' ELSE 'CostOfSales' END
      WHEN m.type='ADJUSTMENT_IN' THEN 'StockVariance' ELSE 'Inventory' END,
 abs(m."quantityDelta")*m."unitCostSnapshot",m.type::text||' '||m."referenceId"
 FROM "InventoryMovement" m LEFT JOIN "Return" r ON m.type='RETURN_IN' AND r.id=m."referenceId"
 WHERE m.type IN ('POS_SALE','RETURN_IN','COD_DISPATCH','ADJUSTMENT_IN','ADJUSTMENT_OUT')
 UNION ALL SELECT 'delivered/'||m.id,o."deliveredAt",'CostOfSales','Transit',-m."quantityDelta"*m."unitCostSnapshot",o."orderNumber"
 FROM "InventoryMovement" m JOIN "CustomerOrder" o ON o.id=m."referenceId" WHERE m.type='COD_DISPATCH' AND o."deliveredAt" IS NOT NULL
 UNION ALL SELECT 'commission/'||id,"createdAt",CASE WHEN amount>0 THEN 'Commission' ELSE 'CommissionDue' END,
 CASE WHEN amount>0 THEN 'CommissionDue' ELSE 'Commission' END,abs(amount),"creatorId" FROM "CreatorCommissionEntry"
 UNION ALL SELECT 'cash/'||id,"operatingDate"::timestamp,CASE WHEN effect='IN' THEN 'Cash' WHEN type='EXPENSE' THEN 'Expense' ELSE 'Suspense' END,
 CASE WHEN effect='IN' THEN 'Suspense' ELSE 'Cash' END,amount,category||' '||reason FROM "CashMovement"
 WHERE type NOT IN ('OPENING_CASH','REFUND_OUT') AND "referenceType" IS DISTINCT FROM 'SUPPLIER_SETTLEMENT'
)
SELECT key,(at_time+interval '345 minutes')::date AS day,debit,credit,round(amount,2) AS amount,memo
FROM raw WHERE round(amount,2)>0 OR amount IS NULL;

CREATE VIEW finance_creator AS
WITH earnings AS (
 SELECT c."creatorId" id,
 sum(c.amount) FILTER (WHERE coalesce(e."availableAt",c."availableAt")>now() AT TIME ZONE 'UTC') pending,
 sum(c.amount) FILTER (WHERE coalesce(e."availableAt",c."availableAt")<=now() AT TIME ZONE 'UTC') matured,
 -sum(c.amount) FILTER (WHERE c."eventType"='REVERSAL') reversed
 FROM "CreatorCommissionEntry" c LEFT JOIN "CreatorCommissionEntry" e ON e."sourceId"=c."originSourceId" AND e."sourceType"=c."sourceType" AND e."eventType"='EARN'
 GROUP BY c."creatorId"
), paid AS (SELECT creator,sum(CASE WHEN debit='CommissionDue' THEN amount ELSE -amount END) settled FROM "BookEntry" WHERE creator IS NOT NULL GROUP BY creator)
SELECT c.id,c.name,c.code,coalesce(e.pending,0) pending,coalesce(e.matured,0) matured,coalesce(e.reversed,0) reversed,coalesce(p.settled,0) settled
FROM "Creator" c LEFT JOIN earnings e ON c.id=e.id LEFT JOIN paid p ON p.creator=c.id;

CREATE VIEW finance_documents AS
SELECT 'POS/'||id source,"receiptNumber" document,"finalizedAt" occurred,total amount FROM "Sale"
UNION ALL SELECT 'COD/'||id,"orderNumber","deliveredAt",total FROM "CustomerOrder" WHERE "deliveredAt" IS NOT NULL
UNION ALL SELECT 'RETURN/'||id,"returnNumber","completedAt","refundAmount" FROM "Return" WHERE kind='REFUND';

CREATE VIEW finance_lines AS
WITH lines AS (
 SELECT s."finalizedAt" occurred,i."productId",s.id ref,'POS_SALE' movement,i.quantity units,
 i."lineTotal"-i."discountAmount" net,coalesce(s."pricingQuoteSnapshot" ? 'offlineSnapshotId',false) provisional
 FROM "Sale" s JOIN "SaleItem" i ON i."saleId"=s.id
 UNION ALL SELECT o."deliveredAt",i."productId",o.id,'COD_DISPATCH',i.quantity,i."lineTotal",false
 FROM "CustomerOrder" o JOIN "CustomerOrderItem" i ON i."customerOrderId"=o.id WHERE o."deliveredAt" IS NOT NULL
 UNION ALL SELECT r."completedAt",i."productId",r."sourceId",CASE WHEN r."sourceType"='SALE' THEN 'POS_SALE' ELSE 'COD_DISPATCH' END,
 -i."restockQuantity",-i."refundAmount",coalesce(s."pricingQuoteSnapshot" ? 'offlineSnapshotId',false)
 FROM "Return" r JOIN "ReturnItem" i ON i."returnId"=r.id LEFT JOIN "Sale" s ON s.id=r."sourceId" AND r."sourceType"='SALE' WHERE r.kind='REFUND'
)
SELECT l.*,CASE WHEN units=0 THEN 0 ELSE units*m."unitCostSnapshot" END cost
FROM lines l LEFT JOIN "InventoryMovement" m ON m."referenceId"=l.ref AND m."productId"=l."productId" AND m.type::text=l.movement;
CREATE INDEX finance_dispatch ON "CustomerOrder"("dispatchedAt");
CREATE INDEX finance_delivered ON "CustomerOrder"("deliveredAt");
CREATE INDEX finance_collected ON "Payment"("collectedAt");
CREATE INDEX finance_cost ON "InventoryMovement"("createdAt",type);
