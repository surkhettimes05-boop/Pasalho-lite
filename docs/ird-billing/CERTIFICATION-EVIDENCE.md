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
| Sale issuance | One number per synthetic sale; stable on replay, rejects changed data; no number consumed by rejected sale. A separate shared-PostgreSQL proof exercises two cashier connections, concurrent replay, independent series and rollback. | Integrate with the finalized sale and use the exact confirmed outlet/fiscal-year series, registered seller identity and prescribed invoice profile. Verify fiscal-year rollover and production-style checkout isolation. |
| Original and reprints | Same sale/bill number; records the operator, time and logical print events; retries do not increment the counter | Confirm first-copy and reprint wording/counting. Test supported printing and PDF entry points, failures and reconciliation. A recorded print-request ID is not proof that a printer physically delivered a copy. |
| Returns | Records a linked gross credit, rejects credits beyond original gross and conflicting retries; no rewrite of original | Confirm correction/cancellation and credit/debit note formats, note numbering, per-line quantity and tax handling, and original-bill references. This prototype does not calculate tax. |
| Record protection | Session triggers reject edits, deletion and truncation even via direct table operations; evidence view retains original and totals | Apply production permissions and role separation; validate real migrations, backups, restore and retention. Database owners still need controlled operational procedures; these triggers are not tamper-proof against privileged admins. |
| Reports | A test evidence view exists | Verify Standard View and prescribed register columns, export formats, audit filters, roles and retention against current annexes, then generate sample exports. |
| Connectivity | No live transmission | Confirm test-environment access and e-billing/CBMS scope for PASALHO; build only the required delivery, recovery, return and outage workflow. Invoice verification QR is not a payment QR. |
| Environment | None approved | Confirm whether on-premises Windows/server or Nepal-hosted model is acceptable, what data/logs/backups must stay in Nepal, and required hosting paperwork. Fix desktop audit separately before using a Windows installer. |

This is not integrated with POS checkout, inventory, payments, offline mode, or an official invoice renderer. The reviewed prototype uses one database session: independently verify locking, isolation, replay and reconciliation after wiring to shared production-style PostgreSQL. Keep official issuer disabled throughout staging and do not represent the current receipt as an official bill.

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

## Filing packet to prepare after the technical checks

1. For **software listing**: exact release/version, producer identity and responsibilities, user and operations manuals, architecture/data and hosting diagrams, security test report from an acceptable assessor, sample outputs and demonstration evidence, plus the current listing form and declaration.
2. For **store permission**: PASALHO's registration and actual tax status, software listing reference, producer consent, store/branch deployment details, and current user-permission form. Include sample original/reprint, adjustments, audit/export and restore evidence as required. Confirm inspection and any hosting agreement.
3. For **go-live**: keep written permission and deployment baseline; verify print, outage, correction and any applicable CBMS path with synthetic data; issue official live bills only after clearance.

The exact current 2082 forms, security assessor requirements, invoice layout, operating fallbacks, and hosting route have not been confirmed for this entity. [IRD Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) lists 083-524445 and iro-surkhet@ird.gov.np. Sources: [IRD FAQ](https://ird.gov.np/faq/?gid=98), [IRD permission checklist](https://ird.gov.np/public/pdf/1824271818.pdf#page=7), [IRD VAT Rules](https://ird.gov.np/content/13412/value-added-tax-rules--2053--with-twenty-seventh/), [IRD CBMS developer guidance](https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/). The public procedure index still points to 2074 and must not be used alone as the current checklist.
