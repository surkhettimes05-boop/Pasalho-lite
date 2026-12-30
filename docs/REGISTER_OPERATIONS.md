# Register 01 · operating and recovery guide

**Release status — review only.** One store, one physical cash drawer and one active offline terminal. Production requires shifts. Set REQUIRE_CASHIER_SHIFT=true to rehearse the same rule in staging. The existing single-store PostgreSQL and SQLite desktop remain the only data stores in this workflow.

## Before upgrading

1. Finish the day on the existing version. Match every device's local receipts to the server and resolve pending or disputed receipts. Back up PostgreSQL and the local ledger independently. Record the last receipt and totals on paper.
2. Retire all but one offline terminal before migration. The unique index intentionally fails if multiple terminals remain active. Do not delete devices, historical snapshots or receipts. Use the Windows SQLite terminal for the pilot. Keep the browser fallback unprovisioned.
3. Apply the register shifts migration to a restored staging copy. Regenerate Prisma, build and rehearse with the store accounts. Test a second device enrollment and confirm rejection. Require a rollback decision before any real sales. Preserve subsequent receipts if reverting.

## Opening and handover

- Under Daily close, start register 01 with the counted opening float before billing. Do not enter another opening movement. Only the assigned cashier can post ordinary online drawer activity. The owner can record a supplier cash payout while the drawer is open. Record movements as they occur.
- Stop billing, complete sync and count each denomination, including zero counts. Explain any difference. The owner can count for an unavailable cashier with a reason. An owner approves every handover. An owner running the drawer can also approve it. This is a single-owner policy. Assign a different reviewer operationally if required.
- The next cashier enters the previous counted cash, including any shortage. Each expected count equals opening cash plus net activity since handover. Daily close adds the first baseline and every shift's net activity once. It must match the payment and cash ledgers. The final physical count must match the approved count. Explain any daily variance.
- Match terminal IDs, check the local pending count, oldest age, review count and last confirmed sync. Never attest to a device you cannot inspect. Resolve exceptions under owner supervision. Retired devices require an owner reconciliation note. An owner may reopen a closed day with evidence. Record a follow-up shift for changes after the last count. Export drawer totals only through the owner account. Downloads omit names, notes and customer details.

## Offline and lost device procedure

Use anonymous whole-unit cash sales at approved regular prices. Check expiry before disconnecting. No member discounts, QR or lot-controlled sales offline. A snapshot is not a stock reservation. Online orders and disconnected devices can still compete for the final unit. Revocation cannot stop an already disconnected machine from accepting local input. Stop offline trading on the old device and wait for its approval window to expire before issuing replacement stock authority if it is missing.

Keep a separate numbered duplicate receipt book under store control. At checkout record terminal, timestamp, receipt number, SKUs, quantities, cash and change, without customer identifiers. Keep it apart from the PC. For a missing terminal, halt sales, notify the owner, revoke access, secure the spare, preserve the last encrypted backup and compare paper copies against stock, cash and every server receipt. Restore into a new location. Retry original IDs. Never re-enter a receipt just because printing failed. Escalate unrecoverable gaps and keep the day open until reconciled. A backup cannot recreate sales made after its capture.

## Device qualification record

No physical device has been certified. Record make, model, driver, firmware, Windows version, operator, date and evidence for each row before marking it passed.

| Equipment | Required drill | Current evidence |
| --- | --- | --- |
| Windows PC with SQLite | Commit, kill process, restart, retry original ID, verify one receipt and one movement | Automated local ledger recovery only |
| USB scanner with Enter suffix | Focus search, scan same SKU 30 times rapidly, verify quantity 30, reject unknown code and excess units | Physical test pending |
| 80 mm thermal printer | Verify 72 mm content width and long SKU wrapping, unplug during print, reconnect and reprint with duplicate label | Code and local audit tests only |
| Cash drawer and UPS | Confirm one drawer opening per authorized tender, no opening for QR or reprint, disconnect power before and after commit | Physical test pending. No automatic drawer driver added |
| Spare register and independent storage | Restore encrypted ledger to a clean device, reconcile paper receipts, disable former device and verify sync | Local backup test only |

## Operations and release evidence

- Suggested schedule on an external monitoring host is to run LITE_URL=https://your-confirmed-host node scripts/register-watch.mjs every minute. Page the on-duty operator after two failed checks. Test the outage and recovery path. The script emits no credentials or receipt data.
- Run node --conditions=react-server --import tsx scripts/register-reconcile.ts on a trusted job host with the application database configuration at shift changes and before close. Exit 1 means discrepancies. Exit 2 means the check failed. Alert the owner and inspect Reports before any corrections.
- Assign a named restore lead and deputy. Enable provider recovery points and verify a point-in-time restore. Proposed retention is daily encrypted backups for 30 days in independent storage, subject to owner review. Keep audit history intact. Never purge for this upgrade. Restrict exports and recovery media to the owner. Repeat the restore drill after schema changes.
- On a separate database restore a known backup. Freeze source writes at the comparison point. Run scripts/verify-restore.ts with SOURCE_DATABASE_URL and RESTORE_DATABASE_URL. Compare drawer counts, inventory, payments, refunds, loyalty and audit counts. Review receipts independently before switching traffic. Stop on any discrepancy.

The local drill used a stopped disposable PostgreSQL cluster copied to a new data directory and restarted on a separate port. This does not validate managed retention, backup transport or an actual deployment. External scheduling, alert delivery, provider settings, the named operators and hardware acceptance remain unverified.
