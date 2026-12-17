# PASALHO Lite: evidence for IRD review

**Internal test only. No IRD listing, taxpayer permission, or live fiscal billing.**

## Reproduce the evidence

In an empty, disposable database with PostgreSQL, from the project root run:

```sh
psql -X -v ON_ERROR_STOP=1 \
  -f docs/ird-billing/bill-series.sql -f docs/ird-billing/bill-series.test.sql \
  -f docs/ird-billing/fiscal-ledger.sql -f docs/ird-billing/fiscal-ledger.test.sql
```

The four scripts must run in one fresh database session. Tables and view are temporary; tests roll back. Never connect to production. No customer, merchant or tax credentials are needed. An embedded PostgreSQL run exercised all four scripts.

| Evidence | Demonstrated | Still needed before filing |
|---|---|---|
| Sale issuance | The persistent review-only snapshot joins online POS finalization under a default-off test/staging gate. Shared PostgreSQL tests cover concurrent cashiers, replay and rollback without gaps. | Obtain the exact approved outlet/fiscal-year series, seller identity and prescribed invoice profile before any official issuance. Verify fiscal-year rollover. |
| VAT review arithmetic | Synthetic, effective-dated rates and evidence-backed SKU classifications produce immutable inclusive-price, discount-aware line and invoice tax snapshots. Unclassified SKUs cannot enter review capture. Partial and full sale returns create proportional, immutable tax adjustments. | Confirm statutory SKU classifications, actual effective rates, prescribed rounding, discount and return treatment, and invoice fields with IRD. No tax calculation is applied to ordinary POS, COD or offline transactions. |
| Purchase tax evidence | Supplier registration and purchase invoice number/date are stored. Owner/Admin may flag individual purchase lines as input-VAT-eligible only with invoice evidence. | Verify supplier registration and legal input-credit eligibility per line; reconcile to source documents before claiming any input VAT. The flag is not a tax credit or filing. |
| Original and reprints | A review document with SHA-256 digest is captured in the POS transaction with the internal review number. 58mm, 80mm and A4 HTML and JSON export read that immutable document. Reprint requests and simulated printer handoff results are append-only; neither allocates another number. | Confirm prescribed first-copy/reprint wording and counting. Test actual supported printers, PDF entry points, paper widths and recovery after physical failure. A recorded print-request ID is not proof of paper delivery. |
| Returns and notes | Sale returns create linked, proportional review credit notes from original immutable tax adjustments in the return transaction. Review debit notes require Owner/Admin, an idempotency key and a reason. Database locking limits cumulative credit and debit totals separately to the original review gross. | Confirm statutory note formats, numbering, debit eligibility, per-line rules and original-bill references with IRD. The caps are conservative internal safeguards, not asserted statutory limits. |
| Record protection | Persistent triggers reject edits, deletion and truncation of review invoices and lines. A separate runtime login was tested with SELECT/INSERT-only evidence access; migrations use a distinct login. Historical upgrade and backup restore tests preserve rows and totals. | Provision and audit actual deployment roles, retention and restore procedures. Database owners still need controlled operational procedures; triggers are not tamper-proof against privileged admins. |
| Reports | A test evidence view exists | Verify Standard View and prescribed register columns, export formats, audit filters, roles and retention against current annexes, then generate sample exports. |
| Connectivity | No live transmission | Confirm test-environment access and e-billing/CBMS scope for PASALHO; build only the required delivery, recovery, return and outage workflow. Invoice verification QR is not a payment QR. |
| Environment | Windows CI packaging and its high-severity desktop audit pass. | Confirm whether on-premises Windows/server or Nepal-hosted model is acceptable, what data/logs/backups must stay in Nepal, and required hosting paperwork. Review six remaining moderate Squirrel dependency findings. |

The persistent foundation captures review evidence inside enabled online POS transactions. It does not issue an official invoice, alter existing receipts, backfill history, transmit CBMS data, or cover offline mode and COD. The review templates are not represented as IRD approved. Keep official issuance disabled throughout staging. Written IRD guidance is still needed for invoice fields and layout, statutory numbering and rollover, return/credit notes, copies and print failures, outages, any CBMS obligation, hosting, retention, and software/store approval.

## Stage 3C review document design and evidence

The default-off `FISCAL_FOUNDATION_ENABLED` gate remains limited to test and staging. The central capture service writes the sale, paid payment, internal review number, tax lines and immutable review document in one database transaction. A deferred constraint refuses a new invoice without its document. The document stores seller, buyer, branch and fiscal-year labels, line and invoice totals, exempt and zero-rated amounts, discount, VAT and payment details as strings with fixed precision. Seller settings are append-only versions. Buyer PAN/VAT fields are optional and must be entered from verified evidence. Empty values are shown as empty; no tax status or statutory classification is inferred.

Document retrieval recomputes a canonical SHA-256 digest and reconciles the snapshot with original invoice lines, sale, payment and linked return credit notes. Exports are authenticated, read-only and uncached. The reprint action records an append-only request before returning the same document. Simulated printer handoffs record success or failure; a retry gets a new request key and never allocates an invoice number. Browser or physical printer completion cannot yet be attested by the server. Review debit notes are foundations for internal correction review only; they are not official debit invoices.

