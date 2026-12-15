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
| Original and reprints | Same sale/bill number; records the operator, time and logical print events; retries do not increment the counter | Confirm first-copy and reprint wording/counting. Test supported printing and PDF entry points, failures and reconciliation. A recorded print-request ID is not proof that a printer physically delivered a copy. |
| Returns | Records a linked gross credit, rejects credits beyond original gross and conflicting retries; no rewrite of original | Confirm correction/cancellation and credit/debit note formats, note numbering, per-line quantity and tax handling, and original-bill references. This prototype does not calculate tax. |
| Record protection | Persistent triggers reject edits, deletion and truncation of review invoices and lines. A separate runtime login was tested with SELECT/INSERT-only evidence access; migrations use a distinct login. Historical upgrade and backup restore tests preserve rows and totals. | Provision and audit actual deployment roles, retention and restore procedures. Database owners still need controlled operational procedures; triggers are not tamper-proof against privileged admins. |
| Reports | A test evidence view exists | Verify Standard View and prescribed register columns, export formats, audit filters, roles and retention against current annexes, then generate sample exports. |
| Connectivity | No live transmission | Confirm test-environment access and e-billing/CBMS scope for PASALHO; build only the required delivery, recovery, return and outage workflow. Invoice verification QR is not a payment QR. |
| Environment | Windows CI packaging and its high-severity desktop audit pass. | Confirm whether on-premises Windows/server or Nepal-hosted model is acceptable, what data/logs/backups must stay in Nepal, and required hosting paperwork. Review six remaining moderate Squirrel dependency findings. |

The persistent foundation captures review evidence inside enabled online POS transactions. It does not issue an official invoice, alter existing receipts, calculate tax, backfill history, or cover offline mode, COD, returns, printing, and CBMS. Keep official issuance disabled throughout staging. Written IRD guidance is still needed for invoice fields and layout, statutory numbering and rollover, return/credit notes, copies and print failures, outages, any CBMS obligation, hosting, retention, and software/store approval.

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
`npm audit --audit-level=high` reports **zero vulnerabilities** locally.
The production audit gate remains in CI, and CI now also fails on high or
critical findings in the full root dependency tree. No forced upgrade or
audit suppression was used. The six moderate Squirrel findings above remain.

## Filing packet to prepare after the technical checks

1. For **software listing**: exact release/version, producer identity and responsibilities, user and operations manuals, architecture/data and hosting diagrams, security test report from an acceptable assessor, sample outputs and demonstration evidence, plus the current listing form and declaration.
2. For **store permission**: PASALHO's registration and actual tax status, software listing reference, producer consent, store/branch deployment details, and current user-permission form. Include sample original/reprint, adjustments, audit/export and restore evidence as required. Confirm inspection and any hosting agreement.
3. For **go-live**: keep written permission and deployment baseline; verify print, outage, correction and any applicable CBMS path with synthetic data; issue official live bills only after clearance.

The exact current 2082 forms, security assessor requirements, invoice layout, operating fallbacks, and hosting route have not been confirmed for this entity. [IRD Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) lists 083-524445 and iro-surkhet@ird.gov.np. Sources: [IRD FAQ](https://ird.gov.np/faq/?gid=98), [IRD permission checklist](https://ird.gov.np/public/pdf/1824271818.pdf#page=7), [IRD VAT Rules](https://ird.gov.np/content/13412/value-added-tax-rules--2053--with-twenty-seventh/), [IRD CBMS developer guidance](https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/). The public procedure index still points to 2074 and must not be used alone as the current checklist.
