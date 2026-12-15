# PASALHO Lite official billing: review only

One checkout, one official invoice per sale is the target. This branch does not issue an official invoice or connect to CBMS. The existing POS and OFF references are internal transaction identifiers and remain unchanged. Both currently printable receipts are marked as not official tax invoices, including after offline sync.

## Sequential numbering proof

The SQL in this directory is deliberately not a Prisma migration. It creates session-only structures and does not integrate with checkout. It tests allocation from 1 per explicitly configured series, replaying the same number for a sale, rejecting another series for that sale, and rolling back allocation with checkout. The eventual server implementation must atomically record the immutable fiscal invoice alongside the sale, return the saved invoice on retries, and reprint it without allocating a number. It must reject or retry conflicting concurrent writes correctly under the deployed transaction isolation. Do not run the proof on a live database.

To run with PostgreSQL: from the repository root, use a fresh disposable database and run `psql -X -v ON_ERROR_STOP=1 -f docs/ird-billing/bill-series.sql -f docs/ird-billing/bill-series.test.sql`. Set the connection independently to that disposable database. The proof has no production objects or customer data. A shared-database concurrency integration test and physical cashier/printer testing remain required before release.

For the separate shared PostgreSQL concurrency proof, set `APP_ENV=test` and
`FISCAL_TEST_DATABASE_URL` to a loopback test database, then run
`node --test docs/ird-billing/bill-series.concurrency.test.mjs`. It creates a
random review schema and removes it after testing. Independent connections
exercise two cashiers on one series, a simultaneous other-series allocation,
concurrent replay, and rollback without a numbering gap. This remains a
review-only prototype, not checkout integration or fiscal approval.

## Questions for IRD Surkhet

- What invoice format/fields and numbering series apply to PASALHO's actual registration, and how should the series reset under the Nepali fiscal calendar?
- What forms and current listing/permission steps apply to this in-house software and its exact deployed version under the current electronic-billing procedure? Does CBMS apply to PASALHO?
- How do we handle internet outages, year/branch boundaries, returns and credit notes, and reprints? If a paper fallback is allowed, how is it reconciled without issuing a second invoice? Is an invoice verification QR required (not a payment QR)?

Take the actual registration details, the software version and two dummy receipt samples (online/offline). Do not implement fiscal tax calculation, offline issuance, adjustments, or CBMS from assumptions. Pending written guidance and applicable approval: no live official issuance, no backfill, no permanent second checkout.

Sources: [IRD FAQ](https://ird.gov.np/faq/?gid=98) (software approval, invoice numbering, correction records); [Finance Act 2083 publication](https://ird.gov.np/content/13566/economic-/); [IRD Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) (083-524445).
