# PASALHO Lite supermarket readiness review · 1 January 2027

**Decision — continue practice and supervised shadow testing at one counter. Hold commercial rollout.** This assessment covers the A–G and founder review code at f60cdae1 plus this stability change. Main and production are outside the test. The two disposable Render branches received the dashboard changes and startup probes.

## What passed

- TypeScript validation and 184 automated tests across 36 files passed against isolated test infrastructure.
- The earlier Prisma transaction-start timeout was consistent with competing connection requests. The app now shares a Prisma pool per server process. One repeatable-read transaction supplies the dashboard and close preview. Payment grouping replaces five aggregate calls. PostgreSQL calculates totals and stock values and returns up to 20 exceptions with the full count. The transaction allows 5 seconds to acquire a connection and 10 seconds to execute. Pool demand still grows with process count. No production query trace established a sole cause.
- Render reported both new deployments live. Each boot checked an owner and two cashier dashboard reads concurrently against 500 products and 1,000 seeded receipts. The group finished in 4.400 seconds on Lite (3b2442f1) and 4.303 seconds on Founder (708fd869). The latter also passed owner authentication, referral enrollment and replay of an NPR 290 purchase with NPR 2.90 commission. These are server checks before traffic, excluding phone, page rendering and cold wake time.

### Cashier load

Two independent bursts used 20,000 SKUs and 100,000 synthetic historical receipts each. In each run three cashier identities sold different SKUs in 20 rounds alongside three simultaneous dashboard reads per round. All 60 sales, 60 same-key retries and 60 reads per run passed. Checks covered original receipt identity, payment and inventory effects, cash versus sales within the read snapshot and low-stock counts. Historical fixtures omit movements and are isolated from accounting tests.

| Local service metric | Run 1 | Run 2 |
| --- | ---: | ---: |
| Checkout p95 | 1,137 ms | 637 ms |
| Dashboard p95 | 1,027 ms | 632 ms |
| In-memory barcode p95 | 0.021 ms | 0.017 ms |
| Burst duration | 13.86 s | 9.26 s |

Both bursts met the two-second checkout target locally. Initial catalog loading still took 4.06 seconds in run 2. A pg deprecation warning during capacity testing flagged overlapping calls through the Prisma adapter. Trace the issuing operation before upgrading to pg 9. These short tests exclude physical drawers, shared-item rushes, browser latency and printing.

### Accounting and restore

A separate seven-day simulation used receiving at two costs, cash, electronic payments, returns, COD, loyalty, creator commissions, expenses, bank matching, repeat posting and day close. Inventory movements and loyalty matched balances. Each day closed at NPR 1,900 expected and counted. All seven variances and the trial balance difference were zero. Net sales were NPR 8,750, pre-tax result NPR 4,165 and closing inventory NPR 11,550 across 105 journal entries. No open, missing, changed or unmatched source checks remained.

PostgreSQL 17 custom backup took 686 ms. Atomic restore into a fresh database and verification took 8.364 seconds. All 54 public tables matched by count and content, including FounderLink. All 30 migrations were current. The restored dashboard showed the close and expected cash. Replaying a cash receipt returned the original ID with unchanged sale count. Writes were paused. Empty tables provide schema evidence only. This drill did not recover a failed host, process pending offline sales or prove a managed recovery point.

## Feature comparison and release gates

The benchmark uses public [IMS POS](https://imssoftware.com.np/product/pos-management/) and [Lite POS](https://imssoftware.com.np/product/lite-pos-management/) descriptions for inventory, billing, accounting and loyalty. [IMS](https://imssoftware.com.np/) describes its own billing credentials. [Distribution](https://imssoftware.com.np/product/distribution-management/) and [Sales Force Automation](https://imssoftware.com.np/product/sales-force-automation/) are separate offerings. There was no hands-on IMS test or independent verification of its claims. Priorities below reflect store risk. A missing feature in Lite does not establish inclusion in every IMS edition.

| Area | PASALHO evidence and status | Remaining work and acceptance |
| --- | --- | --- |
| Billing and tax | Partial. Internal receipts, refund trail and external invoice links. Native approved issuance unverified. | P0 before commercial billing. Confirm issuer and version, invoice numbers, tax and returns with the accountant. Match every receipt and credit to one approved document. |
| Inventory | Verified synthetic balances. Lot eligibility, earliest expiry, reservations, adjustments and counts are implemented. | P0. Count real opening stock by unit and lot, test expired and quarantined goods and reconcile valuation and movements before opening. |
| Cash and accounting | Verified simulated close, journal, bank and trial totals. Statements, CSV and period locks available. | P0. Sign opening balances and refund policy. Reconcile the actual drawer and deposits daily. Obtain first month-end review before expansion. |
| Electronic payment | Partial. Split tenders, references and manual statement matches. No automatic provider settlement. | P0 for enabled methods. Confirm on merchant device, reconcile fees and refunds, investigate duplicate references and delayed deposits. Keep unsupported methods disabled. |
| Continuity | Partial. Offline cash queue with replay and review, one active offline terminal. Tracked lots need online service. | P0. Rehearse network loss across close, power interruption, lost terminal, reprint and queue recovery without double posting. |
| Recovery and monitoring | Local restore verified. Health and reconciliation scripts exist. Managed failover and alert delivery untested. | P0. Restore managed backup to an isolated host, verify at most five minutes lost and first correct new checkout within one hour. Prove alert escalation and reconcile offline queues separately. |
| Checkout | Partial. Scan, hold, resume, promotions, return, shift handover and single drawer. | P1 before additional lanes. Test Windows scanner, printer and weighted labels, separate drawers and last-unit races. Run measured peak and double peak for one hour each. Require p95 scan at most 250 ms and checkout at most two seconds on site. |
| Purchasing | Partial. Orders, partial receipts, supplier returns, credits, ageing and replenishment suggestions. | P1. Match real supplier invoices, credits, pack conversions and balances. Test quarantine disposition. |
| Customers and loyalty | Accrual with NPR 500 carry-forward, member pricing and time-limited founder referrals. Redemption excluded. | P1. Verify eligibility cutoff, expiry, reversals and creator payout statement against independent records before paying. |
| Orders and reporting | Phone and WhatsApp COD workflow, dispatch stock deduction, daily reports and role checks. | P1. Reconcile failed deliveries, cancellations, owner visibility and exported totals with a full shift. |
| Branches and field sales | Missing by design. No multi-store consolidation, new warehouse transfer workflow, route planning or field attendance. | P2 only if expansion requires them. Retain one application and database for the pilot. |

## Reproduction and go/no-go

Use a disposable localhost test environment with Node 22, generated Prisma client and matching PostgreSQL tools. Follow [pilot instructions](PILOT_REVIEW.md). Run `npm run test:isolated`, `STORE_STRESS=1 npm run test:catalog-capacity` and `npm run test:week:restore` separately. Never use live store data for load generation. For sustained tests add STORE_MINUTES=60 and STORE_PEAK_PER_MIN at the measured per-lane peak.

The owner and deputy should record build, devices, peak rate, incidents and signed totals for 14 consecutive supervised trading days. Stop on missing receipts, duplicate payment, incorrect invoice, unexplained variance or failed recovery. Resolve the incident and reconcile before resuming. See the [counter card](COUNTER_CARD.md), [finance guide](FINANCE_OPERATIONS.md) and [inventory guide](INVENTORY_OPERATIONS.md).
