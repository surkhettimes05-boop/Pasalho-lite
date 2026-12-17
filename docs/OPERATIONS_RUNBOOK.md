# Pasalho Lite V1 — Production Operations Runbook

## 1. Production shape

Use one Pasalho Lite application deployment and one managed PostgreSQL database.

Required production environment:

- `APP_ENV=production`
- `DATABASE_URL`
- `AUTH_SECRET` — unique random value, minimum 48 characters
- `APP_URL` — HTTPS URL
- `SESSION_TTL_HOURS`

Never commit production secrets.

### First production bootstrap

The normal seed command is intentionally blocked in production so it cannot reset a live owner password.

After migrations have been applied to a new empty production database, bootstrap the locked V1 operating data exactly once. This creates the **Central Warehouse**, **Pasalho Store**, and the first **Owner/Admin** in one transaction:

```bash
APP_ENV=production \
DATABASE_URL="..." \
BOOTSTRAP_OWNER_EMAIL="..." \
BOOTSTRAP_OWNER_PASSWORD="..." \
BOOTSTRAP_OWNER_NAME="Pasalho Owner" \
npm run admin:bootstrap-owner
```

The bootstrap refuses to run if an active Owner/Admin already exists. It creates/repairs only the two locked V1 locations and the initial owner; it does not seed fake products, sales or orders. After bootstrap, manage staff only through **Users / Audit**.

### Reset the existing production owner login

If the only active Owner/Admin is locked out, run the guarded reset script from the repository root. It changes that sole active owner's name, email, and password, clears that user's sessions, and writes an audit record. It refuses to run unless the production confirmation is exact, unless there is exactly one active Owner/Admin, or if the requested email is already used by another user. Enter the database URL and new password at the hidden PowerShell prompts; do not save either in a file or share them in chat.

```powershell
function Read-SecretValue($prompt) {
  $secure = Read-Host $prompt -AsSecureString
  return [System.Net.NetworkCredential]::new("", $secure).Password
}

$env:APP_ENV = "production"
$env:PRODUCTION_DATABASE_CONFIRMATION = "pasalho-lite-production"
$env:DATABASE_URL = Read-SecretValue "Paste the direct URL for the Pasalho Lite production branch"
$env:RESET_OWNER_EMAIL = "pramodkc1818@gmail.com"
$env:RESET_OWNER_NAME = "Pramod kc"
$env:RESET_OWNER_PASSWORD = Read-SecretValue "Choose a new password with at least 16 characters"
npm run admin:reset-production-owner
Remove-Item Env:APP_ENV,Env:PRODUCTION_DATABASE_CONFIRMATION,Env:DATABASE_URL,Env:RESET_OWNER_EMAIL,Env:RESET_OWNER_NAME,Env:RESET_OWNER_PASSWORD -ErrorAction SilentlyContinue
```

Use the direct connection string from the Neon `production` branch, not a staging URL. Run this only for a confirmed owner lockout.

## 2. Release sequence

1. Check `/api/ready`, available disk space, PostgreSQL connectivity, the migration role, and `_prisma_migrations` for unfinished entries. Freeze deployment if any check fails.
2. Create an encrypted database backup with a protected key file. Copy both archive and manifest to access-controlled storage separate from the application host.
3. Restore into a newly created, empty, isolated database; compare all 41 table digests and financial aggregates.
4. Apply migrations to that restored copy with the migration role. Run application verification and compare ledgers again.
5. Deploy application code.
6. Run `npm run db:migrate:deploy` against production using the migration role only after the tested backup is retained. Do not run migrations with the restricted runtime role.
7. Check `/api/health`.
8. Check `/api/ready`.
9. Sign in with Owner/Admin.
10. Verify Products, Inventory, POS, Orders, Daily Close and Reports load.

Do not use `prisma db push` in production.

## 3. Backup

Automated managed-PostgreSQL backups must be enabled at the database provider.

Recommended baseline retention for the pilot:

- daily backups: at least 14 days
- retain a pre-release backup before every production migration
- retain an additional manual backup before risky data corrections

A logical backup can be created with a 32-byte random key file. Keep the key outside the repository and outside the backup directory; on Unix use mode 0600, on Windows restrict its ACL to the designated operator. Store an independent, recoverable copy of the key under the owner-controlled recovery procedure. Never put key bytes in an environment variable, log or command argument.

```bash
BACKUP_KEY_FILE="/secure/pasalho.key" BACKUP_DIR="/secure/backups" \
BACKUP_RETENTION_COUNT=14 DATABASE_URL="..." npm run db:backup
```

The command holds a PostgreSQL exported read snapshot while `pg_dump` runs, encrypts the stream with AES-256-GCM, and writes a SHA-256 and keyed manifest. It writes no plaintext dump. The archive and manifest use an atomic temporary-file rename; incomplete `.part` files must be investigated and removed only after a successful replacement. Retention applies only to completed Pasalho archives in the configured directory. Use a `pg_dump` client compatible with the server version. Schedule this command with the existing host scheduler; record each exit status, archive age and free-space trend, and page the operator on a missed or failed backup. **This repository does not install a production schedule.** A 14-copy count is not a time-based recovery guarantee; set schedule and retention from an approved recovery objective.

Backups contain sensitive business/customer data. Store them encrypted and access-controlled.

## 4. Restore test

Never treat a backup as proven until it restores.

