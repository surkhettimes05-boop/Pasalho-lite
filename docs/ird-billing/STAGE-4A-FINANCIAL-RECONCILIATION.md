# Stage 4A synthetic operating-day financial reconciliation

**Command:** `npm run audit:stage4a:day` on audit commit `d9fd3e84ded089a6ab4910206172379499e105d2`. The command creates and removes a disposable local PostgreSQL database, applies 26 migrations, seeds the store and runs `scripts/stage4a-operating-day.ts`. No real customer, taxpayer, payment gateway or CBMS data is used. The synthetic taxable rate is **12.5%** solely to test arithmetic. The review gate is enabled only inside this test process and returns to its disabled default afterward.

## Source-to-ledger bridge

| Measure | Independent source calculation | Stored / report evidence | Difference |
| --- | ---: | ---: | ---: |
| Opening stock, four SKUs | 0 each | 0 each | 0 |
| Direct purchase receipt | 130 taxable + 20 exempt + 20 zero-rated + 20 unclassified = 190 units | one posted receipt and inventory movement per line; purchase gross NPR 7,500 | 0 |
| Taxable units after sales/return | 130 received − 112 sold + 1 returned = 19 | StockBalance 19; sum of immutable InventoryMovement deltas 19 | 0 |
| Exempt, zero-rated, unclassified units | 20 received − 1 sold = 19 each | Each StockBalance 19; each movement sum 19 | 0 |
| Sales | 2 initial review sales + 1 ordinary unclassified sale + 100 serial + 10 parallel = 113 | 113 Sale rows, 113 Payment rows, 113 day report rows | 0 |
| Gross cash sales | NPR 210 member mixed basket + NPR 25 ordinary unclassified = NPR 235 | cash sale payments NPR 235 | 0 |
| Mock electronic sales | 111 × NPR 100 = NPR 11,100 | 111 `QR_NON_CASH` payment records totaling NPR 11,100; no electronic gateway call | 0 |
| Total sales gross | NPR 235 + NPR 11,100 = NPR 11,335 | sales register gross NPR 11,335 | 0 |
| Partial refund | one original discounted taxable line = NPR 90 | one return; Payment.refundedAmount NPR 90; cash refund movement NPR 90 | 0 |
| Net sales after refund | NPR 11,335 − NPR 90 = NPR 11,245 | sale/return source bridge; no sale row rewritten | 0 |
| Review invoices | 113 sales − 1 gate-off unclassified sale = 112 | 112 immutable invoices; series counter 112; numbers 1–112 with zero gaps/duplicates | 0 |
| Review invoice gross | NPR 210 + NPR 11,100 = NPR 11,310 | sum immutable invoice gross NPR 11,310 | 0 |
| Review gross VAT | mixed basket NPR 10 + 111 lines × NPR 11.11 = NPR 1,243.21 | sum immutable invoice tax snapshots and VAT review report NPR 1,243.21 | 0 |
| Original-snapshot return VAT | NPR 10.00 | immutable proportional tax adjustment / credit note NPR 10.00 | 0 |
| Review VAT after note | NPR 1,243.21 − NPR 10.00 = NPR 1,233.21 | review report net VAT NPR 1,233.21 | 0 |
| Mock CBMS outbox | one per review invoice | 112 transactional outbox rows | 0 |
| Expected cash close | opening NPR 1,000 + cash sales NPR 235 − refund NPR 90 − expense NPR 20 = NPR 1,125 | daily close expected/actual NPR 1,125; variance NPR 0 | 0 |

The test also replays the purchase receipt and mixed sale with the same idempotency keys and verifies identical IDs. A cashier's tax-classification change fails. An unclassified review checkout creates no sale. Direct invoice update/delete and tax-rate version update fail. The report is built from immutable review snapshots; the ordinary unclassified sale remains visible as unclassified, not silently classified. The source review report's discrepancy list and sequence missing/duplicate counts are asserted empty.

## Capacity and limits

The original provisional threshold was sequential p95 ≤2,000 ms, ten parallel checkouts ≤10,000 ms with at least eight accepted, report ≤5,000 ms and process peak RSS ≤1,024 MB. The original three immediate retries accepted only **5/10** concurrent checkouts; an initial bounded retry passed 10/10 once but accepted only **8/10** on a later run. The criterion was tightened **before the final run** to require 10/10 in ≤15,000 ms. With 16 bounded attempts and delay, the final isolated run passed: sequential p50 **73 ms**, p95 **95 ms**, max **392 ms**; ten-checkout batch **4,716 ms**; 113-row report **269 ms**; peak RSS **280 MB**; PostgreSQL database **14 MB**. The final report asserted zero discrepancy signals and zero missing/duplicate internal review numbers. These short isolated measurements do not establish target hardware latency or sustained production capacity.

## Recovery evidence

The separate isolated recovery drill matched 41 table counts and digests / 148 source rows, including fiscal, audit, CBMS and offline evidence. Latest encrypted backup took **634 ms** and isolated restore plus reconciliation **4,895 ms** while other local tests ran. Wrong key, corrupted ciphertext and duplicate restore were rejected. No production backup frequency or elapsed RPO/RTO was established.
