# PASALHO Lite supermarket review

**Release decision — keep this branch in review.** The current scope is one store, one Next.js application and one PostgreSQL database. The changes do not authorize commercial billing or establish IMS parity.

| Phase | Implemented or exercised | Remaining work |
| --- | --- | --- |
| A · Baseline | Clean migration, seeded operating day, browser and offline checks | Rehearse migration against a sanitized copy of existing store data and reconcile opening balances |
| B · Transaction integrity | Replay preserves loyalty intent on new sales. Closed days block new POS sales, COD collections and returns. COD refunds apply the discount once. | Test power interruption and simultaneous close and sync on real terminals |
| C · Register | Single-drawer shifts, handovers, owner approval, one active offline terminal, print audit, recovery and monitoring scripts | Windows hardware qualification, live monitoring and managed backup verification |
| D · Inventory | [Stock control](INVENTORY_OPERATIONS.md), purchase orders, lot trace, counts, credits, ageing and reorder suggestions | Store pilot, valuation review and quarantine disposition policy |
| E · Checkout | [Checkout](CHECKOUT_OPERATIONS.md), hold and resume, receipt lookup, unit checks, offers, cash/card/QR splits, returns and statement review | Approved merchant integration, scale label testing and supervised cashier trial |
| F · Financial review | [Finance review](FINANCE_OPERATIONS.md), journal posting, locks, bank matches, account statements, contribution, creator payments and CSV | Signed opening balances, official issuer and tax approval, real trading period reconciliation |
| G · Reliability | [Release drills and remaining gaps](PILOT_REVIEW.md), simulated week, queue replay, restore comparison and owner pilot log | Managed recovery, sustained store load, device and outage drills, operator training, 14 supervised trading days and first month-end |

## Operating decisions to review

- Cashiers check electronic receipts on the merchant device. The owner reconciles statements. Refunds use remaining cash, then card, then QR. Confirm this order before rollout. Complete electronic payouts separately. Supplier settlements record payments made outside the app.
- Start lot tracking at zero stock. Use single or multiple lot allocations per receipt line. Sell earliest eligible expiry first. Tracked products require online checkout. Keep returned goods separate. Outbound adjustments consume quarantine first, so check the affected lots before posting.
- Treat contribution as an estimate. Review omitted offline or uncosted rows separately. Do not fill missing historical cost from today's product price.

## Evidence and release procedure

The isolated day received 10 units at NPR 100 and 10 at NPR 120. The POS cost snapshot was NPR 110. After POS, return and COD activity, stock was 15 and expected and counted cash were both NPR 1,900. A fresh cash sale after close failed with CASH_DAY_CLOSED and created no sale.

The optional STORE_STRESS=1 catalogue test used 20,000 products, 100,000 synthetic sales and 60 checkouts in groups of three on different products. Local service checkout p95 was 45.2 ms. This excludes browser, printer and network latency. The synthetic history omits stock movements and must never feed financial reconciliation. Use only a fresh disposable test database.

1. Snapshot staging and prove recovery first. Compare inventory, open supplier balances, cash, returns, loyalty and commissions before and after the four migrations dated 20261230. The local copy check covered 36 table counts and selected totals. It did not exercise managed backup recovery.
2. Run the integration suite and operating day on isolated databases. Repeat with store devices and verify receipts, cash, QR references, lot totals and offline replay independently.
3. Stop on any duplicate payment, unexplained variance, missing movement or failed recovery. Preserve the transaction history and reconcile any writes after the snapshot before attempting rollback.
4. Obtain owner and accountant approval for refund rules, costing and billing. Conduct a supervised pilot before considering a wider release.

See the [register operating and recovery guide](REGISTER_OPERATIONS.md) for Phase C, including the required pre-migration terminal check.

## Phase B verification and handover

Use Reports as the owner at each daily close. The current exceptions cover all dates, so a missed posting from yesterday remains visible today. Running the report takes a consistent read-only snapshot. It does not change stock or award points.

- Check movement balances, active reservations and lots. Compare cumulative returned units to the original line, then compare physical stock to restocked quantities. A refund alone never restores stock.
- Match payments to sales and delivered orders, including cumulative refunds and the cash component of split refunds. Check account points and spend remainders against the loyalty ledger, then compare earned spend and creator commissions to net merchandise by source. A frozen loyalty ledger can leave a refund awaiting review. Preserve the original entries.
- Open flagged receipts. Unknown eligibility means historical data cannot prove whether points were due. A missing expected earn requires investigation. Use the original sale key for retries. Never create another sale to correct points.
- Compare current catalogue reference and weighted stock values on the same inventory snapshot. Catalogue cost remains the member pricing floor. Weighted average values physical stock and supplies sale and dispatch cost. Receipt cost includes bonus units in the denominator. Unknown cost stays unknown. Offline cost at sync is provisional. Have the accountant verify these policies against store invoices before cutover.
- A cross-day offline upload goes to review. Compare the signed receipt, original transaction date, sync time, stock and physical cash. If the original day is closed, only the owner can reopen it with an audited explanation. Record evidence, post the original sale once, recount and close again. If cash was actually returned, use the supervised cash refund path. Preserve both close snapshots.

The isolated operating day rejects new sales, returns and expenses after close. The offline integration test races an upload with close, checks the persisted drawer, blocks COD collection after close and tests owner-authorized recovery. A separate test receives 100 units each at NPR 100 and NPR 150, sells 100 at NPR 180 and verifies NPR 12,500 remaining value and NPR 5,500 contribution. The COD tests use a receipt cost of NPR 95 and catalogue cost of NPR 120 to verify partial returns and failed-delivery recovery.

Outstanding external checks include a power interruption on the actual registers, a multi-terminal close with the store network disconnected, and accountant approval against existing valuation records.
