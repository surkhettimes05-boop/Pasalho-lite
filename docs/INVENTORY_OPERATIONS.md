# Phase D · inventory and supplier operations

Open **Stock control** from Inventory or Receiving. The owner manages profiles, purchase orders, supplier credit and approvals. Warehouse staff can receive a delivery and submit a blind count. Cashiers can scan approved pack codes at the online POS. No external payment, tax filing or purchasing service is connected.

## Prepare products

1. Choose the stock unit first. For a product sold individually, receive and count individual units. An online scan of a carton containing 12 adds 12 stock units at the current unit price. The existing main barcode and SKU still add one. An alias with a multiplier of one works as an additional barcode. Use the base barcode for offline sales.
2. Enter the exact SKU in Stock control. Set the brand, parent of the existing category, variant group, shelf, tax classification, lead time and minimum reorder size. Tax classification is descriptive. It does not determine statutory tax. The group links related SKUs without merging their balances.
3. The CSV and XLSX importer accepts optional Brand, Parent Category, Variant Group, Tax Class, Shelf, Lead Days and Reorder Qty columns. Format barcode cells as text. Check row errors before committing. Add pack codes in Stock control after import. Existing imports retain the old required fields.

## Order and receive

- Choose an SKU and supplier together. One purchase order covers one SKU. Order each additional SKU separately. A single delivery may combine orders from the same supplier. Choose an open order on the receiving line or keep Direct receipt selected. Confirm the current unit cost and quantity. A partial delivery leaves the remainder open. Orders cannot be overfilled. Cancel the remainder if the supplier cannot deliver.
- Set credit days on the supplier. At receiving, choose the terms checkbox or an explicit due date. Either option requires an invoice number. A direct receipt without either option records stock without creating a payable. For a reliable non-credit invoice, check the unique reference option. A delivery note can be reused when the option is off. Check existing invoice history before relying on the new flag.
- Enter paid and bonus units separately. The line discount is an amount in NPR. Supplier freight is apportioned across discounted lines by value using cumulative rounding to two decimal places. Freight is part of the tracked invoice. The landed cost per stock unit includes the bonus units in the denominator.
- Enable expiry tracking at zero stock. For multiple lots, leave the two single-lot fields empty. Enter one row for each lot, for example `LOT-A, 2030-03-01, 6`. Lot quantities must add up to paid plus free units. Each code must be distinct within the receipt line. Review the original allocations on the receipt. Use Reports for the 30, 60 and 90 day lists and select an SKU for the lot trace. Expired and quarantined stock remains outside saleable units. Tracked products stay out of offline billing.

## Count and reconcile

Start one count per SKU or tracked lot. Record a physical count at the stated cutoff. If trading continues, use a separate movement log to bring the physical count back to the cutoff. The system preserves posted movements after that cutoff when applying the difference. For example, if the book showed 10, staff counted 9 and 2 more sold, posting adjusts 8 to 7. Do not subtract those sales from the submitted 9.

The entry form hides the expected quantity. When the absolute variance exceeds the threshold, repeat the count. The recount becomes the proposed result. The owner checks the reason and approves once. Negative adjustments cannot consume reserved units. Use separate damage, theft and expiry reasons. Counts do not release quarantined stock. Inspect the stock control audit entry for movement since cutoff and resulting quantity.

## Supplier returns and balances

Open the original purchase receipt. Enter the units, original lot where applicable and supplier credit reference. The operation records both physical removal and credit. Credit uses the discounted merchandise value divided across paid and free units. Freight stays on the invoice. The system does not move cash. Verify the supplier accepts this policy before live use.

The statement lists invoice values, payments, credits, net balances and overdue ranges. Compare the signed supplier balance with the ledger. Apply each cash or bank payment to the intended receipt. Credits beyond a settled invoice and credits on direct receipts appear as negative balances. They require manual supplier agreement and are not automatically redistributed across invoices. Reorder suggestions use 30-day net sales, lead time, minimum stock, eligible units less reservations and open orders. Review them before ordering.

## Upgrade rehearsal

Use a restored staging copy first. Apply the register migration before the inventory migration and regenerate Prisma. Verify the restore comparison, legacy receipts, duplicate reference handling, lot totals and inventory movement totals. Review these assumptions with the store and accountant, especially freight, credit notes, tax classification and ageing. Pilot with a real invoice, physical count, supplier statement and pack scanner before production.
