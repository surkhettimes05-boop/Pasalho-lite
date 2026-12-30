# PASALHO Lite supermarket review

**Release decision — keep this branch in review.** The current scope is one store, one Next.js application and one PostgreSQL database. The changes do not authorize commercial billing or establish IMS parity.

| Phase | Implemented or exercised | Remaining work |
| --- | --- | --- |
| A · Baseline | Clean migration, seeded operating day, browser and offline checks | Rehearse migration against a sanitized copy of existing store data and reconcile opening balances |
| B · Transaction integrity | Replay preserves loyalty intent on new sales. Closed days block new POS sales, COD collections and returns. COD refunds apply the discount once. | Test power interruption and simultaneous close and sync on real terminals |
| C · Register | Denomination counts, offline terminal checks at close, cash plus QR sales and partial refunds | Cashier shifts, drawer handover and independent QR settlement reconciliation |
| D · Inventory | Bonus units, moving average cost, expiry allocation, return quarantine, supplier credit and partial settlements | Purchase orders, supplier returns, blind stock counts, lot selection and quarantine disposition |
| E · Checkout | Anonymous cart hold in the current tab, local member pricing and creator commission rehearsal | Durable held carts, unit conversion, promotions, hardware and cashier trials |
| F · Financial review | Cost snapshots, owner contribution and exception reports, cash effects of supplier payouts | Accountant review, full ledger and tax invoice validation |
| G · Reliability | Synthetic capacity exercise, browser checkout, offline HTTP replay, local database copy comparison | Managed backup recovery, sustained peak load, real equipment, network failure and supervised live pilot |

## Operating decisions to review

- Cashiers manually confirm QR receipts. Split refunds consume the remaining cash component first. Confirm this policy with the owner before rollout. Staff must complete and verify any QR refund separately. Supplier settlements record payments made outside the app.
- Start lot tracking at zero stock. Receive one lot per product per receipt. Sell earliest eligible expiry first. Tracked products require online checkout. Keep returned goods separate. Outbound adjustments consume quarantine first, so check the affected lots before posting.
- Treat contribution as an estimate. Review omitted offline or uncosted rows separately. Do not fill missing historical cost from today's product price.

## Evidence and release procedure

The isolated day received 10 units at NPR 100 and 10 at NPR 120. The POS cost snapshot was NPR 110. After POS, return and COD activity, stock was 15 and expected and counted cash were both NPR 1,900. A fresh cash sale after close failed with CASH_DAY_CLOSED and created no sale.

The optional STORE_STRESS=1 catalogue test used 20,000 products, 100,000 synthetic sales and 60 checkouts in groups of three on different products. Local service checkout p95 was 45.2 ms. This excludes browser, printer and network latency. The synthetic history omits stock movements and must never feed financial reconciliation. Use only a fresh disposable test database.

1. Snapshot staging and prove recovery first. Compare inventory, open supplier balances, cash, returns, loyalty and commissions before and after the four migrations dated 20261230. The local copy check covered 36 table counts and selected totals. It did not exercise managed backup recovery.
2. Run the integration suite and operating day on isolated databases. Repeat with store devices and verify receipts, cash, QR references, lot totals and offline replay independently.
3. Stop on any duplicate payment, unexplained variance, missing movement or failed recovery. Preserve the transaction history and reconcile any writes after the snapshot before attempting rollback.
4. Obtain owner and accountant approval for refund rules, costing and billing. Conduct a supervised pilot before considering a wider release.
