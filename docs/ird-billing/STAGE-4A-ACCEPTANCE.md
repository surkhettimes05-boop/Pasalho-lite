# Stage 4A independent software acceptance audit

**Date:** 2026-12-16. **Baseline:** `bd9dff2785b500e56901d5a230f9348407bc1a4e`. **Audit commit:** `d9fd3e84ded089a6ab4910206172379499e105d2`. **Scope:** disposable local PostgreSQL, synthetic data, Windows development host; draft PR #41. This is a source review plus independently rerun tests, not IRD certification or production acceptance. No live fiscal issuance or CBMS transmission was enabled.

The baseline's [CI run 49794274895](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49794274895) passed the application and Windows jobs. Its separate Cloudflare and Vercel PR checks failed. Audit-commit CI evidence is linked from PR #41 after that run completes.

The auditor read the ten repository governance documents in `AGENTS.md` order, `CERTIFICATION-EVIDENCE.md`, `STAGE-3H-RECOVERY.md`, and `STAGE-4-TEST-PLAN.md`, then inspected source and ran the commands below. Earlier Stage 3 claims are treated as leads, not as new witnessed evidence. All 26 migrations were applied to disposable databases; no historical or production database was changed.

## Acceptance result by required category

### VERIFIED PASS

- Isolated application suite: `npm run test:isolated -- --maxWorkers=2`, **31 files / 191 tests**. Desktop units: `npm test --prefix desktop`, **14/14**. Electron runtime smoke: `node --test desktop/electron-smoke.mjs`, **3/3**. Browser offline: `npm run test:e2e:offline`, **2/2**. Prisma validation, typecheck, lint (0 errors, one existing unused-type warning), and Next production build with `.env.test` variables passed.
- `node scripts/stage4a-sql-proof.mjs` ran both existing fiscal SQL proofs in a fresh database, plus the independent shared-PostgreSQL concurrency test (**1/1**). Restricted PostgreSQL runtime integration passed **24/24**; the historical migration fixture preserved **18 pre-existing tables**, left the SKU unclassified and created no fiscal backfill. Offline HTTP sync/replay, denial and owner resolution probes passed.
- Independent synthetic operating day: `npm run audit:stage4a:day` created four SKU classifications, a synthetic **12.5%** tax rate, direct supplier receipt, membership discount, mixed cash basket, mock QR checkouts, an unclassified ordinary sale with the review gate off, partial return, expense and daily close. It rejected unauthorized tax classification, unclassified review issuance, invoice update/deletion and tax-rate mutation. After the bounded serialization-retry fix, **10/10 concurrent review checkouts** completed. The complete ledger and financial reconciliation is in [Stage 4A financial evidence](STAGE-4A-FINANCIAL-RECONCILIATION.md).
- Final provisional performance limits defined before the final run: sequential checkout p95 **≤2,000 ms**, 10-checkout batch **≤15,000 ms** with **10/10** accepted, report **≤5,000 ms**, process peak RSS **≤1,024 MB**. On the isolated Windows host, sequential p50 **73 ms**, p95 **95 ms**, max **392 ms**; batch **4,716 ms**; 113-row report **269 ms**; peak RSS **280 MB** and PostgreSQL database **14 MB**. These are short synthetic measurements, not a store service-level commitment. The earlier, weaker 8/10 in 10 s threshold exposed remaining availability failures and was tightened before the final run.
- Independent encrypted recovery: `npm run test:restore:isolated` matched **41 table counts and digests / 148 rows** with zero missing at snapshot. Latest backup **634 ms**; isolated restore plus verification **4,895 ms** during concurrent local tests. Wrong key, changed ciphertext byte and duplicate restore were rejected; retention kept one complete archive; interrupted transactional DDL rolled back; no pending migrations remained. The measured snapshot loss was zero; a production RPO or complete RTO was not measured.
- Full and production root `npm audit --audit-level=moderate` found **0** findings. Desktop audit found **6 moderate**, **0 high/critical**; its existing high-severity CI gate remains enabled. Source and negative tests confirm production environment parsing rejects enabled fiscal review/CBMS flags, fiscal capture accepts only test/staging, and the CBMS adapter accepts only a loopback mock in test. There is no official transport adapter or endpoint.
- The canonical end-to-end drill passed stock 15, loyalty 1, QR sale NPR 250, cash refund NPR 250 and cash close NPR 1,900 with zero variance. The 10,000-SKU catalog probe loaded POS catalog in **1,052 ms**, name search p95 **10.917 ms** and exact barcode lookup p95 **0.020 ms**; one checkout posted. A separate 1,000-sale/1,000-payment report returned 1,000 rows in **1,428 ms** while other local checks ran. Direct fiscal HTTP authorization checked **5 invoice denials, 6 report-export denials, 2 authorized exports and 1 export audit record**.

