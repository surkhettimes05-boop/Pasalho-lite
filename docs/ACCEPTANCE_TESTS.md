# Pasalho Lite V1 — Acceptance Tests & Release Gate

Current D-028 gate: posting a supplier receipt adds one immutable movement and
the exact quantity to store stock; a retry adds nothing; POS can then sell that
stock without a transfer. Historical warehouse/transfer tests below are legacy.

## 1. Rule

A feature is not VERIFIED PASS because code exists. It passes only when an automated test, integration test, or documented manual release test proves the required behavior.

Use these statuses:

- VERIFIED PASS
- PARTIAL
- FAILED
- NOT TESTED
- BLOCKED

## 2. Product and pricing

### AT-PROD-001 Unique SKU

Given an existing SKU
When another product is created with the same SKU
Then creation is rejected.

### AT-PROD-002 Unique barcode

Given a barcode assigned to one product
When another product uses the same barcode
Then creation is rejected.

### AT-PROD-003 Historical price integrity

Given a product sold at NPR 100
When selling price later changes to NPR 120
Then the historical sale line remains NPR 100.

### AT-PROD-004 Inactive product

Given an inactive product
When cashier attempts a new POS sale/order
Then it cannot be added/finalized.

## 3. Store receiving

### AT-REC-001 Post receipt

Receive 100 units of SKU A directly into the store.

Expected:

- one posted receipt
- one PURCHASE_RECEIPT movement +100
- store onHand +100
- ledger and projection agree

### AT-REC-002 Retry receipt

Replay the same receipt-post command.

Expected:

- no duplicate movement
- store remains 100
- no duplicate posted receipt effect

## 4. Transfers

### AT-TR-001 Dispatch

Warehouse has 100.

Transfer 20 to store and dispatch.

Expected:

- warehouse onHand = 80
- store onHand unchanged
- transfer = DISPATCHED
- one TRANSFER_OUT movement -20
- 20 represented as in transit

### AT-TR-002 Replay dispatch

Repeat dispatch command.

Expected warehouse stays 80 and no duplicate movement.

### AT-TR-003 Receive

Receive the dispatched transfer.

Expected:

- store onHand increases by 20
- transfer = RECEIVED
- one TRANSFER_IN +20
- in-transit cleared

### AT-TR-004 Replay receive

Repeat receive command.

Expected store quantity does not increase again.

## 5. POS

### AT-POS-001 Cash sale

Store has 20 units.

Sell 3 units for cash.

Expected:

- finalized sale exists
- correct sale lines and total
- payment PAID
- one POS_SALE movement -3
- store onHand = 17

### AT-POS-002 Server pricing

Enroll a Lite member and activate a SKU/tier/POS member price. Change the POS customer,
cart, and quantity, then attempt to submit a browser-supplied price, discount,
or membership tier.

Expected: the production POS route automatically requests a fresh quote for
each valid change, exposes no manual price/discount/tier control, and rejects
tampered pricing fields at the server boundary. Lite creates
and validates the signed quote; the sale uses its regular/applied prices,
discount, promotion and membership snapshots, quote ID, currency, and
pricing-rule version.

### AT-POS-009 Membership display and receipt

Test guest, active registered, active Founding 1,000, and suspended/ineligible
customer flows. Lookup by phone, remove/change the customer, and change item
quantity. Verify the displayed member number, tier/status, masked phone, per-line
savings, promotion, and totals come from verified customer data and the latest
quote. Print/open the actual production POS receipt.

Expected: guests and ineligible members receive regular pricing; active members
receive only Lite-issued pricing; customer/cart changes replace the quote;
receipt snapshots retain the original membership/promotion and applied price.
No cashier action can assign Founding 1,000 or alter a price/discount.

### AT-POS-006 Quote validation and idempotency

Try an expired quote, wrong channel/customer/cart, and replay the quote into a
different sale. Retry validation for the original sale reference.

Expected: invalid, mismatched, expired, and replayed quotes are rejected; an
idempotent retry for the same sale does not duplicate the sale or quote effect.
An expired quote disables checkout in the POS and is rejected by the server.

### AT-POS-007 Website unavailable

Make the Modern Trade website unavailable during quote and finalization.

Expected: Lite still quotes and finalizes using its own catalog and member
rules. One sale, payment, inventory effect, loyalty effect, and eligible creator
commission are recorded, with no network call to the website.

This test applies to ordinary online POS. D-022 offline cash checkout uses a
previously owner-approved Lite regular catalog snapshot and has its
own acceptance criteria in `docs/OFFLINE_POS.md`.

