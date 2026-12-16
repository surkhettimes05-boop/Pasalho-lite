# Stage 4E — certification application preparation package

**Prepared 2026-12-17. Draft PR #41. REVIEW ONLY — NOT A TAX INVOICE.** This is an evidence index and application preparation package, not an IRD certificate, legal authorization, or production acceptance. The verified baseline is `3dc4a0512d0421a81f9bfe748e5d9df97e63b0ff`; the exact final head and its CI result must be recorded in [CERTIFICATION-EVIDENCE.md](CERTIFICATION-EVIDENCE.md). No application or inquiry has been sent.

## Package index and evidence hierarchy

The [Stage 4D source register](STAGE-4D-REGULATORY-VERIFICATION.md) identifies the official documents, publication dates, clauses and PDF pages. Its [21-row requirement matrix](IRD-REQUIREMENTS-MATRIX.md) is incorporated as the **master regulatory traceability matrix** below. Source IDs: P = published 2074 fourth-amendment electronic-billing procedure (not confirmed current); V = VAT Act through published 2082 consolidation; R = VAT Rules 27th amendment; N = 2083/01/04 CBMS notice; B = 2083/03/26 bill notice; C = 2022 CBMS document. The source URLs and limitations are in Stage 4D; a proposed “2082 procedure” was not found and must be confirmed by IRD.

Development evidence is indexed in [CERTIFICATION-EVIDENCE.md](CERTIFICATION-EVIDENCE.md), [Stage 3H recovery](STAGE-3H-RECOVERY.md), [Stage 4A acceptance](STAGE-4A-ACCEPTANCE.md), [Stage 4A financial reconciliation](STAGE-4A-FINANCIAL-RECONCILIATION.md), [Stage 4B hardware](STAGE-4B-HARDWARE-ACCEPTANCE.md), and [Stage 4C hosting/security/recovery](STAGE-4C-HOSTING-SECURITY-RECOVERY.md). [Software listing](IRD-SOFTWARE-LISTING-PACKAGE.md), [taxpayer permission](IRD-TAXPAYER-PERMISSION-PACKAGE.md), [demonstration](IRD-DEMONSTRATION-SCRIPT.md), [witness checklist](IRD-DEMONSTRATION-ACCEPTANCE-CHECKLIST.md), [hosting decision](NEPAL-HOSTING-DECISION.md), [founder actions](FOUNDER-ACTION-CHECKLIST.md), and [release decision](RELEASE-GO-NO-GO.md) are separate artifacts. The [Nepali inquiry](IRD-OFFICIAL-INQUIRY-NEPALI.md) is unsent.

## Master regulatory traceability matrix

Each row maps the published source to inspected implementation and reproducible evidence. A software test pass proves only the stated review behavior; it does not turn a **PARTIAL** or **BLOCKED** legal row into compliance. Full clause wording and gaps are in [IRD-REQUIREMENTS-MATRIX.md](IRD-REQUIREMENTS-MATRIX.md). “CI” means [successful Stage 4D application/Windows CI 49892577964](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49892577964), pending final-head CI.

