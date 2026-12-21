-- Stage 3F: additive synthetic transmission evidence. No historical fiscal row is changed.
CREATE TYPE "CbmsReviewStatus" AS ENUM ('PENDING', 'IN_FLIGHT', 'RETRY_WAIT', 'ACKNOWLEDGED', 'REJECTED', 'UNRESOLVED');

CREATE TABLE "CbmsReviewOutbox" (
  "id" TEXT PRIMARY KEY,
  "invoiceId" TEXT NOT NULL UNIQUE,
  "documentSha256" TEXT NOT NULL,
  "status" "CbmsReviewStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "lastOutcome" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CbmsReviewOutbox_invoice_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FiscalInvoice"("id") ON DELETE RESTRICT,
  CONSTRAINT "CbmsReviewOutbox_valid" CHECK ("documentSha256" ~ '^[a-f0-9]{64}$' AND "attemptCount" >= 0
    AND (("status" = 'IN_FLIGHT' AND "claimToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)
      OR ("status" <> 'IN_FLIGHT' AND "claimToken" IS NULL AND "leaseUntil" IS NULL)))
);
CREATE INDEX "CbmsReviewOutbox_status_nextAttemptAt_idx" ON "CbmsReviewOutbox"("status", "nextAttemptAt");

CREATE TABLE "CbmsReviewAttempt" (
  "id" TEXT PRIMARY KEY,
  "outboxId" TEXT NOT NULL,
  "attemptNumber" INTEGER NOT NULL,
  "event" TEXT NOT NULL,
  "outcome" TEXT,
  "httpStatus" INTEGER,
  "responseCode" TEXT,
  "evidenceSha256" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CbmsReviewAttempt_outbox_fkey" FOREIGN KEY ("outboxId") REFERENCES "CbmsReviewOutbox"("id") ON DELETE RESTRICT,
  CONSTRAINT "CbmsReviewAttempt_valid" CHECK ("attemptNumber" > 0
    AND "event" IN ('STARTED', 'RESULT', 'LATE_RESULT')
    AND ("evidenceSha256" IS NULL OR "evidenceSha256" ~ '^[a-f0-9]{64}$')
    AND ("responseCode" IS NULL OR length("responseCode") <= 40)),
  CONSTRAINT "CbmsReviewAttempt_outboxId_attemptNumber_event_key" UNIQUE ("outboxId", "attemptNumber", "event")
);
CREATE INDEX "CbmsReviewAttempt_outboxId_createdAt_idx" ON "CbmsReviewAttempt"("outboxId", "createdAt");

CREATE TABLE "CbmsReviewEvent" (
  "id" TEXT PRIMARY KEY,
  "outboxId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CbmsReviewEvent_outbox_fkey" FOREIGN KEY ("outboxId") REFERENCES "CbmsReviewOutbox"("id") ON DELETE RESTRICT,
  CONSTRAINT "CbmsReviewEvent_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "CbmsReviewEvent_reason_valid" CHECK (length(btrim("reason")) BETWEEN 3 AND 500)
);
CREATE INDEX "CbmsReviewEvent_outboxId_createdAt_idx" ON "CbmsReviewEvent"("outboxId", "createdAt");

CREATE FUNCTION "cbms_review_outbox_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'CBMS review outbox cannot be deleted';
  END IF;
  IF NEW."invoiceId" <> OLD."invoiceId" OR NEW."documentSha256" <> OLD."documentSha256"
     OR NEW."id" <> OLD."id" OR NEW."createdAt" <> OLD."createdAt"
     OR NEW."attemptCount" < OLD."attemptCount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'CBMS review outbox identity and attempt history are immutable';
  END IF;
  IF OLD."status" IN ('ACKNOWLEDGED', 'REJECTED', 'UNRESOLVED') OR
     NOT ((OLD."status" IN ('PENDING', 'RETRY_WAIT') AND NEW."status" = 'IN_FLIGHT'
           AND NEW."attemptCount" = OLD."attemptCount" + 1)
       OR (OLD."status" = 'IN_FLIGHT' AND NEW."status" IN ('ACKNOWLEDGED', 'REJECTED', 'RETRY_WAIT', 'UNRESOLVED')
           AND NEW."attemptCount" = OLD."attemptCount")) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid CBMS review transmission state transition';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CbmsReviewOutbox_guard" BEFORE UPDATE OR DELETE ON "CbmsReviewOutbox"
FOR EACH ROW EXECUTE FUNCTION "cbms_review_outbox_guard"();
CREATE TRIGGER "CbmsReviewOutbox_no_truncate" BEFORE TRUNCATE ON "CbmsReviewOutbox"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "CbmsReviewAttempt_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "CbmsReviewAttempt"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();
CREATE TRIGGER "CbmsReviewEvent_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "CbmsReviewEvent"
FOR EACH STATEMENT EXECUTE FUNCTION "fiscal_review_reject_mutation"();

REVOKE ALL ON "CbmsReviewOutbox", "CbmsReviewAttempt", "CbmsReviewEvent" FROM PUBLIC;