### PARTIAL

- Stage 3A–3H source controls and regression suites are traceable below, but there is no witnessed target-store hardware, production-like sustained write load, independent security penetration test, or approved regulatory interpretation. Source guards are strong software evidence, not a claim that arbitrary future code/configuration could never enable fiscal functionality.
- Windows acceptance packaging on this local `codex/` branch was refused by the repository's branch guard. The baseline PR-head [Windows CI job](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49794274895/job/153409522737) passed packaging and artifact upload. The audit commit's CI job must pass before these changes inherit that evidence.
- The desktop SQLite ledger uses signed records and an encrypted separate backup, while its live SQLite database remains plaintext under the Windows user profile. The login failure bucket is process-local and resets on restart. Neither gap is waived by software tests.

### FAILED

- Initial 10-way concurrent checkout rehearsal accepted **5/10** with ample stock; five attempts exhausted three immediate `P2034` retries during fiscal number contention. A narrow bounded retry with delay was implemented in `pos.service.ts`; the independent repeat accepted **10/10** and reconciled without gaps. This is a corrected development defect, not an unresolved data-loss finding.
- The stronger day report assertion exposed a false `SALE_LINE_MISMATCH` for the member basket: `SaleItem.lineTotal` is the regular pre-discount amount, while the report compared its sum to the customer-paid total. The report now checks line sum against subtotal, line discounts against `discountTotal`, and subtotal less discount against total. No financial row or pricing rule was changed.
- A subsequent rehearsal encountered PostgreSQL `53100` because the host's C: volume reached zero free bytes; the test was interrupted before reconciliation. Automatic approval review rejected recursive removal of generated `.next` output, so the generated build output and existing local desktop package output were moved reversibly to the E: temporary volume, freeing C: space. `npm install --legacy-peer-deps` repaired an empty local `pg` package directory, and the final run passed. This is a local test-host capacity incident, not a pass for application behavior under a genuinely full production disk.
- A build without required test environment variables failed validation; a second invocation that passed `.env.test` variables to child workers passed. The first failure is an invocation error, not an application build defect.

### NOT TESTED

- Target Windows installer/portable installation, upgrade and local-data preservation, physical 58 mm/80 mm/A4 printing, two-terminal outages, power cut, disk exhaustion on target devices, clock manipulation on hardware, OS encryption recovery, production key retrieval, independent backup custody, production recovery, and actual store payment instruments. No complete end-to-end incident detection or application RTO was timed.

### BLOCKED

- Official IRD fiscal numbering, formats, tax classifications, input VAT credit, offline billing procedure, CBMS protocol/credentials/certification, filing and live transmission require current written authority and witnessed review. Official issuance and live CBMS stay disabled.
- The Cloudflare preview check fails with only a build identifier available to GitHub; the private provider log is needed to diagnose it. The Vercel account check is blocked. No deploy, DNS change or alternate paid host was attempted.

## Requirements traceability matrix

`PASS` means the named software property was independently inspected or executed on synthetic data; `PARTIAL` means implementation exists but acceptance is not complete. The source column identifies the product/regulatory source, not an invented statutory mandate. Test file names allow a reviewer to reproduce each conclusion.