Disposable local PostgreSQL checks: 24 migrations applied; 17 focused fiscal integration tests passed, including separate-process retrieval after restart, simulated printer failure/retry, concurrent debit limits, concurrent POS numbering, rollback, idempotent sale retries, partial/full returns and role denial. Restricted runtime role passed the same 17 fiscal tests while lacking migration, counter update, and immutable-row update/delete rights. Historical upgrade preserved 16 business and review tables without backfilling documents. An isolated backup/restore compared 34 table counts and fiscal row digests with 3 review invoices, 3 documents, 2 profile versions, 5 print events and 1 debit note. These are synthetic review fixtures, not an IRD certification or a physical printer acceptance test.

The complete isolated application suite passed **30 files / 176 tests**. Prisma validation, TypeScript, ESLint (one pre-existing unused-type warning), and the Next.js production build passed. The desktop unit suite passed **12 tests**, Electron smoke passed **2 tests**, and guarded Windows Squirrel packaging produced one 249,978,368-byte portable `PasalhoPOS.exe` after a clean desktop dependency install. Both root and desktop `npm audit --audit-level=high` gates passed. The additive migration and historical preservation checks ran against disposable PostgreSQL, with no production data accessed.

## Desktop dependency review

The Windows CI audit previously failed on `cross-spawn` 7.0.6 (critical) and
`tar` 7.5.23 (high). The desktop package now overrides those transitive
dependencies to `cross-spawn` 7.1.2 and `tar` 8.1.9. A clean npm install and
`npm audit --prefix desktop --audit-level=high` pass. The remaining six
moderate findings are in Squirrel's `electron-winstaller` dependency chain:
`@electron/asar` 3.x → `glob` 7.x and `temp` → `rimraf` 2.x → `glob` 7.x.
The installed Electron Forge 8.0.1 maker uses the latest published
`electron-winstaller` 5.4.4; npm's suggested downgrade to Forge 7.3.0 is
incompatible with this pilot baseline. Review a maintained installer path
before release rather than forcing a downgrade or suppressing the audit.

The root application's critical development dependency finding came from
`cross-spawn` 7.0.6 under `eslint` and Prisma's `foreground-child`, not from
the production dependency set. The low `minimatch` 11.0.9 finding came from
`@typescript-eslint/typescript-estree`. The Stage 3B root override selects
compatible patched `cross-spawn` 7.1.2 and the nested `minimatch` 11.0.10.
The npm lockfile was regenerated, a clean install completed, and the full
`npm audit --audit-level=high` passes locally. A subsequent advisory for
`semver` in root development tooling and the production `sharp` dependency
appeared as **one moderate finding** on the Stage 3C local audit. The high
severity gates still pass; this moderate finding remains for a compatible
dependency update and verification.
The production audit gate remains in CI, and CI now also fails on high or
critical findings in the full root dependency tree. No forced upgrade or
audit suppression was used. The six moderate Squirrel findings above remain.

## Stage 3D security and audit review

This remains an internal review build with official fiscal issuance disabled. The V1
permission matrix defines `OWNER_ADMIN`, `CASHIER_STORE`, and historical
`WAREHOUSE_STAFF`. There are no separately defined Manager or audit-user roles;
Owner/Admin is the authorized audit viewer. Adding those roles needs a product
decision and permission matrix change. POS sale and ordinary referenced returns
remain available to Cashier/Store. Owner/Admin alone may configure tax rates and
review identities, create review debit notes, adjust stock, reopen a close, or
override a refund when goods are absent. The existing strict POS command rejects
client-supplied price, discount and membership-tier fields. Review invoice export
is authenticated and read-only; a direct HTTP probe checks unauthenticated,
expired, warehouse, missing-document and wrong-method requests.

The Stage 3D additive migration indexes a nullable review-signal code on the
existing append-only `AuditLog`. It adds TRUNCATE guards to `AuditLog`,
`CashMovement`, and `InventoryMovement`, whose UPDATE/DELETE guards predated this
stage. Invoice, line, document, note, tax rate, series and print-event protections
remain in force. Fiscal capture, review profile and buyer-ID changes, credit/debit
notes, tax-rate creation, stock adjustment, refund without goods, cash discrepancy
and daily-close reopening now write or enrich transaction-bound audit evidence.
Financial review signals are Owner/Admin-only and use neutral codes; they do not
declare employee misconduct. Audit snapshots omit passwords, session tokens and
buyer PAN/VAT values. Cash variance records the expected and counted totals and
the operator's note. Cashier/Store may record ordinary expenses and drawer opening;
manual payouts and exceptional cash corrections now require Owner/Admin because
no policy has granted Cashier/Store that optional authority. Such outflows are
review signals. The runtime PostgreSQL role receives SELECT/INSERT only on
audit, cash and stock movement records, and remains separate from the migration
role. Database owners still require independent operational controls.

Session tokens are random, stored as HMAC digests and sent in HttpOnly,
SameSite=Strict cookies (Secure and `__Host-` named in production). Requests
recheck session expiry, active-user status and current database role. Next.js
Server Actions compare Origin with Host or X-Forwarded-Host for CSRF; the
application's fiscal export route is GET-only and read-only. Login throttling now
uses the normalized account key so a spoofed forwarded IP cannot rotate buckets.
It is still process-local; multiple application instances do not share failure
counts, and targeted attempts may temporarily block an account. A durable shared
throttle and trusted-proxy policy remain release security work. Operational logs
emit IDs and error categories, not credentials; application exceptions and
infrastructure logs still need deployment review. Buyer IDs and original review
documents remain sensitive and require restricted backup/export access.