### AT-POS-008 Member rule validation

Try an unknown/inactive SKU, member price above regular or below cost, wrong
tier/channel, expired rule, and a changed catalog price after quoting.

Expected: invalid rules are rejected; ineligible carts use regular price;
stale quotes are rejected; historical receipts retain their original price.

### AT-OFF-001 Authorized offline cash sale

Provision a terminal online with an active cashier and an owner-selected SKU
whitelist from Lite regular catalog prices. Disconnect internet and
backend. Scan a whitelisted SKU, tender cash, and complete a whole-unit sale.
Expected: encrypted signed sale is committed to persistent local storage,
local stock decreases, and a provisional receipt can be printed. QR,
customer/member, promotion, COD, refund and return operations are unavailable.

### AT-OFF-002 Browser restart and repeated sales

Complete several local sales, refresh and restart the browser while offline,
unlock with the terminal passphrase, and inspect history. Expected: every sale
and receipt remains, pending state resumes, and reprinting does not create a
new transaction.

### AT-OFF-003 Reconciliation and replay

Reconnect, then retry each signed sale, including after an interrupted request
and a database outage. Expected: one server Sale, Payment, POS_SALE movement per
line, no anonymous loyalty effect, matching daily cash close, and exactly one
business effect per transaction ID. No local `SYNCED` status before a matching
committed server acknowledgment.

### AT-OFF-004 Conflicts and policy changes

Have two offline terminals sell the same last unit; also test an online order
consuming stock, a price change, snapshot expiry, cashier permission change,
device revocation, and a closed operating day. Expected: original approved
regular price is retained, no negative server stock, and unresolved cash/stock
effects are visible as `CONFLICT` or `REQUIRES_REVIEW` with audit evidence.

### AT-OFF-005 Storage and hardware failure

Deny persistent storage, exhaust quota, lose the device, and test the actual
store scanner and printer. Expected: no local completion when storage cannot
commit; device-loss recovery follows the runbook; unsupported printing is
reported rather than claimed compatible.

### AT-OFF-006 Owner conflict and cash settlement

For a signed conflict or review receipt, verify the owner sees the original
payload hash, receipt total, reason and items. Reject cashier resolution,
altered amount, changed decision and duplicate effects. With counted and
adjusted stock, post the original sale once with one cash payment and the
required immutable inventory movements. For a physically refunded receipt,
record equal cash-in and refund-out movements with witness evidence and no
sale. Prevent close of the original operating day while a known receipt is
unresolved. Retry the terminal acknowledgment and confirm `SYNCED` or
`REFUNDED` without changing the original receipt.

### AT-POS-003 Insufficient stock

Store available stock = 2.

Try to sell 3.

Expected sale rejected and no partial records created.

### AT-POS-004 Retry finalization

Replay finalization with same idempotency key.

Expected one sale, one payment effect, one inventory deduction, one loyalty effect.

### AT-POS-005 Anonymous customer

Finalize POS sale without customer.

Expected sale succeeds but no loyalty is earned.

## 6. Loyalty

### AT-LOY-001 First threshold

Identified customer spends NPR 500 eligible amount.

Expected:

- +1 point
- remainder = 0
- one EARN ledger entry

### AT-LOY-002 Remainder carry

Customer spends NPR 300 then NPR 250.

Expected:

- after first: 0 points, remainder 300
- after second: +1 point, remainder 50

### AT-LOY-003 Multi-point earning

Customer with remainder 50 spends NPR 1,450.

Expected total qualifying amount 1,500, +3 points, remainder 0.

### AT-LOY-004 Retry protection

Replay an already finalized eligible sale.

Expected loyalty is not earned twice.

### AT-LOY-005 Return reversal

Customer earns points, then eligible value is refunded.

Expected qualifying spend and points are reversed according to the loyalty ledger and cannot remain incorrectly credited.

### AT-LOY-006 Ledger reconciliation

Expected LoyaltyAccount.pointBalance equals sum of LoyaltyTransaction.pointsDelta.

## 7. COD orders

### AT-COD-001 New order

Create NEW order for 2 units.

Expected:

- no reservation
- no inventory movement
- onHand unchanged

### AT-COD-002 Confirm

Confirm order for 2 with store onHand 17.

Expected:

- reserved = 2
- available = 15
- physical onHand remains 17
- active reservation exists

### AT-COD-003 Pack

Mark PACKED.

Expected no inventory movement and quantities unchanged.

### AT-COD-004 Dispatch

Dispatch order.

Expected:

- reservation CONSUMED
- reserved decreases by 2
- one COD_DISPATCH movement -2
- physical onHand becomes 15
- status DISPATCHED