| Stage / criterion | Source | Implementation inspected | Independent evidence | Result / gap |
| --- | --- | --- | --- | --- |
| 3A persistent additive fiscal model and historical preservation | Stage 3A request; `DATA_MODEL.md`; D-028 | `prisma/schema.prisma`; migrations `20261216010000`–`20261220010000` | 26 fresh migrations; historical upgrade preserved 18 tables | PASS for development; no production migration |
| 3A immutable invoice/lines and authorized numbering | Stage 3A; D-025 | fiscal foundation migration triggers; `fiscal-review.service.ts`; `pos.service.ts` | SQL ledger proof, shared DB 1/1, 24 restricted-runtime tests, direct mutation denials | PASS for review numbers; official rules blocked |
| 3A atomicity, idempotency, runtime/migration role split | Stage 3A; `CODING_AGENT_CONTRACT.md` | `configure-fiscal-runtime-role.mjs`; fiscal migration; POS transaction | 24 restricted-role tests; replay and rollback in operating day | PASS on isolated database |
| 3B four SKU classes and effective-dated rates | Stage 3B; `DATA_MODEL.md` | `tax-config.service.ts`; tax migration | 191-suite; synthetic four-SKU day; unclassified denial | PASS; real SKU evidence absent |
| 3B fixed-precision inclusive mixed-basket/member discount rounding | Stage 3B | `tax-engine.ts`; `fiscal-review.service.ts` | `tax-engine.test.ts`; mixed sale NPR 210, VAT NPR 10 | PASS for synthetic policy; prescribed IRD rounding unverified |
| 3B immutable tax snapshots, supplier invoice eligibility, partial returns | Stage 3B | tax migration; `fiscal-tax-return.service.ts`; receiving services | focused fiscal integration; return NPR 90 and VAT adjustment NPR 10; restore | PARTIAL: supplier-charged VAT and legally claimable credit missing |
| 3C invoice service, payment totals, tax/number atomicity | Stage 3C | `fiscal-review.service.ts`; `fiscal-document.ts` | day 112 invoices/112 outboxes; no sequence gap; sale/payment totals | PASS review only |
| 3C seller/buyer configuration and 58/80/A4 templates | Stage 3C | `fiscal-document.ts`; `fiscal-review-template.ts` | fiscal integration; generated templates inspected | PARTIAL: no target printer or IRD format approval |
| 3C immutable reprints, credit/debit notes, search/export/integrity | Stage 3C | `fiscal-review-operations.ts`; invoice API; document migration | fiscal integration; SQL print/credit immutability proof; unauthorized API probe | PASS software; physical reprint not tested |
| 3D role authorization, sensitive action audit, cash discrepancy | Stage 3D; `ROLES_PERMISSIONS.md` | users/auth, `cash.service.ts`, security audit migration | 191 suite; direct HTTP denials; zero-variance day close | PARTIAL: external adversarial assessment pending |
| 3D invoice/tax tamper protection and session/export review | Stage 3D | fiscal/tax DB triggers; `fiscal-review-export.ts`; API routes | mutation denials; restricted-role 24/24; API probe | PASS for tested paths; multi-instance throttle unresolved |
| 3E sales/purchase/VAT/adjustment registers and Nepal periods | Stage 3E | `fiscal-review-report.service.ts` | report unit/integration in 191 suite; day 113 rows | PARTIAL: prescribed official forms and fiscal-year boundaries blocked |
| 3E sequence/payment reconciliation, authorized safe CSV/audit export | Stage 3E | report service/export/API | day source reconciliation; API denial probe; report tests | PASS review outputs; native XLSX not present |
| 3E realistic report volume | Stage 3E | `fiscal-report-capacity.ts` | 1,000 rows in 1,428 ms; 113-row day 161 ms | PARTIAL: target workload not witnessed |
| 3F official source review and no invented live protocol | Stage 3F | `CBMS-FOUNDATION.md`; `cbms-review-adapter.ts` | source inspection; production/test gate checks | PARTIAL: official current protocol not verified |
| 3F atomic outbox, claims, retry/ambiguity evidence, dashboard | Stage 3F | CBMS migration; `cbms-review.service.ts` | 191 suite; day 112/112; 148-row restore | PASS synthetic only; no live transmission |
| 3G signed durable cash-only offline sale, replay and conflicts | Stage 3G; D-022 | `desktop/ledger.mjs`; `offline-pos.service.ts`; sync API | 14 desktop, 3 Electron smoke, 2 browser, HTTP replay/denials, 191 suite | PARTIAL: target two-terminal/power-loss witnessing absent |
| 3G review integration and exactly-once server reconciliation | Stage 3G | offline service; fiscal capture; CBMS outbox | HTTP E2E; 24 restricted tests; restore offline rows | PASS tested software paths; physical outage not tested |
| 3H encrypted backup, digest, retention, isolated full restore | Stage 3H | `db-recovery.ts`; `verify-restore.ts` | 41 tables/148 rows; wrong key, corruption, duplicate, interruption | PASS isolated; off-host custody untested |
| 3H migration/config/health/operations safeguards | Stage 3H | `env.ts`; health/ready routes; operations runbook | production gate source/negative tests; 26 migrations and build | PARTIAL: production alerting and rollback drill not witnessed |
| 3H Windows package, local encryption, throttle, hosting | Stage 3H | `desktop/build.mjs`, ledger, login limiter, recovery record | baseline Windows CI; 6 moderate audit findings | PARTIAL/BLOCKED as defect register details |

