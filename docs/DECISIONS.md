# Pasalho Lite V1 — Locked Product Decisions

This file records decisions that should not be reopened casually during V1 implementation.

## D-028 Current stock location: store only

Pasalho has no physical warehouse at this stage. Supplier deliveries are
received directly into `STORE_MAIN`; the same posted receipt, immutable
`PURCHASE_RECEIPT` movement, stock balance update, cost calculation, and
idempotency rules still apply. POS and COD consume that store stock. The
warehouse-to-store transfer workflow is inactive in normal operations.

Existing warehouse locations, balances, movements, and transfer records remain
in the database for audit and data migration; they must never be deleted or
silently rewritten. A future warehouse rollout requires a new explicit decision.
This decision supersedes the warehouse portions of D-001 and D-004 and any
older warehouse-first workflow text below.

Status: LOCKED by owner request on 2026-11-30.

## D-001 Product scope

Pasalho Lite V1 supports:

- one warehouse
- one physical store
- POS
- warehouse receiving
- warehouse-to-store transfers
- store inventory
- WhatsApp/phone COD orders
- customer records
- loyalty earning
- returns/refunds
- expenses/cash movements
- daily close/reconciliation
- owner/admin, cashier/store, and warehouse roles

Status: LOCKED

## D-002 Architecture

Use a modular monolith:

- one repository
- one Next.js + TypeScript application
- one backend/API surface
- one PostgreSQL database
- Prisma ORM

Pasalho Lite remains a modular monolith with one PostgreSQL database.
Decision D-027 makes Lite authoritative for its own membership, POS/COD member
prices, and creator commission ledger. The Modern Trade website is a read-only
display consumer for Lite commission data. Lite sales do not depend on it.

Status: LOCKED

## D-003 Inventory source of truth

Inventory is movement-ledger driven.

StockBalance may exist as a projection for fast reads, but physical stock changes must always have a matching InventoryMovement.

Status: LOCKED

## D-004 Transfer timing

Warehouse stock reduces at transfer dispatch.

Store stock increases only when transfer is received.

Status: LOCKED

## D-005 POS stock timing

POS stock is deducted when a sale is finalized.

Status: LOCKED

## D-006 COD inventory timing

- NEW: no inventory effect
- CONFIRMED: reserve store stock
- PACKED: no new inventory effect
- DISPATCHED: consume reservation and deduct physical stock once
- DELIVERED: no additional inventory deduction

Status: LOCKED

## D-007 Customer identity

Phone number is the primary customer identifier for V1.

Anonymous POS sales remain allowed, but anonymous sales do not earn loyalty.

Status: LOCKED

## D-008 Loyalty earning rule

Every cumulative NPR 500 of eligible finalized spend earns 1 point.

Spend below the threshold carries forward as remainder.

Examples:

- 300 + 250 = 1 point, remainder 50
- 1,250 = 2 points, remainder 250

Status: LOCKED

## D-009 Loyalty redemption

Point redemption is not included in V1.

A redemption value must not be invented until Pasalho deliberately defines the economics.

Status: LOCKED

## D-010 Loyalty timing

POS: earn after successful sale finalization.

COD: earn only after DELIVERED and eligible payment collection.

Returns/refunds reverse eligible loyalty effects.

Status: LOCKED

## D-011 WhatsApp

WhatsApp is a communication/order-origin channel only.

The Pasalho Lite database is the source of truth.

Automated WhatsApp API integration is not required for V1.

Status: LOCKED

## D-012 Payments

V1 records:

- CASH
- QR/NON_CASH
- COD

Live eSewa/Khalti API integration is not required for V1.

Status: LOCKED

## D-013 Daily reconciliation

Every operating day must support a DailyClose with:

- expected cash
- physical cash counted
- variance
- supporting sales/payment/expense information

Status: LOCKED

## D-014 Read paths

GET/read operations should not create hidden business mutations.

Stock, money, order state, and loyalty effects must occur through explicit commands.

Status: LOCKED

## D-015 Idempotency

All money-, inventory-, reservation-, loyalty-, and close-changing commands must be retry-safe.

Status: LOCKED

## D-016 No direct stock edits

Users cannot directly overwrite a stock number.

Corrections require an adjustment movement and reason.

Status: LOCKED

## D-017 No historical rewriting

Changes to product name, price, cost, or customer data must not rewrite historical transaction snapshots.

Status: LOCKED

## D-018 V1 feature freeze

The following are deferred:

- customer mobile app
- advanced ecommerce website
- franchise system
- sales rep app
- supplier portal
- campaign/coupon engine
- loyalty redemption
- automated WhatsApp API
- route optimization
- manufacturing/production
- advanced accounting/general ledger
- AI features
- microservices
- event bus
- Redis unless proven necessary

Status: LOCKED

## D-019 First 30 days

After live launch, prioritize correctness and operational problems.

Do not add non-essential features during the first 30 days unless they address:

- inventory correctness
- money correctness
- security
- legal/compliance
- staff-blocking workflow failure
- repeated critical operational failure

Status: LOCKED

## D-020 Definition of launch readiness

Launch readiness is evidence-based.

The canonical end-to-end acceptance flow and critical replay/idempotency tests must pass before the system is called ready.

Status: LOCKED

## D-021 COD pricing channel

Lite WhatsApp/phone COD orders use a distinct local `COD` member-price channel.
COD prices must be explicitly eligible and do not inherit POS eligibility.

Status: LOCKED

## D-022 Scoped offline cash POS exception