### AT-COD-005 Dispatch replay

Replay dispatch.

Expected:

- onHand stays 15
- one deduction movement only
- reservation is not consumed twice

### AT-COD-006 Deliver

Mark delivered and record COD collected.

Expected:

- status DELIVERED
- payment PAID
- no new inventory movement
- onHand remains 15
- loyalty posted once

### AT-COD-007 Delivery replay

Replay delivery/collection command.

Expected no duplicate payment or loyalty.

### AT-COD-008 Cancel confirmed order

Confirm order, then cancel before dispatch.

Expected reservation RELEASED, reserved decreases, physical stock unchanged.

### AT-COD-009 Cancel after dispatch

Attempt silent cancellation after dispatch.

Expected operation rejected or redirected into explicit return/recovery flow.

### AT-COD-010 Authoritative member price

Create a COD order for a verified active member with an activated promotion
explicitly eligible for the COD channel.

Expected:

- the validated Lite quote determines all line prices, discounts, and
  the order total
- the order stores an immutable quote snapshot and quote ID
- the pending COD payment matches the quoted total plus delivery charge
- website outage does not block order creation; invalid local quotes create no
  order or payment

### AT-MEMBER-CREATOR-001 Enrollment and commission

Owner/Admin verifies and enrolls Sita with Hari's active creator code.
Cashier enrollment, self-referral, and reassignment must be rejected. A paid
POS sale with NPR 1,000 regular merchandise and NPR 100 member discount earns
Hari NPR 9.00. Sale replay creates no second entry. COD earns only after
DELIVERED and collected payment; delivery charge earns nothing. Partial/full
returns create exact compensating entries, and replay creates none. A website
outage has no effect on Lite's ledger. The website's authenticated creator
dashboard reads Lite totals without awarding them again.
Run `npm run test:e2e:member` on a Windows PC with Edge to exercise the Owner/Admin
forms against a disposable local database. The command removes that database afterward.

## 8. Returns/refunds

### AT-RET-001 POS return

Return one unit from an original sale.

Expected:

- linked return record
- quantity does not exceed sale quantity
- accepted returned stock creates RETURN_IN +1
- refund recorded
- loyalty adjusted

### AT-RET-002 Excess return

Try returning more than remaining returnable quantity.

Expected rejected with no inventory/payment mutation.

### AT-RET-003 Retry return

Replay same return command.

Expected no duplicate restock/refund/loyalty reversal.

### AT-RET-004 Member-price return snapshot

Finalize a discounted member sale, change the current product price, then
process a partial return followed by the remaining return.

Expected each refund uses the original applied price and allocated discount;
the cumulative refund equals the original amount paid for the line.

## 9. Stock adjustments

### AT-ADJ-001 Authorized adjustment

Owner performs +5 adjustment with reason.

Expected:

- ADJUSTMENT_IN +5
- balance changes by 5
- audit log exists

### AT-ADJ-002 Unauthorized adjustment

Cashier attempts direct adjustment.

Expected authorization denied.

### AT-ADJ-003 Direct balance mutation protection

No normal application command can alter StockBalance without matching ledger/reservation logic.

## 10. Daily close

### AT-CLOSE-001 Expected cash

Given:

- opening cash 5,000
- cash POS sales 37,500
- COD cash collected 8,000
- cash expense 2,500

Expected cash = 48,000.

### AT-CLOSE-002 Variance

Actual counted cash = 47,850.

Expected variance = -150 and persisted.

### AT-CLOSE-003 Reopen authorization

Cashier tries to reopen closed day.

Expected denied.

Owner/Admin reopens.

Expected success plus audit record.

### AT-CLOSE-004 Duplicate close

Repeated close request for same operating day must not create duplicate active/final closes.

## 11. Permissions

Verify every permission in ROLES_PERMISSIONS.md with server-side tests for allowed and denied roles.

Client-side hiding alone is insufficient.

## 12. Security

Release must verify:

- passwords are hashed
- secrets are not committed
- production cookies/session settings are secure
- mutation payloads are validated
- unauthorized routes return correct denial
- database is not publicly exposed
- production backup and restore procedure exists
- dependency audit has no unresolved critical issues

## 13. Canonical end-to-end release test

Start with zero stock for SKU A.

