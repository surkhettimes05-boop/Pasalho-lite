# Founding 1,000 creator commissions

This replaces D-027's manual creator attribution for future earnings. Existing ledger entries, refunds, pricing and memberships stay intact. Earlier Tally applications and legacy Lite creator links do not prove a website referral. Reconcile existing founding lists and counts before enabling this registration path. No automatic backfill.

1. Apply both migrations in staging. Provision the same dedicated random FOUNDER_PASS_SECRET of at least 32 characters on both servers. Keep it stable and private. Changing it invalidates passes and the website's mobile deduplication index.
2. Use [Creator management](CREATOR_MANAGEMENT.md) to create or connect each creator from Lite. Enable founding signup, creator links and verified account access on the website. Test with a fresh verified account using the portal's referral URL.
3. A verified website registration allocates a permanent number. The website pass binds this slot, mobile, signup time and optional original creator. Direct registrations occupy slots but earn no commission.
4. Before checkout an owner verifies the same Nepal mobile in person or by callback, selects Founding 1,000 under Customers and pastes the pass. A registered member cannot be reassigned. Lite membership numbers are local. Website sign-in alone does not identify a till customer.
5. Finalized POS and paid delivered COD merchandise earn 1% after discounts until the exclusive Nepal anniversary. Feb 29 clamps to Feb 28. Returns reverse the original reward even after expiry. Membership continues. Review matured balances in Finance → Creators each month and record only completed bank transfers. After the 14-day hold, the next Nepal month starts the settlement period.
6. Online orders settle in the website ledger. Do not re-enter web orders as Lite sales or forward Lite sales to the website POS feed. Reconcile both statements separately.

Acceptance checks include concurrent slot allocation, invalid signatures, wrong phones, direct signup, exact anniversary, returns and payout replay. Run the founder, phase 4, phase 7 and phase F integration suites against a disposable seeded test database.