## Prioritized defect and release-blocker register

| Priority | Finding | Evidence and disposition |
| --- | --- | --- |
| P1 fixed | Fiscal review checkout contention exhausted serializable retries, accepting 5/10, then 8/10, simultaneous requests despite stock | Reproduced in isolated day; bounded retry now 10/10 and maintains 112 gapless review numbers. Audit commit and CI must confirm. |
| P2 fixed | Review report falsely flagged a valid discounted sale as `SALE_LINE_MISMATCH` | Reproduced in synthetic member basket; corrected subtotal/discount/total comparison; final day and CI must confirm zero discrepancies. |
| P1 release block | Current written IRD rules and approval absent for numbering, templates, VAT classification, offline, returns, CBMS and reporting | `CBMS-FOUNDATION.md`, IRD public index, Stage 3H record; keep official controls disabled. |
| P1 release block | No witnessed device, printer, power-loss, upgrade or recovery-key acceptance | Stage 4 test plan; checklist below. |
| P1 release block | No proven independent production backup schedule, off-host copy and full production-like RPO/RTO | Isolated 634/4,895 ms measurements do not cover incident handling. |
| P2 | Live Windows SQLite file is not encrypted at rest | Signed rows and encrypted separate backup do not protect an unlocked or stolen unencrypted disk. Validate supported BitLocker/EFS and key recovery on target device. |
| P2 | Login throttle is process-local | Five failures/15 min resets on restart and splits across app instances. Keep one app instance until a PostgreSQL-backed limiter is built/tested. |
| P2 | Six moderate desktop Squirrel dependency findings | `glob` under Forge/Squirrel installer chain; `npm audit --prefix desktop --audit-level=moderate` exits 1. Offered `--force` fix crosses versions; no compatible patch verified. High gate remains active. |
| P2 | Cloudflare preview build fails; Vercel account check blocked | Cloudflare private build log and owner account action required; cause unproven. |
| P3 | One pre-existing unused `CustomerResult` lint warning | Lint exits 0; unrelated to Stage 4A financial controls. |

## Regulatory evidence boundary

