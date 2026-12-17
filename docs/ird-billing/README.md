# PASALHO Lite official billing: review only

The [Stage 4E application preparation package](STAGE-4E-CERTIFICATION-PACKAGE.md) indexes the official-source traceability matrix, separate [software listing](IRD-SOFTWARE-LISTING-PACKAGE.md) and [taxpayer permission](IRD-TAXPAYER-PERMISSION-PACKAGE.md) drafts, [synthetic demonstration](IRD-DEMONSTRATION-SCRIPT.md), [Nepal hosting decision](NEPAL-HOSTING-DECISION.md), [founder actions](FOUNDER-ACTION-CHECKLIST.md), and [release go/no-go](RELEASE-GO-NO-GO.md). None is an approval or authorizes official issuance.

The [Stage 5A official clarification record](STAGE-5A-IRD-CLARIFICATION.md) verifies public recipients and documents the unresolved pre-opening question. Its [short Nepali inquiry](IRD-STAGE-5A-INQUIRY-NEPALI.md) is **unsent**; [founder document collection](STAGE-5A-FOUNDER-DOCUMENT-COLLECTION.md), [technical remediation](STAGE-5A-TECHNICAL-REMEDIATION.md) and [action register](STAGE-5A-ACTION-REGISTER.md) are preparation plans with a zero-spend boundary.

One checkout, one official invoice per sale is the target. This branch does not issue an official invoice or connect to CBMS. The existing POS and OFF references are internal transaction identifiers and remain unchanged. Both currently printable receipts are marked as not official tax invoices, including after offline sync.

## Stage 3A persistent foundation

The additive migration `20261216010000_fiscal_review_foundation` creates
`FiscalSeries`, `FiscalInvoice`, and `FiscalInvoiceItem`. It does not alter or
backfill existing sales. The invoice and line tables retain the finalized POS
price, discount, payment, actor, and product snapshots. Database triggers
reject update, delete, and truncate; they validate every inserted invoice
against its sale and payment, every line against its sale line, and require
complete lines at commit. A series row lock allocates a generic internal
number in the POS transaction. The key is explicitly configured by the test
operator; no fiscal-year reset, bill format, tax rule, or statutory meaning is
assigned. `recordStatus` is always `REVIEW_ONLY`.

Online POS writes the review snapshot in the same serializable transaction as
sale, payment, stock movement, loyalty, and commission only when
`FISCAL_FOUNDATION_ENABLED=true`, `APP_ENV=test` or `staging`, and
`FISCAL_REVIEW_SERIES_KEY` names an existing series for `STORE_MAIN`. The gate
defaults to `false` and throws in production. Offline POS, COD, returns,
receipt rendering, and official issuance remain outside this foundation.
When the gate is off, checkout retains its current behavior. A replay of an
older sale is returned as recorded; it never backfills a review invoice.

### Database roles for test or staging

Use separate PostgreSQL logins in the same database:

1. A migration owner with DDL rights applies Prisma migrations through
   `MIGRATION_DATABASE_URL`. The application uses `DATABASE_URL` only.
2. A database administrator creates a distinct unprivileged runtime LOGIN and
   supplies its URL as `DATABASE_URL`. Run
   `node scripts/configure-fiscal-runtime-role.mjs` with both URLs set after
   migrations. The script verifies the two logins and grants ordinary app DML
   while denying schema creation, Prisma migration writes, fiscal series
   changes, and fiscal invoice or line updates/deletes. Only SELECT/INSERT is
   granted on the evidence tables; the trusted insert trigger changes the
   series counter. Provision an explicit series row with the migration login
   for test data before enabling the gate.
3. Reapply the grants after future migrations or a restore performed with
   `--no-privileges`, then verify them with
   `APP_ENV=test node scripts/test-fiscal-runtime-permissions.mjs` with a
   loopback migration login that can create disposable databases. Keep migration credentials out of the app
   process and source control.

The role test creates and removes its own database and temporary login, then
runs the POS integration suite through that restricted login. The historical upgrade test
applies the new migration over a pre-existing sale in a disposable database,
checks nine business tables byte-for-byte as JSON, and proves no backfill.
The existing backup/restore verification now compares all three fiscal tables
and their monetary totals. The restored evidence triggers must remain active;
database owners still require controlled operational access.

## Stage 3B synthetic tax review

