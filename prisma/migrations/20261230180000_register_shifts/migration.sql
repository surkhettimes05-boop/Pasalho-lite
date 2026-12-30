CREATE TABLE "CashierShift" (
 id text PRIMARY KEY, "storeId" text NOT NULL REFERENCES "Location"(id),
 register text NOT NULL, day date NOT NULL, "cashierId" text NOT NULL REFERENCES "User"(id),
 "startedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 opening numeric(14,2) NOT NULL CHECK(opening>=0), baseline numeric(14,2) NOT NULL,
 "endedAt" timestamp(3), counted numeric(14,2), expected numeric(14,2), pieces jsonb, reason text,
 "approvedBy" text REFERENCES "User"(id), "approvedAt" timestamp(3),
 CHECK (("approvedAt" IS NULL)=("approvedBy" IS NULL)),
 CHECK ("approvedAt" IS NULL OR "endedAt" IS NOT NULL),
 CHECK ("endedAt" IS NULL OR (counted IS NOT NULL AND expected IS NOT NULL AND pieces IS NOT NULL AND (counted=expected OR reason IS NOT NULL)))
);
CREATE INDEX "CashierShift_storeId_day_startedAt_idx" ON "CashierShift" ("storeId",day,"startedAt");
CREATE UNIQUE INDEX one_unsettled_drawer ON "CashierShift" ("storeId") WHERE "approvedAt" IS NULL;
-- Fail the upgrade if the owner has not reconciled and retired extra terminals.
CREATE UNIQUE INDEX one_active_offline_terminal ON "OfflineTerminal" ("storeLocationId") WHERE "revokedAt" IS NULL;