Disposable local evidence: 25 migrations; the complete application suite passed
**30 files / 178 tests** with two Vitest workers. A first unconstrained local
attempt lost one Windows worker without an assertion failure; its 162 passing
tests are not counted as a pass. The restricted runtime role passed **17 fiscal
tests**; the historical upgrade preserved **18 tables** without backfill; a
nonempty backup/restore matched **34 table counts**, audit/cash/stock and fiscal
row digests, **31 audit rows**, **3 cash movements**, **10 inventory movements**,
and **1 financial review signal**. The direct HTTP probe passed **5 negative
requests and 1 authorized export** in a disposable database. Prisma validation,
TypeScript and lint passed (one pre-existing unused-type warning). Production
dependencies had **0 audit findings**; the Stage 3D full root audit retained **1 moderate
`semver` 6 finding** in development tooling. Compatible `semver` 7 users under
`sharp` and `is-bun-module` now resolve to 7.8.6. The remaining `semver` 6
consumers cannot take 7.8.6 without a major API change. Stage 3E applies the
newly published compatible 6.3.2 patch below. The Windows Squirrel
chain retains **6 moderate** findings because current `electron-winstaller`
still requires legacy `glob` and `rimraf`; forcing Forge 7.3.0 would be a
breaking downgrade. Both root and desktop high-severity audit gates remain
enabled. CI and Windows package evidence for this commit appear in PR #41.

## Filing packet to prepare after the technical checks

1. For **software listing**: exact release/version, producer identity and responsibilities, user and operations manuals, architecture/data and hosting diagrams, security test report from an acceptable assessor, sample outputs and demonstration evidence, plus the current listing form and declaration.
2. For **store permission**: PASALHO's registration and actual tax status, software listing reference, producer consent, store/branch deployment details, and current user-permission form. Include sample original/reprint, adjustments, audit/export and restore evidence as required. Confirm inspection and any hosting agreement.
3. For **go-live**: keep written permission and deployment baseline; verify print, outage, correction and any applicable CBMS path with synthetic data; issue official live bills only after clearance.