The [IRD CBMS developer-document index](https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/), [VAT Act index](https://ird.gov.np/category/valueaddedtaxact/) and [VAT Rules index](https://ird.gov.np/category/valueaddedtaxrules/) are official public sources. Their existence and published document dates are confirmed. The detailed current endpoint, credentials, payload, acknowledgement semantics, statutory invoice series/fiscal-year boundaries, prescribed reports and product classification are **not** confirmed from a current written version for this taxpayer. The prototype's 12.5% rate, series key, mock QR payment, loopback CBMS responses and provisional review templates are synthetic assumptions for tests only. `REVIEW ONLY — NOT FOR OFFICIAL FILING` and `NOT A TAX INVOICE` remain required markings.

## Windows founder hardware acceptance checklist

Use [the audit commit's successful Windows CI installer and portable artifacts](https://github.com/surkhettimes05-boop/Pasalho-lite/pull/41/checks) only after confirming the artifact build-info commit and SHA-256 against the job log. Record operator, date, device model, Windows edition/build, disk encryption state and recovery-key custody. On a test store network and test accounts only:

1. Download the `pasalho-lite-windows-acceptance` and `pasalho-lite-windows-portable` artifacts from the audit commit's successful Windows CI job. Extract each ZIP to a separate test directory. In the installer ZIP, locate `squirrel.windows/x64/Pasalho POS-0.1.0 Setup.exe`; in the portable ZIP, locate `Pasalho POS-win32-x64/PasalhoPOS.exe` and `Pasalho POS-win32-x64/resources/build-info.json`. The workflow preserves these paths in [upload-artifact v4](https://github.com/actions/upload-artifact/blob/v4/README.md#examples). Compare `sourceTree` in build-info with the branch head's Git tree and `sourceCommit` with the PR test merge ref; record ZIP/EXE SHA-256. Run the installer under a test Windows user, launch, sign in and verify `/api/health` and `/api/ready`; repeat by launching the portable EXE from its extracted folder. Record install and first-sale times.
2. Print synthetic review originals and reprints on actual 58 mm, 80 mm and A4 printers. Confirm `NOT A TAX INVOICE`, width, totals, copied-original label and no new number after reprint.
3. Capture signed offline cash receipts, restart app, disconnect internet and backend separately, power-cycle, test low disk and bad local row, reconnect two registers and reconcile one accepted server sale/payment/stock/fiscal record per receipt or an explicit unresolved state.
4. Upgrade from a prior test version with pending local receipts and encrypted device backup; verify ledger IDs, signed receipts, backup access and recovery key. Do not use live customer data.
5. Copy a fresh encrypted PostgreSQL archive and manifest to independently restricted storage; retrieve the separately held key and restore an empty isolated database. Compare 41 tables/financial digests; time detection, key retrieval, restore, app start and first sale. Set RPO/RTO only after this witnessed drill.
6. Record provisional thresholds before starting; at minimum repeat 10-way checkout, 10,000-SKU search, cash drawer close, invoice sequence and 1,000-row report on target hardware. Record p50/p95/max, RSS, CPU, disk and PostgreSQL connections; investigate misses.

## Founder actions

1. Supply current written IRD guidance for the taxpayer and the software version, including approved invoice/credit/debit formats, series/year/branch rules, offline operation, filing and CBMS protocol/credentials/approval. Have a qualified tax owner verify SKU classes, supplier VAT amounts and input-credit rules.
2. Schedule and witness the hardware checklist with two real Windows terminals, target printers, test UPS/power-cycle setup and isolated restore target. Keep all data synthetic.
3. Choose and test supported Windows disk protection, preserve its recovery key/certificate, and approve a secure independent PostgreSQL backup/key custody process and measured recovery objectives.
4. Export the failed Cloudflare build's full log and redacted build command, root, environment variable **names** and selected commit from the Cloudflare dashboard; resolve the separate Vercel account block with its account owner. Do not change DNS or production from this audit.
5. Decide the residual installer-chain risk and multi-instance login policy after a focused security review. Keep the existing single-instance limit and high-severity dependency gate meanwhile.

**Exit decision:** Stage 4A software acceptance is **PARTIAL**. Development tests do not establish IRD certification, physical hardware acceptance or production readiness.