Owner-approved terminals may complete anonymous, cash-only, whole-unit sales
for a selected SKU whitelist using the latest owner-approved Lite regular
price catalog snapshot. The approved regular prices are tax inclusive; no
separate tax is calculated. No member pricing, promotion, customer identity,
loyalty earning, QR payment, return, or COD action is available offline.
Snapshot validity is eight hours and each sale is limited to NPR 50,000.
Local receipts are provisional until server reconciliation. Stock conflicts,
revoked devices, changed cashier permissions, expired authorization, and closed
operating days require visible review. Details: `docs/OFFLINE_POS.md`.
Owner review may post the exact original sale after stock reconciliation or
record a witnessed full cash refund without a sale. Both outcomes are
immutable, idempotent, and retain the original signed receipt and audit trail.

Status: APPROVED for scoped implementation on 2026-11-22

## D-023 Installed Windows cash terminal

The first store requires an Electron application with a local SQLite cash-sale
ledger. This is a device-local durability component for the D-022 exception,
not a second cloud business database or a replacement for PostgreSQL/Prisma.
It may finalize only owner-approved, anonymous regular-price cash sales within
the D-022 snapshot period and must retain signed receipts until server
reconciliation. Cloud stock, sale, payment, and daily-close authority remains
with the existing Lite application. The local receipt is provisional. An
encrypted backup on independent media and tested restore are required before
claiming recovery from device loss. Installed updates must preserve the local
data directory. No automatic update or payout behavior is authorized.

Status: APPROVED for scoped implementation by the final store launch assignment on 2026-11-24

## D-024 Local pilot database binding

The Windows-local acceptance application must start only through
`scripts/start-pasalho-pilot.ps1`. It pins the app to the isolated loopback
PostgreSQL target `127.0.0.1:55432/pasalho_pilot_acceptance`, schema `public`,
with `APP_ENV=test`. A read-only preflight must verify the effective server,
database, and schema before Next.js starts. The launcher must reject a
different inherited database target and an occupied web port. It must not
start PostgreSQL, run migrations, seed data, or modify the pilot records.

Local authentication secrets belong in ignored `.env.pilot.local`; no database
password or authentication secret may be committed. `.env` and `.env.test`
remain separate development and test targets.

Status: APPROVED for local pilot stabilization on 2026-11-28

## D-025 PostgreSQL transaction query serialization

PostgreSQL interactive transactions use one client connection. Application
queries issued through that transaction client must be awaited sequentially.
Independent reads through the root Prisma client may remain parallel because
the PostgreSQL pool can assign separate clients.

Prisma `relationJoins` is currently a Preview dependency used to make nested
relation reads execute as a database join instead of overlapping queries on a
transaction-bound client. It does not change business values, but it changes
query plans and remains subject to Preview behavior and Prisma upgrade changes.
Keep the explicit daily-close transaction reads sequential and keep preview
callers on the minimum relation projection they need.

A future stable replacement may hydrate relation-rich command results after
commit using the independent pool, or explicitly serialize relation reads
inside the transaction. Do not remove `relationJoins` until all affected sale,
COD, transfer, return, offline, inventory, report, and daily-close paths pass
the complete traced regression suite without the warning.

Status: APPROVED for the isolated development branch; Preview dependency must
be reviewed before production release

## D-026 Isolated HTTPS Windows desktop pilot

The Windows desktop pilot connects only to `https://localhost:3000`. The local
Next.js pilot server continues to use the isolated `pasalho_pilot_acceptance`
database on loopback port 55432 with `APP_ENV=test`. A current-user local CA
signs the localhost HTTPS certificate; its private key remains in LocalAppData
and must not enter version control. Windows trust must be installed for the
current user and verified normally. Never bypass certificate validation.

The desktop pilot uses a dedicated `%APPDATA%/PASALHO Lite Pilot` profile and
must not modify or reuse an existing Electron profile bound to another
backend. Pilot mode is pinned to the localhost HTTPS origin. The portable
artifact records the exact Git commit, branch, and source tree. Offline
transaction tests and synchronization run against a disposable isolated
database, preserving the acceptance database sales and closed day.

Offline snapshots use approved regular selling prices from Lite's own active
catalog. Owner approval and cashier assignment are required before terminal
provisioning. Missing or invalid prices remain unavailable; no fallback price
is permitted.

Status: APPROVED for isolated Windows pilot certification on 2026-11-28

## D-027 Lite-owned membership, member prices, and creator commission

Owner/Admin verifies a customer's phone and enrolls that customer in Lite as
Registered Member or Founding 1,000. A saved phone alone confers no membership.
The enrollment may link one active creator code; this acquisition link is fixed
and cannot be changed by a cashier. Lite's product selling price is the regular
price. Owner/Admin configures a per-SKU, per-tier, per-channel member price for
POS or COD with effective dates. The Lite server calculates and validates a
short-lived quote. No browser-supplied price, tier, or discount is authoritative.

A linked creator earns 1.00% of every eligible paid Lite merchandise purchase
after member discount, excluding delivery charges. POS earns at finalization;
COD earns only at delivered and paid. The rate and amount are snapshotted in an
immutable ledger entry within the sale/delivery transaction. Returns create
compensating entries. Each purchase or return is idempotent. Earnings are
pending for 14 days; no automatic payout is authorized. Lite owns this ledger.
The website may read Lite totals through an authenticated read-only endpoint;
website downtime must never block Lite sales or commission accounting.

Earlier Modern Trade membership/pricing/creator-ledger statements in this
document are superseded for Lite POS/COD transactions. Website transactions
remain under the website's own rules.

Status: APPROVED by user request on 2026-11-29; implementation requires
acceptance verification before production use.
