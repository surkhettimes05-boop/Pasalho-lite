-- Attach the independently verified founding slot to the existing Lite membership.
-- No membership creation, automatic assignment, backfill or change to member pricing.
ALTER TABLE "Customer" ADD COLUMN "foundingSlot" integer,
 ADD CONSTRAINT "Customer_foundingSlot_check" CHECK ("foundingSlot" BETWEEN 1 AND 1000),
 ADD CONSTRAINT "Customer_foundingSlot_key" UNIQUE ("foundingSlot");
CREATE TABLE "FounderNumberHold" (
 slot integer PRIMARY KEY CHECK (slot BETWEEN 1 AND 1000),
 "approvedCustomerId" text UNIQUE REFERENCES "Customer"(id) ON DELETE RESTRICT
);
INSERT INTO "FounderNumberHold"(slot) SELECT generate_series(1,74);
INSERT INTO "FounderNumberHold"(slot) VALUES (555),(777);
CREATE TABLE "FounderCardKey" (
 "customerId" text PRIMARY KEY REFERENCES "Customer"(id) ON DELETE RESTRICT,
 "tokenHash" text UNIQUE NOT NULL CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
 "issuedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION guard_founder_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
   IF OLD."foundingSlot" IS NOT NULL THEN RAISE EXCEPTION 'Permanent founder assignment'; END IF;
   RETURN OLD;
 END IF;
 IF TG_OP = 'UPDATE' AND OLD."foundingSlot" IS NOT NULL THEN
   IF OLD."foundingSlot" IS DISTINCT FROM NEW."foundingSlot" OR OLD."membershipNumber" IS DISTINCT FROM NEW."membershipNumber" THEN
     RAISE EXCEPTION 'Permanent founder assignment';
   END IF;
   IF NOT NEW.active OR NEW."membershipStatus" IS DISTINCT FROM 'ACTIVE'
     OR NEW."membershipTier" IS DISTINCT FROM 'FOUNDING_1000' OR NEW."phoneVerifiedAt" IS NULL
     OR OLD."phoneNormalized" IS DISTINCT FROM NEW."phoneNormalized" THEN
     DELETE FROM "FounderCardKey" WHERE "customerId"=OLD.id;
   END IF;
   RETURN NEW;
 END IF;
 IF NEW."foundingSlot" IS NOT NULL THEN
   IF NOT NEW.active OR NEW."membershipStatus" IS DISTINCT FROM 'ACTIVE'
     OR NEW."membershipTier" IS DISTINCT FROM 'FOUNDING_1000' OR NEW."membershipNumber" IS NULL OR NEW."phoneVerifiedAt" IS NULL
     OR EXISTS (SELECT 1 FROM "FounderNumberHold" WHERE slot=NEW."foundingSlot" AND "approvedCustomerId" IS DISTINCT FROM NEW.id)
     THEN RAISE EXCEPTION 'Unverified or reserved founder slot'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER founder_slot_guard BEFORE INSERT OR UPDATE OR DELETE ON "Customer" FOR EACH ROW EXECUTE FUNCTION guard_founder_slot();