| ID / official source | Implementation anchor | Test or inspection evidence | Compliance status and remaining gap |
| --- | --- | --- | --- |
| R00 V §14; R 17; B | `src/modules/pos/pos.service.ts` | Stage 4A 113 synthetic sales/payments | **PARTIAL** — applicable official bill type and taxpayer registration unconfirmed. |
| R01 P §3, Annexes 1–2 pp.2–3,8–10 | No listing record | Published 2082/06/22 list checked in Stage 4D | **BLOCKED** — producer listing/version and current list confirmation. |
| R02 V §14A; P §4, Annexes 3–4 pp.3–4,11–14 | `src/lib/env.ts` official gate | `src/lib/env.test.ts`; CI | **BLOCKED** — competent office written taxpayer permission. |
| R03 P §6(e), Annex 5 pp.4,15 | `src/modules/fiscal/fiscal-review.service.ts`; fiscal migration | SQL proof; Stage 4A 112 gapless internal numbers | **PARTIAL** — official year, branch and cancellation series instructions. |
| R04 P §6(f,g,j) pp.4–5; R 17 | `fiscal-review-template.ts`; `fiscal-review-operations.ts` | CI review print/reprint tests | **PARTIAL** — physical first/copy print and numbered duplicate format. |
| R05 V §14; R 17, Annex 5; P Annex 6 | `fiscal-document.ts`; `fiscal-review-template.ts` | CI snapshots; 58/80/A4 review rendering | **PARTIAL** — approved invoice fields/forms and real printing. |
| R06 V §5, schedules, §12 | `src/modules/tax/tax-engine.ts`; `tax-config.service.ts` | `tax-engine.test.ts`; Stage 4A VAT reconciliation | **PARTIAL** — current legal SKU classifications, rate and rounding decision. |
| R07 V §17; R 23–25/Annex 8 | purchase schema; `fiscal-review-report.service.ts` | CI purchase register/restore | **PARTIAL** — supplier-charged VAT and legally eligible credit evidence. |
| R08 V §16; R 23–25, Annexes 8–9 | `fiscal-review-report.service.ts`; `fiscal-review-export.ts` | CI report/export; Stage 4A sales reconciliation | **PARTIAL** — official filing layout and submission route. |
| R09 R 20; P Annex 3 p.12 | `fiscal-review-operations.ts`; `fiscal-tax-return.service.ts` | CI adjustment limits; Stage 4A NPR 10 return VAT | **PARTIAL** — official note series, forms and CBMS treatment. |
| R10 P §6(h,k), Annex 5 | fiscal immutable migration; report service | SQL mutation denials; CI | **PARTIAL** — official void/cancellation workflow and status report. |
| R11 P §6(b–d,j–k); V §16 | fiscal/audit migrations; `prisma/schema.prisma` | 24/24 restricted-runtime tests; 41-table restore | **PARTIAL** — official DB log archive/effective-state and inspection proof. |
| R12 P §6(l–m), §9 | `fiscal-review-export.ts`; `scripts/db-recovery.ts` | CI export authorization and isolated restore | **PARTIAL** — prescribed XML/PDF and IRD inspection arrangements. |
| R13 P §7, Annex 7 pp.5–6,18 | `src/lib/db.ts`; `prisma7.config.ts` | Stage 4C host inspection; [hosting decision](NEPAL-HOSTING-DECISION.md) | **BLOCKED** — Nepal server/operator/contract and current DB location proof. |
| R14 P §8(a–b) | `desktop/ledger.mjs`; `offline-pos.service.ts` | Desktop 14/14; browser E2E 2/2 | **BLOCKED** — prior office permission for alternative official outage method. |
| R15 V §14A; P §§4(e),6(n),8(c); N | `cbms-review.service.ts`; mock outbox | Stage 4A 112/112 review invoice/outbox | **BLOCKED** — designation, current protocol, credentials and permission. |
| R16 C pp.1–4 (2022) | `cbms-review-adapter.ts` | CI mock timeout/duplicate evidence | **PARTIAL** — current acknowledgement and retry contract absent. |
| R17 P §8(d); R 23(7) | `scripts/db-recovery.ts`; `desktop/ledger.mjs` | CI wrong-key/corruption and 41-table restore | **PARTIAL** — production retention, off-host copy, key custody and restore. |
| R18 P §9, Annex 3 | [demo script](IRD-DEMONSTRATION-SCRIPT.md) | Synthetic software drills only | **NOT TESTED / BLOCKED** — IRD-witnessed protocol and current submission requirements. |
| R19 P Annexes 1,3 | founder-held producer/taxpayer records | Forms reviewed in Stage 4D | **BLOCKED** — real entity, PAN/VAT, registration, tax-clearance and premises. |
| R20 P §§3–9 | versioned source/CI; no certificate | Stage 4D search | **BLOCKED** — official fee, pre-opening eligibility, upgrade reapproval and certifier answers. |

## Software evidence versus approval

**VERIFIED PASS:** Stage 4A's disposable operating day reconciled 113 sales/payments, 112 review invoices/outboxes, four stock ledgers, NPR 11,245 net sales and NPR 1,125 cash close with zero variance. The successful Stage 4D head CI ran 31 application files/191 tests, 14 desktop units, three Electron smoke tests, PostgreSQL proofs, recovery and Windows packaging. The workflow's PostgreSQL pull at the Stage 4E baseline failed before checkout due to registry HTTP 429; the final-head run must establish whether the mirror change resolves this.

**PARTIAL:** Review-only fiscal, tax, reports, audit, CBMS mock, encrypted backup and offline behavior have synthetic evidence. The current procedure, current VAT schedules and official forms are unconfirmed. Hardware, hosting, security and recovery limits are in the linked reports.

**FAILED:** Cloudflare preview remains failed with private build logs unavailable. Vercel account remains blocked. The baseline application CI run [49895435359](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49895435359) failed container initialization, not an application test.

**NOT TESTED:** IRD inspection, authorized live/sandbox CBMS, physical printers/scanner/second terminal, witnessed power interruption, Squirrel installer upgrade, production restore and full physical incident-to-first-sale time.

**BLOCKED:** Written IRD decisions; software listing and taxpayer permission; Nepal hosting and existing DB location proof; founder/company documents; physical acceptance; production backup/key custody; plaintext local SQLite, process-local login throttling and six moderate desktop installer-chain findings. See [release decision](RELEASE-GO-NO-GO.md). Official fiscal issuance and live CBMS remain disabled.