Create a separate empty database with an explicit isolated name and non-production `APP_ENV`, then:

```bash
APP_ENV=staging BACKUP_KEY_FILE="/secure/pasalho.key" \
RESTORE_DATABASE_URL="postgresql://.../pasalho_restore_drill" \
RESTORE_ISOLATED_DATABASE_NAME="pasalho_restore_drill" \
npm run db:restore -- /secure/backups/pasalho-....pbackup
```

The restore refuses a nonempty database, an incorrect key, changed manifest, changed checksum or production `APP_ENV`. `pg_restore` uses a single transaction; the command then compares all 41 table counts, row digests and financial totals with the backup snapshot. The archive and `.json` manifest must be stored together. Test a wrong key and corrupted copy in the drill, never against production. Then verify:

- application migrations deploy successfully
- Owner/Admin, warehouse and store exist
- StockBalance totals match source
- inventory ledger records exist
- Payment totals match source
- loyalty projection exists
- DailyClose history exists
- application health/readiness passes

CI performs an encrypted source-vs-restored comparison and a nonempty financial fixture recovery on every PR verification. The latter includes fiscal invoices/tax, append-only audit, CBMS mock outbox and offline records.

Never restore a test into the live production database.

## 5. Incident rule

For an offline cash POS outage, use the provisioning, reconciliation, device
recovery, and rollback instructions in `docs/OFFLINE_POS.md`. Do not close a
day with unresolved local receipts without recording the exception.
Owner/Admin should inspect `/offline-reviews.html` and every terminal before
daily close. A known unresolved receipt blocks close for its original day.
The owner records either an original sale after stock reconciliation or a
physically completed full cash refund with evidence. If a previous close has
already recorded a variance, investigate and document it; settlement does not
rewrite the closed record.

If stock, payment, loyalty or cash correctness is in doubt:

1. stop the affected workflow
2. record exact time, user and operation
3. preserve database/log evidence
4. do not directly overwrite historical rows
5. use supported correction/reversal paths
6. verify ledger/projection reconciliation before resuming

## 6. Daily operations

At minimum each day:

- review low stock
- review open transfers
- review pending/dispatched COD
- record expenses/cash payouts
- complete Daily Close
- investigate non-zero cash variance
- ensure backup system reports healthy

## 7. Monitoring

External uptime monitoring should check:

- `GET /api/health` for database liveness
- `GET /api/ready` for database + required V1 bootstrap data

Alert on repeated 5xx responses or readiness failure.
Also alert on missed backup schedules, nonzero backup/restore exit codes, archive age beyond the approved interval, low disk space, PostgreSQL connection exhaustion and migration failures. `/api/health` and `/api/ready` return 503 when their database checks fail; they do not repair state. Record the first failing check and time, then follow the incident rule.

Application logs are JSON structured where Phase 10 emits security/business-operation logs. Preserve logs with access controls; never add passwords, auth tokens or secrets.

## 8. Rollback

Application rollback:

- redeploy the previous known-good application commit.

Database rollback:

- do not automatically reverse a successful production migration.
- restore only when a migration/data incident is severe and a documented decision has been made.
- prefer forward fixes when data integrity permits.

Always retain the pre-release backup until the release is proven stable.
If deployment stops between code and migration, keep POS writes stopped for affected workflows, return to the prior compatible application commit only if schema compatibility was verified, and otherwise forward-fix from the tested migration copy. If a migration is interrupted, inspect `_prisma_migrations` and database objects before `prisma migrate resolve`; never mark a failed migration applied without reconciling its actual statements. Preserve the encrypted pre-release archive, logs and operator decision. On database outage or storage exhaustion, stop fiscal review capture and financial writes, restore database capacity/connectivity, and reconcile sale, payment, stock, invoice and offline submission IDs before resuming. Restarting the app does not authorize replay of ambiguous payments or CBMS attempts.

## 9. Dependency security overrides

Pasalho Lite pins two transitive dependencies through `package.json#overrides` while remaining on the production-supported Prisma 7 line:

- `deepmerge-ts=8.0.0` — patches GHSA-ggr8-5vv4-36mx.
- `mysql2=3.23.1` — patches the MySQL2 advisories reported against versions `<=3.23.0`.

Pasalho uses PostgreSQL, not MySQL. The mysql2 dependency arrives transitively through Prisma tooling, but it is still overridden rather than ignored.

Removal rule:

1. upgrade to a supported Prisma release whose dependency tree no longer contains the affected versions;
2. remove the override;
3. rerun the full high-severity audit, migrations, tests, backup/restore and canonical E2E gate.

Do not run `npm audit fix --force` blindly: the current audit recommendation proposes a breaking Prisma major-line change.

### Development-tool audit findings

The release gate hard-fails on HIGH/CRITICAL findings in production dependencies with:

`npm audit --omit=dev --audit-level=high`

The full dependency audit is still emitted in CI for visibility. As of October 2026, the Next.js ESLint toolchain resolves through `fast-glob -> micromatch -> braces@3.0.3`, and npm reports the unpatched `braces` recursion advisory. Because this chain is development-only lint tooling and no patched `braces` release exists, it is tracked rather than treated as a production-runtime blocker.

Do not suppress or ignore future runtime findings. Revisit this exception when the upstream Next.js/ESLint dependency chain changes or a patched `braces` release is available.