The additive `20261217010000_fiscal_tax_review` migration leaves old sales,
returns, receipts, products, and Stage 3A review records intact. Every
existing SKU is explicitly `UNCLASSIFIED`; no grocery category or historic
invoice receives an inferred tax treatment. An Owner/Admin must record
evidence when assigning `TAXABLE`, `EXEMPT`, or `ZERO_RATED` to a SKU. Rates
are append-only versions with effective dates and evidence. The review path
selects the latest effective taxable rate as of sale finalization. No rate or
classification here asserts a statutory Nepal VAT rule.
The Owner/Admin product edit page records the SKU classification and evidence;
`/tax-review` records effective-dated review rate versions in Nepal local time.

For test/staging review capture, POS prices and membership discounts remain
customer-paid, tax-inclusive gross amounts. The engine uses decimal
arithmetic and half-up rounding to two places on each line:
`tax = round(gross × rate / (100 + rate), 2)`, `base = gross − tax`.
The invoice stores the sums of its line bases and taxes, with database checks
for gross, rate version, and line reconciliation. Exempt and zero-rated lines
carry a zero tax amount and distinct classifications. An unclassified SKU or
missing effective rate rolls back the entire enabled sale and its number.
With the gate off, POS prices, payment, inventory, and receipts are unchanged.

Returns of taxed review sales add immutable adjustment records in the same
refund transaction. Each adjustment derives from the original tax snapshot
and the cumulative refunded gross; the final return receives the remaining
tax cents exactly. Stage 3A review rows with no tax snapshot are not
retroactively taxed. COD and offline transactions still have no fiscal tax
snapshot or adjustment path.

Supplier tax registration and purchase invoice number/date can be recorded.
Only Owner/Admin may mark a purchase line input-VAT-eligible, with the
supplier registration and invoice evidence present. Eligibility is a review
flag, not a VAT credit claim, tax calculation, or IRD filing. Historical
purchase lines remain `UNREVIEWED`.

The synthetic integration fixtures use 12.5% and 7.5% rate versions solely
to test arithmetic and effective-date selection. Actual classifications,
rates, effective dates, input-credit rules, prescribed rounding, and any
required invoice field/layout need written IRD confirmation before an
official billing implementation.

## Sequential numbering proof

The earlier SQL proof in this directory is deliberately not a Prisma migration. It creates session-only structures and does not integrate with checkout. It tests allocation from 1 per explicitly configured series, replaying the same number for a sale, rejecting another series for that sale, and rolling back allocation with checkout. The persistent review foundation above adds the POS transaction and database constraints; it still cannot issue or reprint an official fiscal invoice. Do not run the proof on a live database.

To run with PostgreSQL: from the repository root, use a fresh disposable database and run `psql -X -v ON_ERROR_STOP=1 -f docs/ird-billing/bill-series.sql -f docs/ird-billing/bill-series.test.sql`. Set the connection independently to that disposable database. The proof has no production objects or customer data. A shared-database concurrency integration test and physical cashier/printer testing remain required before release.

For the separate shared PostgreSQL concurrency proof, set `APP_ENV=test` and
`FISCAL_TEST_DATABASE_URL` to a loopback test database, then run
`node --test docs/ird-billing/bill-series.concurrency.test.mjs`. It creates a
random review schema and removes it after testing. Independent connections
exercise two cashiers on one series, a simultaneous other-series allocation,
concurrent replay, and rollback without a numbering gap. It remains an
independent review-only prototype, not fiscal approval.

## Questions for IRD Surkhet

- What invoice format/fields and numbering series apply to PASALHO's actual registration, and how should the series reset under the Nepali fiscal calendar?
- What forms and current listing/permission steps apply to this in-house software and its exact deployed version under the current electronic-billing procedure? Does CBMS apply to PASALHO?
- How do we handle internet outages, year/branch boundaries, returns and credit notes, and reprints? If a paper fallback is allowed, how is it reconciled without issuing a second invoice? Is an invoice verification QR required (not a payment QR)?

Take the actual registration details, the software version and two dummy receipt samples (online/offline). Do not implement fiscal tax calculation, offline issuance, adjustments, or CBMS from assumptions. Pending written guidance and applicable approval: no live official issuance, no backfill, no permanent second checkout.

Sources: [IRD FAQ](https://ird.gov.np/faq/?gid=98) (software approval, invoice numbering, correction records); [Finance Act 2083 publication](https://ird.gov.np/content/13566/economic-/); [IRD Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) (083-524445).