1. Post purchase receipt +100 to warehouse.
2. Verify warehouse = 100.
3. Create transfer 20.
4. Dispatch transfer.
5. Verify warehouse = 80 and store still 0.
6. Receive transfer.
7. Verify store = 20.
8. POS sell 3.
9. Verify store = 17.
10. Create identified customer with loyalty remainder 0.
11. Create COD order for 2.
12. Confirm.
13. Verify onHand 17, reserved 2, available 15.
14. Pack.
15. Verify no stock change.
16. Dispatch.
17. Verify onHand 15, reserved 0 and exactly one -2 movement.
18. Deliver and collect COD.
19. Verify onHand remains 15.
20. Verify payment state.
21. Verify loyalty earning according to total eligible spend.
22. Record a cash expense.
23. Close day.
24. Verify expected cash.
25. Enter physical cash.
26. Verify variance.
27. Restart/reload application.
28. Verify all persisted values remain correct.
29. Reconcile movement ledger to stock projection.
30. Reconcile loyalty ledger to point balance.

V1 cannot be called launch-ready until this test passes.

## 14. Pilot release gate

Before live use:

- all critical acceptance tests pass
- no known path creates duplicate stock/money/loyalty effects
- owner account exists
- warehouse/store locations seeded
- product import or product entry path proven
- receipt printer path tested if used
- barcode scanner tested if used
- database backup created
- restore procedure tested
- daily close tested with realistic sample transactions
- one full operating-day simulation completed

## 15. First 30 days

During the first 30 days, track:

- stock discrepancies
- cash variance
- failed POS transactions
- duplicate/retry incidents
- COD failed delivery
- loyalty complaints
- staff workflow confusion
- high-frequency manual workarounds

Fix correctness issues before adding features.

## 16. Local pilot launcher and database guard

Run these checks against the isolated local pilot only:

- Copy `.env.pilot.local.example` to ignored `.env.pilot.local` and supply the
  existing local `AUTH_SECRET` without committing it.
- Start the app with `scripts/start-pasalho-pilot.ps1`.
- The preflight must report `127.0.0.1:55432/pasalho_pilot_acceptance`,
  schema `public`, and PostgreSQL 18. It must connect in a read-only
  transaction.
- Verify the launcher rejects a non-loopback host, a different port or
  database, an embedded password, a non-test `APP_ENV`, and an occupied web
  port. Rejection must happen before Next.js starts.
- Verify the launcher never runs migrations, seed commands, sales, returns,
  cash movements, or daily-close commands.
- With an authenticated local pilot session, request Dashboard, POS,
  Inventory, Reports, Returns, and Daily Close. Each page must render without
  the PostgreSQL concurrent-query deprecation warning.
- Confirm the baseline remains three sale rows with NPR 142.50 gross, NPR
  95.00 refunds, NPR 47.50 net, and the 2026-11-28 daily close is CLOSED with
  NPR 47.50 expected, NPR 47.50 actual, and NPR 0.00 variance.
- Run `npm run test:isolated` with `NODE_OPTIONS=--trace-deprecation`. Tests
  must use an ephemeral database and leave the pilot database unchanged.

The development Prisma client currently enables the Preview
`relationJoins` feature. Record its version and assess the stable replacement
described in D-025 before production release. A successful local pilot test is
not approval to merge or deploy.

## 17. Windows desktop pilot certification

- Generate the localhost certificate with `scripts/setup-pilot-https.ps1`.
  Import only its recorded public root certificate into the current Windows
  user's Trusted Root Certification Authorities. Never bypass a TLS error.
- Start the backend with `scripts/start-pasalho-pilot.ps1`; verify the browser
  trusts `https://localhost:3000` and `/api/ready` reports database, store,
  warehouse, and owner readiness. The database target remains the isolated
  `pasalho_pilot_acceptance` on port 55432 with `APP_ENV=test`.
- Launch the portable POS with `scripts/start-pasalho-desktop-pilot.ps1`.
  Verify its displayed build SHA matches `resources/build-info.json` and its
  backend is pinned to `https://localhost:3000`. Its pilot profile must be
  separate from the general Electron profile.
- Sign in as the authorized Owner/Admin. Load the Lite-owned catalogue, verify
  the exact displayed product prices, assign the approved cashier, and
  explicitly approve the snapshot. Do not invent or substitute prices.
- For transaction regression, use a disposable isolated database. Disconnect
  the backend, commit a cash sale to the local SQLite ledger, restart the app,
  verify the same receipt and transaction UUID, reconnect, sync twice, and
  verify one server sale, one cash payment, one stock movement, no duplicate,
  and correct cash totals.
- Recheck the preserved acceptance database's baseline sales, refunds, and
  CLOSED daily close after testing. No test transaction may be synchronized
  into that database.
- Preserve installer and portable build artifacts and verify their embedded
  source commit before manual store testing.
