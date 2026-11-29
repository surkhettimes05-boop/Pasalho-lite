# One-store launch readiness — 2026-11-29

Decision: **BLOCKED for live customer payments**. This report covers the
`feature/standalone-supermarket-pos` checkout. It is not deployment approval.

## Verified software evidence

| Gate | Result | Evidence |
| --- | --- | --- |
| Ordinary POS Modern Trade pricing | VERIFIED PASS in isolated tests | POS quote creation and validation now call Modern Trade. Local Lite quote functions were removed. `tests/phase4-pos.integration.test.ts` and `tests/lite-local-pos.integration.test.ts` cover member snapshots, outage, mismatch, expiry, replay, payment and stock effects with a pricing-service mock. |
| Production pricing configuration | VERIFIED PASS in validation tests | Production rejects missing Modern Trade URL, token or store reference, and rejects non-HTTPS service URLs. |
| Offline price source | PARTIAL | Production and staging provisioning use the Modern Trade regular catalog; only the D-026 `APP_ENV=test` pilot uses Lite prices. The real service catalog and store approval have not been exercised. |
| Full isolated suite | VERIFIED PASS | `NODE_OPTIONS=--trace-deprecation npm run test:isolated`: 28 files, 152 tests, no PostgreSQL concurrent-query deprecation output. |
| Synthetic operating-day flow | VERIFIED PASS in isolation | `npm run release:e2e` uses a generated local PostgreSQL database and Modern Trade test double. Receiving, transfer, cash and QR POS, COD delivery, cash return and retry, expense, close, inventory and loyalty reconciliation passed: warehouse 80, store 15, loyalty 1, expected/actual cash NPR 1,900, variance zero. This is not an observed store shift. |
| Catalog capacity | VERIFIED PASS in isolation | `NODE_OPTIONS=--trace-deprecation npm run test:catalog-capacity`: 3,000 product import, 10,000 product POS catalog, barcode/name search and quoted checkout passed. The import required a 30-second interactive transaction timeout; measured import was about 7 seconds. |
| PostgreSQL backup and restore | VERIFIED PASS in isolation | `npm run test:restore:isolated`: the expanded synthetic day was backed up and restored into another disposable local database; 19 table counts and stock, payment, refund, loyalty and close totals matched; restored migrations had no pending changes. |
| Schema, typecheck, build, dependency audit | VERIFIED PASS | `npm run prisma:validate`, `npm run typecheck`, `npm run build`, and `npm audit --omit=dev --audit-level=high` passed. |
| Lint | VERIFIED PASS with warnings | `npm run lint` had zero errors and two unrelated unused-variable warnings. |

## Required external release proof

| Gate | Result | Required next evidence |
| --- | --- | --- |
| Real Modern Trade service | PARTIAL | The configured backend returned 200 for liveness and readiness after an initial 20-second readiness timeout; an unauthenticated catalog request returned the expected 401. Staging POS guest/member/suspended quote, service outage, COD quote, exact SKU/regular-price reconciliation and a real signed quote replay test remain untested. The initial timeout also requires checking the POS client's 5-second request limit under cold-start conditions. |
| Store counter hardware | BLOCKED | The owner confirmed the actual counter PC has not been acquired. After acquisition, test its USB scanner, thermal printer, offline sale, restart, sync, conflict resolution, installer update and rollback. Record device models and results using `docs/HARDWARE_VALIDATION.md` and `desktop/README.md`. |
| Desktop distribution | PARTIAL | The current portable executable is unsigned. Build and verify an artifact from the exact approved commit, then complete signing and installed-update preservation tests before store installation. |
| Terminal loss recovery | NOT TESTED | Export encrypted SQLite backup to an independent physical medium and restore pending signed receipts on a spare or clean store device. Automated ledger tests alone do not prove this. |
| Production PostgreSQL recovery | NOT TESTED | Enable provider backups and retention, then restore an actual production or staging export into a separate database and compare records. The local test above is not production evidence. |
| Production deployment | PARTIAL | An existing Vercel `pasalho-lite` production deployment is READY, and `https://pasalho-lite.vercel.app/api/health` and `/api/ready` returned 200 with database, store, warehouse and owner checks. Production environment keys for PostgreSQL, auth and Modern Trade are present; their values and rotation were not audited. The production deployment is at commit `236e6303`, before the POS pricing fix at `349dfe3`. Verify production migrations, staff access, monitoring, database backup policy and real quote traffic before promoting the fix. The Vercel project reports Node 24 while the package declares Node 22; align or explicitly certify the runtime. |
| Prisma Preview dependency | PARTIAL | Prisma 7.10.0 still uses `relationJoins` Preview. The traced isolated suite passed, but the production query plan and future upgrade remain release risks; retain the flag until the D-025 stable replacement is tested. |
| Full store operating-day rehearsal | NOT TESTED | On the actual store setup, run receiving, transfer, cash and QR POS, identified loyalty, COD, return/refund, expense, close, ledger reconciliation and post-close backup. Record the owner sign-off. |

The current source tree has untracked `scripts/pilot-demo-acceptance.ts` and
`scripts/pilot-demo-setup.ts` that predate this work. They were preserved and
were not run against the acceptance database. No production or store business
records were changed by these checks.
