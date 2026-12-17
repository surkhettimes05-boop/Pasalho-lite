# Stage 3F CBMS integration foundation

## Official source review (16 December 2026)

- IRD, [CBMS API Technical Document For Software Developers](https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/), published 16 Jestha 2080. The linked [Central Billing Monitoring System API Documentation PDF](https://www.ird.gov.np/public/pdf/976029276.pdf) identifies itself as updated 14 October 2022 (2079 Ashoj 28). The document describes bill and bill-return submissions, supplied credentials, invoice identifiers, fiscal-year and amount fields, and numeric outcomes including success, duplicate, authentication failure and server failure. These are findings about that dated document, **not** approval to transmit.
- IRD, [CBMS taxpayer information](https://ird.gov.np/content/8979/cbms/), provides general context. It does not establish a current software certification or operating authorization for this application.

The dated PDF must be checked with IRD before a live adapter is designed. In particular, the currently accepted API revision, endpoint, transport security, authentication provision, payload schema, fiscal invoice and credit-note mapping, date and number formats, retry safety, duplicate semantics, acknowledgement proof, sandbox access, operating obligations and recovery procedure remain unverified. No statutory classification, invoice numbering or filing format is inferred from the PDF examples.

## Implemented boundary

Official issuance remains disabled. The only adapter accepts an explicit `CBMS_SIMULATION_ENABLED=true` in `APP_ENV=test`, an HTTP loopback URL ending `/mock/cbms`, and a synthetic token of at least 32 characters. It sends only an internal invoice ID, immutable document SHA-256 and stable request key to the local mock. These are **simulation fields**, not CBMS payload fields. No real taxpayer credentials, customer details, live URL or official payload is configured or sent. CI leaves the simulation flag unset except within disposable tests.

Every new review invoice and its outbox row are inserted in one PostgreSQL sale transaction. The invoice-to-outbox link is unique and the document hash is fixed. Pre-existing invoices are not silently backfilled; the Owner dashboard reports missing records for manual reconciliation. Append-only attempt rows record start/result, a bounded response hash, whitelisted simulated code and HTTP status. Raw response bodies, tokens and headers are not persisted. Manual notes and audit records are append-only. Runtime grants allow only necessary outbox state updates and evidence inserts; the migration role remains separate. PostgreSQL triggers reject terminal-state rewrites, identity/hash changes, evidence updates and deletion.

Queue workers claim with `FOR UPDATE SKIP LOCKED`, hold short leases and record attempts transactionally. A proven connection refusal before sending may retry up to four attempts with exponential backoff. A timeout, dropped connection, malformed response, authentication failure, duplicate response, unknown HTTP result or expired in-flight lease becomes **UNRESOLVED** with no automatic retransmission. A rejection becomes **REJECTED**. Late responses are preserved as separate evidence; they do not rewrite a resolved state. Owner/Admin can record a neutral review note but cannot requeue or change fiscal invoices from the dashboard.

## Local mock scenarios

`scripts/mock-cbms-server.mjs` binds to `127.0.0.1` with an in-memory synthetic token. Tests can select ACK, REJECT, AUTH, DUPLICATE, MALFORMED, ERROR, DROP or TIMEOUT. The mock never prints tokens or request bodies. It is not an official CBMS simulator.

## Approval gates before any eventual official connectivity

1. Obtain the current technical specification and written IRD clarification on every unresolved protocol question, including acknowledgement, duplicate and retransmission safety.
2. Confirm prescribed fiscal invoice, note, supplier-charged VAT amount and reporting formats. The latter two are carried forward from Stage 3E as unresolved regulatory gaps.
3. Complete legal and tax review, obtain taxpayer and software authorization, test credentials and approved non-production endpoint through a separately reviewed change.
4. Implement and independently validate the official adapter and field mapping against verified documents, including failure and recovery evidence, security review, role grants, backup/restore and certification tests.
5. Obtain explicit deployment and production authorization. This Stage 3F change supplies none of those approvals and cannot enable live transmission.
