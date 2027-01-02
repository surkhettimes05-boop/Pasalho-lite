# Founder card rollout

This change belongs in the single authoritative Lite database. Never attach it to the temporary QA server. Before deployment reconcile the website founder_number and any other issued passes with the owner-approved Lite customer mapping. Stop if a slot has multiple claimants, a customer has multiple slots, or the website is still allocating independently. Do not derive a slot from membershipNumber, row order or signup date.

The migration adds an optional foundingSlot to Customer. No customer is created or assigned by the migration. Slot 0001 through 0074 plus 0555 and 0777 are held. Only an authorized registry import may set FounderNumberHold.approvedCustomerId for a held slot, and only to the matching verified Customer.id. Write the customer foundingSlot in the same transaction, keep the original membershipNumber, and verify each affected row count. This release does not authorize filling the held slots.

Take and verify a restorable backup, run the migration against an isolated clone, regenerate Prisma and run typecheck, build and checkout tests. The disposable SQL fixture includes the migration using psql (run with ON_ERROR_STOP=1). No real customer data should be copied to QA.

Owner/admin access uses the existing sign-in at /founder-cards. The configured APP_URL must match the origin. Save both sides immediately. Only the digest is stored. If a download fails after issuance, revoke and issue again. A revoked QR cannot be downloaded again. The front may be shared by the member, the back should be kept private. Test outputs are labelled outside production.

Use a 2D scanner in the POS customer field, ending with Enter. Test correct member selection on a fresh basket and verify membership pricing and checkout. Revoke, clear the selected customer, and rescan. No sale or payment is authorized by the QR. The application does not retroactively remove a selected customer from an existing basket. Existing normal customer lookup is retained.

The inline studio uses qrcode-generator 2.0.4 by Kazuhiko Arase under MIT and packaged subsets of the fonts documented in card-fonts.