The exact current 2082 forms, security assessor requirements, invoice layout, operating fallbacks, and hosting route have not been confirmed for this entity. [IRD Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) lists 083-524445 and iro-surkhet@ird.gov.np. Sources: [IRD FAQ](https://ird.gov.np/faq/?gid=98), [IRD permission checklist](https://ird.gov.np/public/pdf/1824271818.pdf#page=7), [IRD VAT Rules](https://ird.gov.np/content/13412/value-added-tax-rules--2053--with-twenty-seventh/), [IRD CBMS developer guidance](https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/). The public procedure index still points to 2074 and must not be used alone as the current checklist.

## Stage 3E regulatory review registers

**REVIEW ONLY — NOT FOR OFFICIAL FILING.** Owner/Admin can review daily,
exact AD calendar-month and explicitly labeled fiscal-year ranges. The period
parser verifies Gregorian dates and uses the existing Nepal operating-day
boundary (UTC+05:45). A fiscal-year start, end and label must be supplied from
verified evidence; the software does not infer a Nepal statutory fiscal year.
The new page links from operational reports but leaves the V1 31-day operational
view unchanged.

The review service reads sales, payments, posted supplier receipts, immutable
fiscal invoice lines/documents, return tax adjustments, review credit/debit
notes, cash movements, daily closes and internal series in one PostgreSQL
repeatable-read snapshot. Registers show sales, supplier invoice evidence,
line-level output VAT by snapshot classification, returns, notes, internal
sequence, current unclassified SKU list and daily cash/QR/COD reconciliation.
Current catalog classification is explicitly labeled as current and unverified;
nonfiscal historical sales remain unclassified for tax reporting. Historic
fiscal amounts and rates come only from immutable line snapshots. Missing or
duplicate internal review numbers, document/note hash failures, line/total,
payment, refund and close mismatches become neutral discrepancies.

Purchase receipts store invoice number/date, supplier registration snapshot
and eligibility flags, but do **not** store supplier-charged VAT amounts or a
legal credit determination. The review summary therefore reports documented
eligible *purchase gross* and leaves both input VAT amount and legally
claimable input credit blank. It must not be interpreted as a filing-ready
input-VAT register. Reversed receipts remain visible with their current
status and a separate gross amount; the current status is not a historical
as-of-period reconstruction. Existing purchase rows also lack immutable supplier-name
and SKU text snapshots; reports use stable supplier/product IDs rather than
current names or prices. Adding source-document tax amounts and prescribed
purchase register fields requires verified business evidence and IRD guidance.

Owner/Admin exports use CSV and Excel-compatible UTF-8 CSV. The files carry
the review-only marking, quote fields and prefix spreadsheet formula inputs.
The export endpoint accepts same-origin POST only, checks session/role and
logs actor, period, register, row count and SHA-256 digest in append-only audit
evidence. GET remains read-only. Audit exports expose transaction IDs, action,
time, review signal and a whitelist of financial before/after fields; they omit
credentials and unrelated personal data. Exports exceeding 20,000 rows must
be split into shorter periods. Native XLSX and any prescribed IRD export format
remain unimplemented.

Stage 3E local development verification: 25 unchanged migrations; the full
application suite passed **31 files / 185 tests**, including **24 focused
fiscal/report tests**. The direct HTTP probe passed 5 invoice denials,
6 report-export denials, 2 authorized exports and exactly 1 export audit
event. A nonempty backup/restore matched **34 table counts and audit/fiscal
row digests**, including **32 audit rows** and a review export event. A synthetic
1,000-sale, 1,000-line, 1,000-payment volume fixture
produced 1,000 report rows in **260 ms** on disposable local PostgreSQL
after source-line reconciliation was included.
The volume fixture measures read performance only; normal POS posting,
inventory and atomicity are covered by the existing integration suite.
Full CI, restore and Windows evidence are recorded on draft PR #41.

The newly published [semver advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
has a compatible 6.3.2 fix. Stage 3E pins legacy major-6 consumers to 6.3.2,
keeps major-7 consumers on 7.8.6 and regenerates the root npm lockfile.
Both full-root and production `npm audit --audit-level=moderate` now find
**0 vulnerabilities** locally. The six moderate Windows Squirrel installer
findings under legacy `glob` remain; its supported dependency chain still
requires major-7 `glob`, whereas the [glob advisory](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)
is fixed in major 14. No forced downgrade, major override or audit-gate
suppression was used.

## Stage 3F synthetic CBMS integration foundation

**REVIEW ONLY — NO OFFICIAL TRANSMISSION.** The [Stage 3F source and protocol review](CBMS-FOUNDATION.md) records the official IRD source URLs, PDF revision date, supported observations and unresolved questions. The dated 2022 PDF is not treated as current integration approval. The only transport is a test-only loopback mock with synthetic identifiers and token; there is no live endpoint, real credential, official payload or background dispatcher. `CBMS_SIMULATION_ENABLED` defaults off and cannot operate outside `APP_ENV=test`.

Migration 26 adds a one-to-one invoice outbox and append-only attempts and manual review evidence. Review invoice creation, immutable document capture and outbox insertion share the POS transaction. Existing invoices receive no backfill. Owner/Admin can inspect status, attempt evidence, hash reconciliation and missing outbox counts; Cashier cannot. The PostgreSQL runtime role can insert outbox rows and append evidence but cannot delete them or update evidence; state transitions and document identity are guarded in the database. Concurrent claims use row locks and `SKIP LOCKED`. Only confirmed connection refusal can retry, with at most four attempts and exponential delay. Timeout, ambiguous acceptance, malformed, authentication and duplicate outcomes remain unresolved without automatic retransmission. The mock covers ACK, reject, authentication, duplicate, malformed, drop and timeout scenarios. No actual CBMS semantics are inferred from these mock cases.

Local disposable verification: **26 migrations applied; 31 application test files / 189 tests passed**, including **24 fiscal/CBMS integration tests**. Restricted-runtime fiscal/CBMS integration passed **24 tests**, and the historical upgrade preserved **18 tables** without fiscal or transmission backfill. A separate test worker was terminated after claiming an outbox row; a subsequent invocation marked the expired claim unresolved without retransmission. A nonempty local backup/restore matched **37 table counts and digests**, including **4 outbox rows, 8 append-only attempts and 1 manual review event**. Root full and production dependency audits found **0 vulnerabilities**. Desktop audit retained **6 moderate** installer-chain findings with no high finding; **12 desktop unit tests and 2 Electron smoke tests passed**. The local build and guarded Windows packaging evidence, plus GitHub CI run links and exact commit, are recorded on draft PR #41 after verification.

Regulatory gaps carried forward: supplier-charged VAT amount capture, legally claimable input credit, prescribed IRD reporting/export formats, current CBMS protocol and written approvals. Live connectivity, official issuance and filing remain blocked.

## Stage 3G offline fiscal review reconciliation

**REVIEW ONLY — NOT A TAX INVOICE.** The approved D-022 offline scope remains
anonymous, whole-unit cash sales against an Owner/Admin approved eight-hour
regular-price snapshot. No VAT amount is calculated on a terminal. The server
adds review-only classification and rate identity to approved product snapshots;
each local line carries the same metadata in its signed immutable payload.
Missing or changed tax evidence, unclassified products under the fiscal review
gate, changed current prices, expired/revoked authorization, future timestamps,
closed cash days and insufficient stock require explicit review or conflict
resolution. The original cash receipt is never repriced.

An accepted sync posts sale, cash payment, inventory movements, fiscal review
invoice, immutable tax/document snapshots, CBMS mock outbox and audit evidence
in one serializable PostgreSQL transaction. The original device capture time
remains on the sale and signed receipt. The review document separately records
server capture time. A missing review series rolls back the whole posting;
parallel terminals, duplicate requests and uncertain acknowledgments cannot
create extra sale/payment/stock/fiscal rows. The review gate remains disabled
by default and is restricted to test or staging. Official numbers and live
CBMS transmission are disabled.

The browser shell probes backend readiness, retries pending signed sales when
open, blocks backward clock movement and marks provisional receipts prominently.
The installed Windows register retains its fsynced SQLite WAL/outbox and
encrypted independent backup. It now verifies signed local financial rows
before synchronization, records acknowledgment evidence, polls backend
readiness and automatically retries pending receipts after reconnect when
unlocked and signed in. The Owner/Admin server dashboard counts received
synced, refunded, conflicted and unresolved records; disconnected device-only
pending counts are deliberately shown as unknown.

Local disposable verification on the Stage 3G implementation: **26 unchanged
migrations**, full application suite **31 files / 190 tests passed**, focused
offline PostgreSQL suite **8/8 passed**, restricted fiscal runtime integration
**24/24 passed**, historical upgrade **18 tables preserved**, shared numbering
proof **1/1 passed**, browser offline E2E **2/2 passed**, desktop unit tests
**14/14 passed**, including simulated SQLite storage exhaustion rollback;
Electron runtime smoke **3/3 passed**, and authenticated
offline HTTP E2E passed its authorization, replay and owner resolution probes.
The nonempty PostgreSQL backup/restore matched **41 table counts and financial
digests**, including an offline terminal, snapshot and unresolved signed
submission; SQLite encrypted backup/restore and 50-sale crash recovery passed
desktop tests. Production build, Prisma validation and lint passed (one
pre-existing unused-type warning). Root full and production dependency audits
reported **0 vulnerabilities**. The desktop high-severity gate passed with
**6 moderate** findings remaining in the legacy Squirrel installer chain.
Windows packaging and GitHub CI results are linked from draft PR #41 after
the PR-head run finishes.

Limits and blockers: local SQLite transaction contents are protected by the
Windows user profile and signed evidence, but the database file is not
encrypted at rest; a compromised unlocked account can tamper with the device.
Browser IndexedDB persistence is not a guarantee against device loss. An
actual multi-terminal store outage, full disk/quota exhaustion, abrupt power
loss on target hardware, independent backup handling and operator handover
still need witnessed acceptance. Supplier-charged VAT amounts, legally
claimable input credits, prescribed IRD reporting formats, current official
CBMS protocol, statutory offline invoice/numbering rules and written approvals
remain unverified. No official fiscal billing may be enabled from this stage.

## Stage 3H infrastructure and disaster recovery development evidence

**REVIEW ONLY — NOT CERTIFIED OR PRODUCTION READY.** The [Stage 3H recovery record](STAGE-3H-RECOVERY.md) contains the consolidated Stage 3A–3H matrix, release blockers, measured recovery components, Windows encryption and login-throttle investigations, installer-chain findings, Cloudflare evidence gap and existing-host recovery comparison. The [Stage 4 plan](STAGE-4-TEST-PLAN.md) specifies witnessed hardware, offline, security, load and restore acceptance.

Stage 3H adds a consistent-snapshot PostgreSQL backup streamed into an AES-256-GCM archive, a separate keyed SHA-256 manifest, configurable retention and an empty isolated database restore with a single PostgreSQL transaction. The recovery verifier compares 41 table counts/digests and transaction-level financial aggregates, including all fiscal, tax, audit, CBMS mock and offline evidence. The disposable nonempty local fixture restored 148 rows with zero missing rows at its backup snapshot. Wrong key, changed archive byte and duplicate restore were rejected for the expected reasons; retention and interrupted transactional DDL rollback passed. The dedicated local drill measured 652 ms backup and 1,631 ms database restore plus reconciliation; a repeat under concurrent local load measured 1,117 ms and 2,948 ms. Neither establishes a production RPO/RTO. The production fiscal review and CBMS simulation flags now fail closed during environment parsing. No database schema change or historical record rewrite was introduced.

Implementation commit `c068cec302b0cb0e389d3a8972e62916cd6adc99` passed [CI run 49793242082](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49793242082): [application](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49793242082/job/153405972439) and [Windows desktop](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49793242082/job/153405971623). CI applied 26 unchanged migrations, passed 31 application files / 191 tests, 24 restricted-runtime fiscal tests, 18 historical tables, one independent numbering proof, canonical, browser-independent offline HTTP, authorization, production build and boot smoke. Windows passed 14 unit and three Electron smoke tests; installer and portable artifacts uploaded. CI encrypted backup/restore matched 41 tables / 1,064 rows in 577 ms and 905 ms; its separate nonempty financial drill matched 41 tables / 148 rows in 528 ms and 873 ms, with wrong-key/corruption/duplicate rejection. The current root full and production dependency audits report zero findings. The desktop high-severity gate passes while six moderate Squirrel installer-chain findings remain. Official fiscal issuance, live CBMS, production restore, Cloudflare/Vercel recovery, real key custody and physical hardware acceptance remain blocked or untested as detailed in the linked documents.

## Stage 4A independent software acceptance audit

The [Stage 4A acceptance report](STAGE-4A-ACCEPTANCE.md) and [financial reconciliation](STAGE-4A-FINANCIAL-RECONCILIATION.md) distinguish independently witnessed software results from inherited Stage 3 evidence, physical hardware, production recovery and unresolved IRD requirements. Baseline `bd9dff2785b500e56901d5a230f9348407bc1a4e`; audit implementation commit `d9fd3e84ded089a6ab4910206172379499e105d2`. Source inspection and independent local tests found two demonstrated defects: fiscal review checkout serialization retries could reject simultaneous checkouts despite stock, and the review report compared regular pre-discount line amounts with discounted sale totals. Both received narrow fixes and a reproducible synthetic operating-day check in CI. The final isolated run passed **10/10** concurrent checkouts and reconciled **113 sales/payments, 112 immutable invoices/outboxes, 112 gapless internal review numbers, four stock ledgers, gross VAT NPR 1,243.21, return VAT NPR 10.00 and cash close NPR 1,125 with zero variance or report discrepancies**. Final short-run measurements were checkout p50 **73 ms**, p95 **95 ms**, max **392 ms**, 10-checkout batch **4,716 ms**, report **269 ms**, peak RSS **280 MB**, database **14 MB**.

The full isolated application suite passed **31 files / 191 tests** after the final fixes. Desktop units **14/14**, Electron smoke **3/3**, browser offline **2/2**, shared SQL concurrency **1/1**, restricted-runtime fiscal integration **24/24**, and fiscal HTTP denials/exports passed. Historical migration preserved **18 tables**; encrypted backup/restoration matched **41 tables / 148 rows**, with latest backup **634 ms** and isolated restore plus reconciliation **4,895 ms** while other local tests ran. Root audits found **0** findings; desktop retains **6 moderate** installer-chain findings and **0 high/critical**. The branch guard refused local Windows packaging on the `codex/` audit branch; the new PR-head CI Windows job must verify the audit commit. A local C: disk-full incident interrupted one rehearsal and is recorded separately. No production RPO/RTO, hardware acceptance, official fiscal approval or live CBMS capability is claimed.

## Stage 4B Windows host and offline hardware acceptance

The [Stage 4B hardware acceptance report](STAGE-4B-HARDWARE-ACCEPTANCE.md) records the actual Windows device, artifact digests, synthetic screenshots and logs, portable startup and offline receipt recovery, old-to-final portable profile preservation, and the physical checks still missing. Baseline `8b2924eed4ad592608b04dab3e5e1526ffe3f12f` has a successful [PR-head Windows CI run 49807276494](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49807276494). Both downloaded artifact ZIP SHA-256 values matched GitHub metadata, and embedded source trees matched the baseline Git tree. The packaged EXE smoke run passed **3/3**; old-to-final portable profile run **1/1**; desktop units **14/14**; production fiscal/CBMS environment guard tests **6/6** with synthetic configuration. Two existing local POS ledgers retained their SHA-256, size and timestamp. The real Windows host was used, but the HTTP backend was a synthetic mock; the founder confirmed no physical scanner, printer or second terminal is available. The live local SQLite ledger remains plaintext; signed financial rows and the encrypted backup do not replace device encryption. Windows Settings shows Device Encryption On but warns that Microsoft-account sign-in is needed to finish protection; recovery-key custody is unverified. Isolated Squirrel installation and upgrade, witnessed power interruption and real store-network reconciliation remain blocked or not tested. This is **PARTIAL** hardware acceptance and grants no fiscal certification or production readiness.

## Stage 4C — hosting, security and disaster recovery acceptance

**PARTIAL — REVIEW ONLY.** The [Stage 4C acceptance record](STAGE-4C-HOSTING-SECURITY-RECOVERY.md) compares current provider prices and compatibility, confirms the Vercel account block and the Cloudflare build-log evidence gap, reviews session/authorization/secret/database-role controls, and repeats an encrypted 41-table/148-row disposable PostgreSQL recovery. It adds negative missing-manifest and missing-archive checks plus a synthetic first-service-sale recovery drill. The current desktop installer chain still has six moderate findings; root `npm audit` reports zero. The live Windows SQLite file is plaintext and OS recovery-key access remains unverified. A PostgreSQL-backed durable login throttle is proposed but not implemented. The actual PostgreSQL plan/bill, independent scheduled/off-host backup and key custody, hosted proxy/pool behavior, full incident-to-first-sale RTO, physical devices, installer upgrade and official IRD requirements remain unverified or blocked. Stage 4C tests do not establish production readiness, IRD certification, official invoice authority or live CBMS permission.

Acceptance implementation `1dc3d5078a57ffe92030cab53082181b0d67ca38` passed [CI run 49836384563](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49836384563): application **31 files/191 tests**, Windows **14 units/3 Electron smoke**, installer and portable packaging. The populated CI restore matched **41 tables/1,064 rows** (484 ms backup, 776 ms restore); the financial fixture matched **41 tables/148 rows** (465 ms backup, 785 ms restore) and a new exactly-once review cash sale with number **5** after **4**, one payment, stock movement and mock outbox. Declared-incident-to-service-sale was **3,206 ms** with 1,254 ms archive age and zero lost synthetic rows; it is not a physical full incident-to-first-sale RTO. CI rejected missing archive/manifest, wrong key, corruption and duplicate restore, and rolled back interrupted DDL. A local production build returned **503** from both health and readiness with an unreachable local PostgreSQL port; offline browser E2E passed **2/2**. The Cloudflare preview still fails without provider diagnostics, and Vercel remains account-blocked. No security gate was weakened.

## Stage 4D — official IRD regulatory verification

**PARTIAL — NO IRD APPROVAL.** At baseline `a6da8d0db4f0160cee4ce9b55da28f39e093d119`, the [Stage 4D regulatory report](STAGE-4D-REGULATORY-VERIFICATION.md), [requirement matrix](IRD-REQUIREMENTS-MATRIX.md), [application checklist](IRD-APPLICATION-CHECKLIST.md) and [unsent Nepali inquiry](IRD-OFFICIAL-INQUIRY-NEPALI.md) compare official published text to review-only source and Stage 4A–4C evidence. The [IRD public index](https://ird.gov.np/category/electronic-invoice/) lists the **2074 Electronic Billing Procedure with fourth amendment**; no 2082 procedure was located there, so later instructions must be requested in writing. The retrieved procedure §§3–4 requires **software listing and taxpayer office permission**. Its §7 imposes **Nepal-located cloud server** conditions and a Nepal-registered rented operator with Annex 7 agreement. Stage 4C's foreign-host cost recommendation is therefore **not an approved official-billing host**. The [2083/01/04 IRD notice](https://ird.gov.np/content/13488/notice-regarding-electrical-appliances/) states an at-issuance CBMS requirement for covered taxpayers above **NPR 20 crore** annual turnover; PASALHO's turnover/designation is unknown.

**VERIFIED PASS:** Government source URLs, dates, procedure clauses/annexes, public contacts and the historic 2022 CBMS document were checked; the published software-listing and taxpayer-permission routes are documented. No code or fiscal gate changed. Baseline [CI 49837509390](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49837509390) remains the last application/Windows software evidence (**191 application, 14 desktop, three Electron smoke tests**) and is not represented as a new Stage 4D execution.

**PARTIAL:** Review implementation has immutable internal invoice/tax/audit snapshots, provisional templates, mock CBMS outbox, reports and synthetic backup/restore; exact official formats, first/copy print, cancellations, prescribed exports, current VAT classifications, credit eligibility, Nepal hosting, retention and production inspection are unproven. IRD's VAT Act index is consolidated through Finance Act 2082 while Finance Act 2083 is posted; current SKU-level legal treatment needs review.

**FAILED:** The Cloudflare preview still fails and Vercel account is blocked per Stage 4C; no provider cause is asserted. No new software test failed in this documentation stage.

**NOT TESTED:** IRD inspection/application, sandbox/live CBMS, physical printers/scanner/two-terminal outage, witnessed power cut, isolated Squirrel installer upgrade, production restore and complete incident-to-first-sale recovery.

**BLOCKED:** Written confirmation of the current/2082 procedure, pre-opening eligibility, fee schedule, competent office/entity documents, fiscal-year/branch numbering, offline/CBMS rules and hosting; founder actions from Stage 4A–4C including Cloudflare logs, Vercel notice, current DB region/bill, independent backup custody, separate Windows test account, completed disk encryption/recovery-key custody. Six moderate desktop installer-chain findings, plaintext local SQLite and process-local login throttling remain unresolved. IRD listing and taxpayer permission were not evidenced in the reviewed records. Official fiscal issuance and live CBMS stay disabled. No application was sent, and no merge, deployment, production change or expenditure occurred.

Stage 4D documentation commit `ecd7eea4ea853df7a614c56103f54ccde695f6f8` passed exact-head [CI run 49892577964](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49892577964): [application verify](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49892577964/job/153757204309) passed **31 files/191 tests** plus PostgreSQL fiscal/recovery, audits and build; [Windows desktop](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49892577964/job/153757205192) passed **14/14 units**, **3/3 Electron smoke tests** and installer/portable packaging. The desktop audit still reports six moderate installer-chain findings; its high-severity gate passed. These are synthetic CI checks, not physical or IRD acceptance.

## Stage 4E — certification application preparation and CI infrastructure

**PARTIAL — NO APPLICATION OR APPROVAL.** Baseline `3dc4a0512d0421a81f9bfe748e5d9df97e63b0ff` had [CI run 49895435359](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49895435359): Windows passed, but application initialization failed before checkout/tests. Attempts 1, 2 and 4 received Docker Hub auth-token HTTP **429 Too Many Requests** for `postgres:17-alpine`; attempt 3 returned a registry authentication error. This is image retrieval evidence, not a failed PostgreSQL migration or application test. No integration test or audit gate was removed. Commit `a91d10666171c4ea96c6576cb9e67322419114c7` changed all 11 workflow PostgreSQL image references to the public ECR mirror `public.ecr.aws/docker/library/postgres:17-alpine`. Its [CI 49898791398](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49898791398) passed both jobs, including container initialization, 26 migrations, [application verify](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49898791398/job/153779540252) **31 files/191 tests**, restricted fiscal runtime **24/24**, 10/10 concurrent synthetic checkouts, 113 sales/payments and 112 review invoices/outboxes, root audits **0**, production build and offline HTTP; [Windows](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49898791398/job/153779539605) **14/14 units**, **3/3 Electron smoke**, installer and portable packaging with six moderate installer-chain findings and zero high/critical. Synthetic checkout p50 **24 ms**, p95 **30 ms**, 10-checkout batch **3,564 ms**, report **53 ms**, peak RSS **311 MB**, test DB **13 MB**. CI encrypted restore matched **41 tables/1,064 rows** (717 ms backup, 743 ms restore); separate financial fixture matched **41 tables/148 rows** (413 ms latest backup, 728 ms restore), rejected missing manifest/archive, wrong key, corruption and duplicate restore, and continued from internal invoice number 4 to 5 with one post-restore sale/payment/stock movement/mock outbox. Synthetic archive age at declared incident was **1,125 ms** and incident to first *service-level* sale **2,930 ms**, zero fixture rows lost. These are not production RPO/RTO or physical first-sale measurements.

The [Stage 4E package](STAGE-4E-CERTIFICATION-PACKAGE.md) consolidates the 21-row [official-source matrix](IRD-REQUIREMENTS-MATRIX.md) with implementation and test evidence. Separate [software listing](IRD-SOFTWARE-LISTING-PACKAGE.md) and [taxpayer permission](IRD-TAXPAYER-PERMISSION-PACKAGE.md) drafts, [synthetic demo](IRD-DEMONSTRATION-SCRIPT.md), [witness checklist](IRD-DEMONSTRATION-ACCEPTANCE-CHECKLIST.md), [Nepal hosting decision](NEPAL-HOSTING-DECISION.md), [founder actions](FOUNDER-ACTION-CHECKLIST.md) and [go/no-go register](RELEASE-GO-NO-GO.md) remain preparation artifacts. A final documentation-head CI run is required after these files are committed; its exact result belongs in draft PR #41. Official issuance/live CBMS remain disabled.

**VERIFIED PASS:** CI repair commit's full application/Windows run and the prior synthetic review evidence above. **PARTIAL:** traceable package and review-only software; no legal conformity/approval. **FAILED:** Cloudflare preview and Vercel account status remain unresolved; baseline CI Docker Hub pull failed before code execution. **NOT TESTED:** IRD or physical witness, real printers/scanner/two terminals, installer upgrade, production/off-host restore and full incident-to-first-sale. **BLOCKED:** current procedure/fee/forms and written IRD decisions, producer/taxpayer documents and permissions, Nepal host/data-location proof, founder hardware/backup/encryption custody, six moderate installer-chain findings, plaintext SQLite and process-local login throttle. No submission, deployment, merge, production change, purchase or live transmission occurred.

## Stage 5A — official clarification preparation

**PARTIAL; inquiry not sent.** Baseline `dc2fd6b3c26b5e7ca5b1fa551a3b727593a52f07` passed exact-head [CI 49899782374](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49899782374): **31 files/191 application tests**, **14/14 desktop units**, **3/3 Electron smoke**, 26 migrations, 24/24 restricted-runtime fiscal checks, production build and Windows packaging. The synthetic operating day reconciled 113 sales/payments, 112 review invoices/mock outboxes and 10/10 concurrent checkouts; the financial restore matched 41 tables/148 rows. This remains software evidence, not official or physical acceptance.

The [Stage 5A clarification record](STAGE-5A-IRD-CLARIFICATION.md) rechecks the published procedure's separate producer listing and taxpayer permission routes, [IRD office-area table](https://ird.gov.np/pages/office-area-6/) assigning Surkhet district to IRO Surkhet, and [IRD contact directory](https://ird.gov.np/contact-info/) listing `serviceird@ird.gov.np`, 01-5970081 and `iro-surkhet@ird.gov.np`, 083-524445. A [concise Nepali inquiry](IRD-STAGE-5A-INQUIRY-NEPALI.md) requests written current rules, pre-opening eligibility, fees, hosting/local-server, invoice/tax/offline/CBMS and demonstration instructions; it is **unsent**. [Private document collection](STAGE-5A-FOUNDER-DOCUMENT-COLLECTION.md), [no-cost technical remediation](STAGE-5A-TECHNICAL-REMEDIATION.md) and [owner/dependency action register](STAGE-5A-ACTION-REGISTER.md) carry the work forward. The located public procedure does **not** answer whether an unopened supermarket may apply for taxpayer permission; producer Annex 1 requires legal registration/PAN/tax-clearance, and taxpayer Annex 3 asks for premises/server/terminals. No yes/no eligibility assertion is made.

An [official IRD 2081 publication](https://ird.gov.np/public/pdf/1178033927.pdf#page=185) describes Taxpayer Portal **Electronic Billing Software Listing** and **Electronic Billing User Permission** menus. A separate [IRD service-process PDF](https://ird.gov.np/public/pdf/1824271818.pdf#page=7) instructs user-permission applicants to print and sign/stamp Annex 3 and provide office documents after portal entry. The published pages do not prove the menus' present operation or the exact IRO Surkhet filing sequence; the inquiry now asks for both. No portal login or submission occurred.

Read-only desktop `npm audit --prefix desktop --json` again found **six moderate, zero high/critical** in the Squirrel installer chain. A newer Forge 8.x registry version is available, but a clean dependency graph and compatible installer are **not verified**; no package or gate was changed. SQLite live storage is still plaintext, login throttling still process-local and production/off-host recovery remains unwitnessed. No physical printer, scanner or second terminal was supplied; no hardware result is claimed. The existing Cloudflare preview and Vercel account problems remain. Official fiscal issuance and live CBMS remain disabled.

**VERIFIED PASS:** official public contact/jurisdiction/form text and previous exact-head synthetic CI. **PARTIAL:** inquiry and collection/remediation plans. **FAILED:** no new Stage 5A test; existing Cloudflare/Vercel checks remain unresolved. **NOT TESTED:** IRD contact/response, application, physical demonstration and proposed fixes. **BLOCKED:** founder approval before correspondence, current rule/pre-opening answer, documents, host, hardware and permissions. Budget authorized **NPR 0**; no message, application, purchase, merge, deployment or production change occurred.
