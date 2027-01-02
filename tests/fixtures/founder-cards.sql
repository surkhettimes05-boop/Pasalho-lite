-- Run only on an empty disposable PostgreSQL cluster.
BEGIN;
CREATE TEMP TABLE sentinel_test(id int);
CREATE TABLE "Customer" (id text primary key,"membershipNumber" int unique,"membershipTier" text,"membershipStatus" text,"phoneVerifiedAt" timestamp,active boolean,"phoneNormalized" text);
INSERT INTO "Customer" VALUES ('x',2201,'FOUNDING_1000','ACTIVE',now(),true,'test'),('y',2202,'FOUNDING_1000','ACTIVE',now(),true,'test2'),('z',2203,'FOUNDING_1000','ACTIVE',NULL,true,'test3');
\ir ../../prisma/migrations/20270102090000_founder_cards/migration.sql
DO $$
DECLARE i integer;
BEGIN
 IF (SELECT count(*) FROM "FounderNumberHold")<>76 THEN RAISE EXCEPTION 'hold count';END IF;
 FOR i IN SELECT slot FROM "FounderNumberHold" LOOP
   BEGIN UPDATE "Customer" SET "foundingSlot"=i WHERE id='x';
    RAISE EXCEPTION 'Hold failed';
   EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Unverified or reserved founder slot' THEN RAISE; END IF; END;
 END LOOP;
 BEGIN UPDATE "Customer" SET "foundingSlot"=75 WHERE id='z'; RAISE EXCEPTION 'Unverified';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Unverified or reserved founder slot' THEN RAISE; END IF; END;
 UPDATE "Customer" SET "foundingSlot"=75 WHERE id='x';
 BEGIN UPDATE "Customer" SET "foundingSlot"=75 WHERE id='y'; RAISE EXCEPTION 'Duplicate slot';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 UPDATE "Customer" SET "foundingSlot"=1000 WHERE id='y';
 INSERT INTO "FounderCardKey"("customerId","tokenHash") VALUES('x',repeat('a',64));
 BEGIN INSERT INTO "FounderCardKey"("customerId","tokenHash") VALUES('x',repeat('b',64)); RAISE EXCEPTION 'Duplicate QR';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 UPDATE "Customer" SET "membershipStatus"='SUSPENDED' WHERE id='x';
 IF EXISTS(SELECT FROM "FounderCardKey") THEN RAISE EXCEPTION 'Still active';END IF;
 UPDATE "Customer" SET "membershipStatus"='ACTIVE' WHERE id='x';
 INSERT INTO "FounderCardKey"("customerId","tokenHash") VALUES('x',repeat('c',64));
 UPDATE "Customer" SET "phoneNormalized"='test4' WHERE id='x';
 IF EXISTS(SELECT FROM "FounderCardKey") THEN RAISE EXCEPTION 'Old phone';END IF;
 BEGIN UPDATE "Customer" SET "foundingSlot"=76 WHERE id='x'; RAISE EXCEPTION 'Reassigned';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Permanent founder assignment' THEN RAISE; END IF; END;
END $$;
ROLLBACK;
