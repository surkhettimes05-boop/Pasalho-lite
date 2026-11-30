ALTER TABLE "Customer"
  ADD COLUMN "membershipNumber" INTEGER,
  ADD COLUMN "membershipTier" TEXT,
  ADD COLUMN "membershipStatus" TEXT,
  ADD COLUMN "membershipEnrolledAt" TIMESTAMP(3),
  ADD COLUMN "phoneVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "phoneVerificationMethod" TEXT,
  ADD COLUMN "phoneVerificationNote" TEXT,
  ADD COLUMN "phoneVerifiedByUserId" TEXT,
  ADD COLUMN "creatorId" TEXT;

CREATE SEQUENCE "LiteMembershipNumberSeq" START WITH 1;
CREATE UNIQUE INDEX "Customer_membershipNumber_key" ON "Customer"("membershipNumber");
CREATE INDEX "Customer_creatorId_idx" ON "Customer"("creatorId");
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_membership_valid" CHECK (
  ("membershipNumber" IS NULL AND "membershipTier" IS NULL AND "membershipStatus" IS NULL AND "membershipEnrolledAt" IS NULL)
  OR ("membershipNumber" IS NOT NULL AND "membershipTier" IN ('REGISTERED_MEMBER','FOUNDING_1000')
      AND "membershipStatus" IN ('ACTIVE','SUSPENDED','CANCELLED') AND "membershipEnrolledAt" IS NOT NULL
      AND "phoneVerifiedAt" IS NOT NULL AND "phoneVerifiedByUserId" IS NOT NULL
      AND "phoneVerificationMethod" IN ('IN_PERSON','CALLBACK'))
);

CREATE TABLE "Creator" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Creator_status_check" CHECK ("status" IN ('ACTIVE','PAUSED'))
);
CREATE UNIQUE INDEX "Creator_code_key" ON "Creator"("code");
CREATE UNIQUE INDEX "Creator_phone_key" ON "Creator"("phone");
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "MemberPriceRule" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "productId" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "memberPrice" DECIMAL(12,2) NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT FALSE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MemberPriceRule_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MemberPriceRule_valid" CHECK ("tier" IN ('REGISTERED_MEMBER','FOUNDING_1000') AND "channel" IN ('POS','COD') AND "memberPrice" >= 0 AND "endsAt" > "startsAt")
);
CREATE UNIQUE INDEX "MemberPriceRule_productId_tier_channel_key" ON "MemberPriceRule"("productId","tier","channel");
CREATE INDEX "MemberPriceRule_active_startsAt_endsAt_idx" ON "MemberPriceRule"("active","startsAt","endsAt");

CREATE TABLE "LocalPricingQuote" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "payload" JSONB NOT NULL,
  "saleReference" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "LocalPricingQuote_saleReference_key" ON "LocalPricingQuote"("saleReference");
CREATE INDEX "LocalPricingQuote_expiresAt_idx" ON "LocalPricingQuote"("expiresAt");

CREATE TABLE "CreatorCommissionEntry" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "creatorId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "originSourceId" TEXT,
  "eligibleSpend" DECIMAL(14,2) NOT NULL,
  "ratePercent" DECIMAL(5,2) NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "availableAt" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreatorCommissionEntry_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CreatorCommissionEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CreatorCommissionEntry_valid" CHECK (
    ("eventType" = 'EARN' AND "amount" >= 0 AND "eligibleSpend" >= 0)
    OR ("eventType" = 'REVERSAL' AND "amount" <= 0 AND "eligibleSpend" <= 0)
  )
);
CREATE UNIQUE INDEX "CreatorCommissionEntry_idempotencyKey_key" ON "CreatorCommissionEntry"("idempotencyKey");
CREATE INDEX "CreatorCommissionEntry_creatorId_createdAt_idx" ON "CreatorCommissionEntry"("creatorId","createdAt");
CREATE INDEX "CreatorCommissionEntry_sourceType_sourceId_idx" ON "CreatorCommissionEntry"("sourceType","sourceId");
CREATE INDEX "CreatorCommissionEntry_originSourceId_idx" ON "CreatorCommissionEntry"("originSourceId");

CREATE FUNCTION prevent_creator_commission_change() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Creator commission ledger is immutable';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "CreatorCommissionEntry_immutable" BEFORE UPDATE OR DELETE ON "CreatorCommissionEntry"
  FOR EACH ROW EXECUTE FUNCTION prevent_creator_commission_change();

CREATE FUNCTION prevent_member_creator_reassignment() RETURNS TRIGGER AS $$
BEGIN
  IF OLD."membershipNumber" IS NOT NULL AND OLD."creatorId" IS DISTINCT FROM NEW."creatorId" THEN
    RAISE EXCEPTION 'Member acquisition creator is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Customer_creator_immutable" BEFORE UPDATE ON "Customer"
  FOR EACH ROW EXECUTE FUNCTION prevent_member_creator_reassignment();
