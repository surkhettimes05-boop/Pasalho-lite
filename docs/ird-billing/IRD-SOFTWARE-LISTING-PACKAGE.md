# PASALHO Lite software listing — draft producer package

**Application preparation only; do not submit.** Published [IRD Electronic Billing Procedure 2074, fourth amendment](STAGE-4D-REGULATORY-VERIFICATION.md) §3 and Annex 1 (PDF pp.2–3,8–9) describe producer listing. A current procedure, form and submission route must be confirmed in writing. Listing is distinct from a store's permission to use the software; see [taxpayer package](IRD-TAXPAYER-PERMISSION-PACKAGE.md).

## Producer identity and declaration fields

| Field | Application value / evidence to supply privately |
| --- | --- |
| Legal software producer and representative | `[LEGAL NAME]`; `[AUTHORIZED REPRESENTATIVE]` |
| Registration number/date and issuing office | `[COMPANY OR FIRM REGISTRATION]`; certified copy |
| Producer PAN/VAT and current tax clearance | `[PAN]`; `[TAX CLEARANCE CERTIFICATE]` |
| Address, contact and software ownership | `[REGISTERED ADDRESS]`, `[CONTACT]`, `[OWNERSHIP OR LICENCE EVIDENCE]` |
| Software name and submitted version | PASALHO Lite; `[FROZEN VERSION, GIT SHA, SOURCE ARCHIVE DIGEST, BUILD DIGEST]` |
| Signatures, date and seal | `[AUTHORIZED SIGNATURE/SEAL/DATE]`; never fabricated |

Keep registration, PAN, signatures, credentials, real invoices and tax-clearance documents outside the public repository/PR. The producer must review the current official self-certification text; this repository does not make the declaration on its behalf.

## Versioned technical dossier

| Topic | Evidence to attach or demonstrate | Current boundary |
| --- | --- | --- |
| Product description | [PRD](../PRD.md), [feature specifications](../FEATURE_SPECIFICATIONS.md), one-store V1 workflows | Retail POS, direct receiving, customers/loyalty, phone/WhatsApp COD, returns, expenses, daily close. No consumer checkout or payment gateway. |
| Architecture | [architecture](../ARCHITECTURE.md), `package.json`, `desktop/package.json`, `src/lib/db.ts` | One Next.js/TypeScript app, Prisma, PostgreSQL; Windows Electron offline terminal with local SQLite. No extra server/DB. |
| Schema and migrations | `prisma/schema.prisma`, `prisma/migrations/`, `scripts/configure-fiscal-runtime-role.mjs` | Additive review tables/triggers; separate restricted runtime and migration roles. Production grants must be evidenced. |
| Numbering and immutable records | `src/modules/fiscal/fiscal-review.service.ts`, `fiscal-document.ts`, fiscal migration; [matrix R03–R05](IRD-REQUIREMENTS-MATRIX.md) | Internal review-only sequence/snapshots. Official series, year/branch transition and first/copy print unresolved. |
| Tax calculation | `src/modules/tax/tax-engine.ts`, `tax-config.service.ts`, `tax-engine.test.ts` | Fixed-precision, effective-date, inclusive/mixed/discount/return snapshots tested with synthetic rates; no legal SKU catalogue. |
| Registers and correction | `src/modules/reports/fiscal-review-report.service.ts`, `fiscal-review-export.ts`, `src/modules/fiscal/fiscal-review-operations.ts` | Review exports/notes/returns; prescribed filing layouts and cancellation status unresolved. |
| Roles, audit, secrets | `src/lib/auth/`, audit migration, `src/lib/env.ts`; Stage 4C review | Server-side roles and append-only review evidence; process-local throttle and local SQLite risk open. Credentials absent from dossier. |
| Backup/recovery | `scripts/db-recovery.ts`, `scripts/verify-restore.ts`, `desktop/ledger.mjs`; [Stage 4C](STAGE-4C-HOSTING-SECURITY-RECOVERY.md) | AES-256-GCM synthetic PostgreSQL/desktop backup and isolated restore; production custody/retention untested. |
| CBMS | `src/modules/cbms/`, `scripts/mock-cbms-server.mjs` | Transactional mock outbox and simulated evidence only; no live endpoint or credentials. |
| Install/upgrade | `desktop/README.md`, [Stage 4B](STAGE-4B-HARDWARE-ACCEPTANCE.md), Windows CI artifacts | Portable synthetic upgrade passed; physical installer/upgrade and data-preservation witness pending. |
| Verification | [master matrix](STAGE-4E-CERTIFICATION-PACKAGE.md), [certification evidence](CERTIFICATION-EVIDENCE.md), exact-head CI link | Review software tests cannot substitute for IRD inspection or permission. |

## Required application assembly

1. Obtain the current Annex 1 or replacement form and written instructions from IRD before signing. The retrieved form addresses the Director General, IRD, Lazimpat; verify the present receiving office and channel.
2. Attach producer registration/PAN/tax clearance and exact version/build identification. Supply a source/version manifest and a change-control/upgrade plan; ask IRD whether a new version needs re-listing.
3. Supply a technical manual, setup instructions, database/log controls, user/role permissions, reports, backup plan, synthetic demonstration outputs and the [unresolved-gap register](RELEASE-GO-NO-GO.md). Do not conceal known gaps.
4. Ask whether the producer's consent letter (published Annex 2, p.10) is required when producer and taxpayer are the same entity. Prepare a signed letter only after the entities are confirmed.
5. Submit only after founder approval, current form verification, legal/technical review, and all release blockers relevant to listing are closed. Request written listing number, named version and published list evidence. An independent private certifier and fee were not established by the retrieved procedure; obtain an official answer.

## Installation and upgrade annex (review build only)

The reproducible Windows build is `cd desktop`, `npm ci`, `npm test`, `node --test electron-smoke.mjs`, then `npm run make` on an allowed clean packaging branch; `desktop/out/make/squirrel.windows/x64` contains the unsigned review installer. The exact source tree and artifact SHA-256 must be recorded before installation. For an isolated acceptance account, first inventory `userData`/pending local receipts, create and test an encrypted backup on independent media, then install without deleting the Electron profile. Provision a new terminal only through Owner/Admin approval and a trusted HTTPS server. Offline access is restricted to an approved expiring regular-price snapshot and cash, with local receipts explicitly provisional. The complete operator steps and recovery instructions are in [desktop/README.md](../../desktop/README.md).

An upgrade must preserve Electron `userData`, signed receipt UUIDs, cash ledger, encrypted key, outbox and pending counts. After upgrading, unlock and compare before/after hashes/counts, reconcile pending receipts once, test printing/reprint and record the exact artifact/installer versions. If the update fails, reinstall the prior reviewed installer without deleting `userData`; restore to a clean location only after integrity verification. Automatic update is disabled. Stage 4B proved a disposable **portable** version transition but did not witness a Squirrel installer upgrade, so these instructions are a test plan rather than a production installation approval.

**Status:** **PARTIAL** dossier prepared; **BLOCKED** producer identity, current rules/forms, official fee and listing. No software approval or submission is claimed.
