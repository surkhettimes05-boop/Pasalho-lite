# Checkout review for one store

The online register uses the existing application and PostgreSQL database. Keep the branch in review until the store signs off on hardware, merchant procedures and refund policy. No bank connection, money transfer or tax certification is included.

## Cashier workflow

1. Open a shift. Use F2 to scan. F4 holds or restores one anonymous basket in the same cashier tab. A held basket reserves no stock. Recheck quantities and prices after restoring. F9 searches by receipt number in a separate tab. Use the full number when possible.
2. Enter whole units for packaged items. For measured products enter up to three decimal places in the displayed unit. There is no automatic unit conversion. Keep loose goods out of the pilot until the actual scale, barcode format, decimal position, tare and printed receipt have been checked against known weights. Scale label decoding is disabled.
3. Review the displayed price and winning offer. Use F8 to reach payment. Choose cash, card, QR or split. Enter the cash and card shares for a split. QR takes the remainder. Use zero cash for card plus QR. Leave cash handed over blank for exact payment.
4. Verify each electronic payment on the merchant device and record its transaction reference. Never enter a PIN, card number or customer account information. The sale records collection immediately. Electronic settlement remains pending until the owner reconciles it.
5. For an NPR 2,305 sale enter cash 1,000 and leave card blank. QR should show 1,305. With 1,500 handed over, give 500 change. The drawer increases by 1,000. Check the receipt before retrying a timeout. Never take a second payment to clear a pending entry.
6. Record returns against original sale lines. Partial refunds use the original discounted price. The allocation order is remaining cash, then card, then QR. Give only the cash share from the drawer. Verify the original transaction and complete electronic refunds separately through the merchant channel. Escalate disputed or reversed payments before paying out.

Offline checkout stays cash only. Use online checkout for offers, membership, fractional quantities and tracked lots.

## Owner controls

Open **POS → Offers and settlements**. Create a fixed discount per target unit with a quantity threshold and Nepal start and end times. A companion SKU unlocks the discount for all eligible target units when present. This bundle rule does not match pairs or reprice retained items on a return. A funding supplier identifies the agreement for review. Collect reimbursements separately.

The lowest eligible price wins. Member prices win ties. Promotions do not stack. The minimum offer price is the higher of product cost and store average cost, with no override. Stop the offer if the supplier withdraws funding. Verify commission and refund results with a sample member before launch.

## Daily reconciliation

Choose the merchant statement date and click **View day**. Upload or paste verified rows in event order. Use a single merchant feed, a stable event ID for each change, uppercase method and state, and a positive NPR amount. The file takes up to 500 plain rows, 150 KB, with no quotes or thousands separators. Event IDs and references use 3–80 letters, digits, dots, hyphens or underscores. Matching ignores letter case in identifiers.

```csv
event,method,reference,amount,state
EV101,QR,TX123,1305.00,CONFIRMED
EV102,CARD,TERM730,500.00,FAILED
EV103,CARD,TERM730,500.00,CONFIRMED
```

- Compare daily register totals with the merchant report. Review open items across days. The daily confirmation total counts new matches only. Exception amounts sum events and can include several events for one payment.
- Reimporting identical events is safe. A changed event with a reused ID rejects the batch. Check unmatched references, amount differences and invalid transitions against the original receipt. Preserve the original event and use a new verified correction event. Historical electronic payments without references remain LEGACY for manual review.
- A pending payment may be confirmed, failed or reversed. A failed payment may later succeed. A confirmed payment may reverse or be marked refunded. Reversals and refunds are terminal. REFUNDED requires the full amount of that tender to have been allocated in returns. Track partial electronic payouts separately until fully refunded.
- Investigate failed and reversed entries with the merchant. These events leave the original sale, stock, drawer and commission history intact. Reconcile provider fees and net deposits outside this report.

Before rollout, rehearse the migration on a sanitized store copy, check opening balances and legacy refunds, compare a restored backup, and obtain approved provider access and a verified statement format. Disable sales during migration. Restore the pre-upgrade backup and matching application version together if validation fails before reopening.
