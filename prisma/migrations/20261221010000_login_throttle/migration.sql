CREATE TABLE "LoginThrottle" (
  "id" TEXT PRIMARY KEY CHECK ("id" ~ '^[0-9a-f]{64}$'),
  "attempts" INTEGER NOT NULL CHECK ("attempts" BETWEEN 1 AND 5),
  "reservation" UUID NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "LoginThrottle_expiresAt_idx" ON "LoginThrottle" ("expiresAt");
REVOKE ALL ON TABLE "LoginThrottle" FROM PUBLIC;
