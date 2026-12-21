# Release and IRD application go/no-go register

**Current decision: NO-GO for official billing, live CBMS, production release or IRD application submission.** The code and documents remain a review-only draft on PR #41. A green software CI run alone cannot reverse this decision. Founder approval is necessary for any external correspondence, fee, infrastructure, application or production change.

| Gate | Required objective evidence | Current classification |
| --- | --- | --- |
| Exact-head software regression | Same final source SHA passes application and Windows CI, audits, PostgreSQL integrations/recovery and packaging. | **PARTIAL** until final documentation head CI is green; last successful prior head [49892577964](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49892577964), 191 app/14 desktop/3 smoke. Baseline [49895435359](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49895435359) failed PostgreSQL image pull before tests. |
| Regulatory source and forms | IRD confirms current procedure/2082 claim, 2083 VAT changes, fees, listing/permission, numbering, formats, outage, CBMS, upgrades. | **BLOCKED**; [Stage 4D matrix](IRD-REQUIREMENTS-MATRIX.md). |
| Producer listing and taxpayer permission | Written versioned IRD listing and separate store/premises permission; founder-held entity documents/signatures. | **BLOCKED**; neither evidenced. |
| Nepal hosting and data residency | Actual app/DB/backup geography/operator, §7 interpretation/agreement and inspected runtime/role/security/restore. | **BLOCKED**; [hosting decision](NEPAL-HOSTING-DECISION.md). |
| Fiscal/tax/report conformance | Approved SKU schedule, invoice/print/copy/void/return/report layouts and legally claimable input credit; IRD demonstration. | **PARTIAL / BLOCKED**; review-only implementation is not official acceptance. |
| CBMS | Current specification, authorized test credentials/sandbox, acknowledgement rules, written permission and witnessed conformance. | **BLOCKED**; mock only, no live transport. |
| Hardware/offline | Isolated installer upgrade, printer/scanner/two-terminal, real network/power failure and exactly-once reconciliation witnessed. | **NOT TESTED / BLOCKED**; [Stage 4B](STAGE-4B-HARDWARE-ACCEPTANCE.md). |
| Security | Completed local disk encryption/key recovery, durable login throttle for multi-instance, installer-chain dependency disposition, real proxy and production DB grants. | **PARTIAL / BLOCKED**; [Stage 4C](STAGE-4C-HOSTING-SECURITY-RECOVERY.md). |
| Recovery | Scheduled encrypted off-host backup, independent key custody, production-like restore and measured full incident-to-first-sale RPO/RTO. | **PARTIAL / NOT TESTED**; synthetic 41-table recovery only. |
| Hosting availability | Cloudflare preview root cause or alternative tested compatible host; existing DB plan/bill. | **FAILED / BLOCKED**; Cloudflare failure and Vercel account block unresolved. |

**VERIFIED PASS:** Existing review software synthetic financial reconciliation and last green Stage 4D CI have exact evidence. **PARTIAL:** this package and synthetic backup/Windows portable tests. **FAILED:** preview and baseline image pull (the latter external to repository tests). **NOT TESTED:** physical, production, IRD and live CBMS acceptance. **BLOCKED:** written legal approvals, host location, founder documents/custody and critical physical/security gaps. See [founder actions](FOUNDER-ACTION-CHECKLIST.md).

After every gate has independently evidenced closure, prepare a new decision record naming exact source SHA, artifact hash, permissions, host, responsible founder and rollback/recovery procedure. Do not reuse internal review invoice numbers as official numbers. No automatic enablement follows from this document.
