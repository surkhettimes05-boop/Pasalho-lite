# Phase F · Store finance review

Open **Reports → Finance and accounting** as the owner. Keep this ledger in review until a qualified Nepal accountant signs off on a full trading period. The application does not issue an approved tax invoice, calculate tax or submit a return. Use one official issuer. Do not independently post both these journals and the same transactions from another accounting system.

## Release record

Obtain written decisions before commercial use. Attach evidence to the store release record for the exact build and configuration. The following items are open.

| Decision | Reviewer | Evidence required |
| --- | --- | --- |
| Accounting authority and opening balances | Owner and accountant | Signed chart, statement and stock count, outstanding supplier and creator balances, bank and drawer totals |
| Billing eligibility | Accountant and relevant authority or approved provider | Approval or applicability confirmation for the exact version, location and issuer |
| Tax and document rules | Accountant and issuer | Tax classifications, rates, samples, numbering, dates, return and credit note procedure |
| Record protection | Owner and accountant | Retention period, export, correction procedure and successful restore |
| Period acceptance | Accountant | Source comparison, unmatched items, signed trial balance, bank statement, profit and loss, stock and cash checks |

## Run a period

1. Select inclusive Nepal dates up to 366 days. For migration work through history in order, avoiding duplicate opening entries. Reconcile old stock and transfers before accepting an opening. Historical warehouse transfers are outside the single-store posting model.
2. Review **Sales** and **Invoices**. Link an externally issued document by source, unique document ID and exact gross amount. Include the issuer and fiscal series in the ID. Never use this link as proof of tax approval. Compare every unlinked and provider-only document against the issuer's register. Linking records evidence without contacting the issuer.
3. Post eligible events. Each source effect produces a fixed journal key and one positive amount with distinct debit and credit accounts. Repeating the import skips posted keys. Check **Sources** for the original and posted amounts and dates. **Unposted** includes older events through the selected end date. Export each tab separately. CSV exports include the period, checks, financial summaries and account totals, with up to 20,000 detail rows. Oversized exports fail explicitly.
4. Investigate missing valuations using the original purchase or stock evidence. Resolve with the total amount and a traceable explanation. This posts a journal only. It preserves the underlying unknown cost in stock and contribution reporting. Never substitute today's catalog price. Investigate changed source entries before proceeding.
5. Reconcile the drawer to the signed close. Reconcile the Merchant balance to the merchant statement and the actual bank deposit. A bank credit can debit Bank and credit Merchant. Record fees separately. For each **Bank** journal line enter its unique statement line ID, direction and exact amount. Check the bank statement independently for missing lines, grouped deposits and fees. A match records evidence only. Never send funds from this screen.
6. Review **Creators**. Pending and matured amounts include their respective reversals. Reversed is informational. Outstanding equals matured less settled. Only record a completed external bank transfer with a unique reference on the current day. Verify the beneficiary and statement independently. This reduces available earnings. No automatic payouts or loyalty redemption are enabled.
7. Check debit and credit totals, the balance difference, net sales, gross profit, overhead, stock valuation, outstanding payables and cash movements. Review clearing accounts, provisional transactions, rounding and negative balances. Reconcile purchase invoices separately from supplier payments. The financial statements exclude unposted events and can be incomplete even when debits equal credits.
8. Lock only after review. The lock covers every date through the selected past date. Missing postings, changed source amounts or account pairs and unmatched bank entries block the lock. A later operational event for a locked date appears in Unposted. Use evidence to post its exact amount in an open period. A reversal swaps the original accounts once on the selected open date. If a correction is necessary, add a documented replacement. Neither action rewrites the source or the locked period. Review bank and invoice matches carefully before saving because their IDs are permanent.

## Reading the figures

- The trial balance shows period movements and cumulative closing balances, positive for debit balances. The balance sheet includes cumulative results in equity. Profit and loss uses gross recorded prices before any separate tax adjustments. Cash flow shows net changes in cash and bank. This is a management summary without statutory cash-flow classifications.
- Purchases with due dates create payables. Others use PurchaseClearing until the actual funding source is evidenced. Drawer opening counts do not create recurring income. Cash additions and unclassified payouts use Suspense. Clear these explicitly. Supplier cash payouts and customer refunds post once from their underlying records.
- POS records cash and merchant receivables separately. An electronic confirmation does not prove a bank deposit. COD dispatch moves cost into Transit. Delivery recognizes sales and releases cost. Restocked goods reduce cost at original valuation. Lost or damaged recoveries require review. Supplier returns record credit and inventory cost separately through StockVariance.
- Operational amounts use event dates. Average basket includes completed POS and delivered COD totals before refunds. Repeat customers have at least two identified purchases within the range. Contribution excludes delivery revenue, provisional offline lines and missing costs. It uses original movement costs and current catalog groupings. Whole journal effects round to paisa, so compare rounding differences against unrounded line costs.
- Stock and creator snapshots are current even on a historical report. Stockouts use available units. Stock age is time since the latest receipt. Use lot trace for expiry. Unit turnover uses net units divided by average opening and closing units from store movements. Compare like units. Payables show days past due at period end. Negative days indicate time remaining.
