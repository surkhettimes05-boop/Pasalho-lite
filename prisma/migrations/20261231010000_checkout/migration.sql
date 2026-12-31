-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'CARD';

-- AlterTable
ALTER TABLE "SaleItem" ADD COLUMN     "unitSnapshot" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "cardPortion" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "cardRef" TEXT,
ADD COLUMN     "qrRef" TEXT,
ADD COLUMN     "tendered" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "DailyClose" ADD COLUMN     "cardSales" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PaymentAllocation" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reference" TEXT,
    "state" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundAllocation" (
    "returnId" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "RefundAllocation_pkey" PRIMARY KEY ("returnId","allocationId")
);

-- CreateTable
CREATE TABLE "SettlementEvent" (
    "id" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "state" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SettlementEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "minQty" DECIMAL(14,3) NOT NULL,
    "companionId" TEXT,
    "discount" DECIMAL(12,2) NOT NULL,
    "supplierId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentAllocation_state_createdAt_idx" ON "PaymentAllocation"("state", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAllocation_paymentId_method_key" ON "PaymentAllocation"("paymentId", "method");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAllocation_method_reference_key" ON "PaymentAllocation"("method", "reference");

-- CreateIndex
CREATE INDEX "RefundAllocation_allocationId_idx" ON "RefundAllocation"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementEvent_eventKey_key" ON "SettlementEvent"("eventKey");

-- CreateIndex
CREATE INDEX "SettlementEvent_day_result_idx" ON "SettlementEvent"("day", "result");

-- CreateIndex
CREATE INDEX "Offer_productId_active_idx" ON "Offer"("productId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_qrRef_key" ON "Payment"("qrRef");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_cardRef_key" ON "Payment"("cardRef");


ALTER TABLE "Payment" DROP CONSTRAINT split_payment_bounds,
 ADD CHECK (("method"::text='SPLIT' AND "sourceType"='SALE' AND "cashPortion" IS NOT NULL
    AND "cashPortion">=0 AND "cashPortion"<amount AND "cardPortion">=0
    AND "cashPortion"+"cardPortion"<=amount
    AND ("cashPortion">0 OR "cardPortion" BETWEEN 0.01 AND amount-0.01))
    OR ("method"::text<>'SPLIT' AND "cashPortion" IS NULL AND "cardPortion"=0)),
 ADD CHECK ("tendered" IS NULL OR ("method"::text IN ('CASH','SPLIT') AND "tendered">=coalesce("cashPortion",amount)));
ALTER TABLE "PaymentAllocation" ADD FOREIGN KEY ("paymentId") REFERENCES "Payment"(id),
 ADD CHECK (amount>0 AND method IN ('CASH','CARD','QR'));
ALTER TABLE "RefundAllocation" ADD FOREIGN KEY ("returnId") REFERENCES "Return"(id),
 ADD FOREIGN KEY ("allocationId") REFERENCES "PaymentAllocation"(id), ADD CHECK (amount>0);
ALTER TABLE "Offer" ADD FOREIGN KEY ("productId") REFERENCES "Product"(id),
 ADD FOREIGN KEY ("companionId") REFERENCES "Product"(id),
 ADD FOREIGN KEY ("supplierId") REFERENCES "Supplier"(id),
 ADD CHECK (discount>0 AND "minQty">0 AND "startsAt"<"endsAt");
CREATE FUNCTION checkout_legs(p "Payment") RETURNS TABLE(method text,amount numeric,ref text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('CASH',CASE WHEN p.method::text='CASH' THEN p.amount ELSE coalesce(p."cashPortion",0) END,NULL::text),
    ('CARD',CASE WHEN p.method::text='CARD' THEN p.amount ELSE p."cardPortion" END,p."cardRef"),
    ('QR',CASE WHEN p.method::text='QR_NON_CASH' THEN p.amount WHEN p.method::text='SPLIT'
       THEN p.amount-p."cashPortion"-p."cardPortion" ELSE 0 END,p."qrRef")
  ) AS legs(m,a,r) WHERE a>0
$$;
INSERT INTO "PaymentAllocation" (id,"paymentId",method,amount,reference,state,"createdAt")
 SELECT p.id||':'||l.method,p.id,l.method,l.amount,l.ref,
 CASE WHEN l.method='CASH' THEN 'CONFIRMED' ELSE 'LEGACY' END,p."createdAt"
 FROM "Payment" p CROSS JOIN LATERAL checkout_legs(p) l WHERE p."sourceType"='SALE';
CREATE FUNCTION allocate_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."sourceType"='SALE' THEN
  INSERT INTO "PaymentAllocation" (id,"paymentId",method,amount,reference,state,"createdAt")
   SELECT NEW.id||':'||l.method,NEW.id,l.method,l.amount,l.ref,
     CASE WHEN l.method='CASH' THEN 'CONFIRMED' ELSE 'PENDING' END,NEW."createdAt"
   FROM checkout_legs(NEW) l;
  IF (SELECT coalesce(sum(amount),0) FROM "PaymentAllocation" WHERE "paymentId"=NEW.id)<>NEW.amount
    THEN RAISE EXCEPTION 'Tender mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER allocate_checkout AFTER INSERT ON "Payment" FOR EACH ROW EXECUTE FUNCTION allocate_checkout();
CREATE TRIGGER lock_tender BEFORE UPDATE OF "cardPortion","tendered","qrRef","cardRef" ON "Payment" FOR EACH ROW EXECUTE FUNCTION protect_split_amount();
CREATE TRIGGER lock_leg BEFORE UPDATE OF id,"paymentId",method,amount,reference,"createdAt" OR DELETE ON "PaymentAllocation" FOR EACH ROW EXECUTE FUNCTION protect_split_amount();
CREATE TRIGGER lock_refund BEFORE UPDATE OR DELETE ON "RefundAllocation" FOR EACH ROW EXECUTE FUNCTION protect_split_amount();
INSERT INTO "RefundAllocation" ("returnId","allocationId",amount)
 SELECT r.id,a.id,x.value FROM "Return" r JOIN "Payment" p ON p."sourceType"='SALE' AND p."sourceId"=r."sourceId"
 JOIN "PaymentAllocation" a ON a."paymentId"=p.id
 CROSS JOIN LATERAL (SELECT CASE WHEN p.method::text<>'SPLIT' THEN r."refundAmount"
 WHEN a.method='CASH' THEN r."cashPortion" ELSE r."refundAmount"-r."cashPortion" END AS value) x
 WHERE r."sourceType"='SALE' AND x.value>0;
