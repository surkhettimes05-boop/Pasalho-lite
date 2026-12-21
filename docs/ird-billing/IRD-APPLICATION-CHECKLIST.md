# IRD application checklist — PASALHO Lite

**Stage 4D, 2026-12-16. Draft planning checklist only; no application prepared for submission or sent.** The [official source register](STAGE-4D-REGULATORY-VERIFICATION.md) and [requirements matrix](IRD-REQUIREMENTS-MATRIX.md) control every claim. The IRD public electronic-invoice index lists the 2074 procedure with fourth amendment; ask IRD whether a 2082 procedure or later circular supersedes it before relying on these steps.

## Gate 0 — Written clarification before architecture or expense

- [ ] Ask IRD for the **current consolidated** electronic-billing procedure, amendments, circulars, forms and versioned CBMS specification. Include the precise effective dates. The public index did not yield a 2082 edition.
- [ ] Ask whether PASALHO may apply **before the physical store opens**; what PAN/VAT, firm registration, premises, device and turnover evidence must exist first; and whether the software producer and taxpayer can be the same legal entity.
- [ ] Ask which taxpayer-specific registration/permission pathway applies if turnover is below the 2083 notice's **NPR 20 crore** threshold, or if IRD individually designates the store or cloud user for CBMS.
- [ ] Obtain written interpretation of Procedure §7 hosting conditions for PASALHO's one Next.js app, PostgreSQL and offline Windows terminal; identify the actual current database/server country and operator. Do not select a foreign host for official billing based on Stage 4C price alone.
- [ ] Obtain the official listing/permission **fee schedule**, payee/channel and receipts, or explicit written no-fee confirmation. No budget or purchase is approved.
- [ ] Obtain the rules for official fiscal-year/branch numbering, cancellation, offline outages, copies, abbreviated retail invoices, prescribed purchase/sales files, credit/debit notes, CBMS retries and software version upgrades. Do not implement assumptions.

## Gate 1 — Software producer listing (retrieved 2074 procedure §3, Annex 1 pp.8–9)

- [ ] Confirm PASALHO's legal software producer, PAN, company/firm registration and tax-clearance certificate; keep document copies outside Git and PR.
- [ ] Record exact software name, semantic version/build identifier, front-end and back-end technologies, supported equipment and user manual. Demonstrate only the version under application.
- [ ] Close matrix gaps for non-deletable DB/log archive, fiscal-year bill view, official first/copy print, cancellation/correction reports, Excel/XML/PDF export, authorized backup, IRD inspection and CBMS test. Preserve immutable historical records.
- [ ] Have the producer self-certify against the current IRD criteria and submit the current official Annex 1 or successor form to the **Director General, IRD, Lazimpat** only after founder approval. Request written listing number/version and publication evidence.
- [ ] Prepare the producer's consent letter to the taxpayer in Annex 2 form if still required. Ask whether own-use producer/taxpayer needs a separate letter.

## Gate 2 — Taxpayer permission (retrieved procedure §4, Annex 3 pp.11–13)

- [ ] Confirm competent office by the eventual PAN/jurisdiction. For a Surkhet-registered store, first contact [Inland Revenue Office Surkhet](https://ird.gov.np/office/inlandrevenueofficesurkhet/) (`iro-surkhet@ird.gov.np`, `083-524445/446`); IRD central `serviceird@ird.gov.np`, `01-5970081` can route the software-listing question. Recheck contacts before sending.
- [ ] Assemble taxpayer PAN/registration, store/branch address, central server and terminal locations, terminal count, device details, software listing/version, producer letter, system architecture, anti-tamper design, backup/recovery and manuals. Keep live credentials and customer data out of the package.
- [ ] Under the retrieved Annex 3, prepare a **synthetic** setup and 20 invoice examples in Excel, first/second copies, numbered reprints, detailed sales report, credit/debit note, cancelled invoice, audit trail and CBMS test-server materialized-view report. Ask IRD if pen drive remains acceptable/required and how they want test data transferred. Do not send samples or access CBMS without approval and issued test credentials.
- [ ] Schedule any inspection/demonstration with the tax/IT officer and obtain the office head's written Annex 4 permission or current equivalent naming the taxpayer, premises/branches, software version and conditions. No official issuance before both listing and permission.

## Gate 3 — Controlled operational acceptance after written decisions

- [ ] Have a qualified tax owner document actual SKU classifications, effective rates, supplier-charged VAT and legally eligible input credit from current law and invoices; do not bulk-classify existing products.
- [ ] Test approved invoice/print layouts on actual 58 mm/80 mm/A4 equipment where applicable; capture original/copy count, cancellations, returns and sequence across fiscal-year transition per written IRD instructions.
- [ ] Test Nepal-hosted runtime/database/backup arrangement, production role grants, log archive, six-year or other applicable retention, independent encrypted copy/key custody and restore with IRD access constraints. Founder must approve any major architecture or cost change first.
- [ ] Test the current IRD **sandbox** and acknowledgement rules with synthetic data and explicit permission. Keep live CBMS and official fiscal flags disabled until an authorized production cutover separately approved by founder and IRD.
- [ ] Obtain written signoff for software version, taxpayer permission, devices, premises, hosting and outage process. Record issued document identifiers and conditions privately; do not post PAN, credentials, keys or personal data to the public PR.

## Current disposition

| Status | Item |
| --- | --- |
| **VERIFIED PASS** | Official published 2074 fourth-amendment procedure, Annex 1–4 application paths, IRD contacts, VAT Act/Rules indexes, 2083 turnover notice and dated CBMS PDF were located. |
| **PARTIAL** | Review-only application, tax, audit, recovery and Windows evidence is linked in the matrix; it does not meet or prove official forms, hosting or CBMS requirements. |
| **FAILED** | No IRD listing or taxpayer approval exists in the reviewed evidence; do not issue official invoices. Cloudflare preview and Vercel account issues continue from Stage 4C. |
| **NOT TESTED** | IRD submission/inspection, live/sandbox CBMS, physical printer acceptance, production restore and store opening. |
| **BLOCKED** | Current procedure/2083 VAT interpretation; entity documents; fee, pre-opening and office answers; Nepal hosting; prescribed formats and offline rules; founder authorization to submit or spend. |

The [Nepali inquiry](IRD-OFFICIAL-INQUIRY-NEPALI.md) is **unsent**. Its recipient and questions should be reviewed by the founder and a Nepal tax adviser before any contact.
