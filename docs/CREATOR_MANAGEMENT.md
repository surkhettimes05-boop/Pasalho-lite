# Creator management

Pair the review/creator-management branches of Lite and modern-trade-website. This change adds one owner screen and one private backend route. It uses the existing databases and founder migrations. It does not start a payment or combine the ledgers.

## Setup in staging

1. Install the updated Lite lockfile. Check the website migrations through 055 and Lite through FounderLink. Keep the existing FOUNDER_PASS_SECRET identical on both servers. Verify website sign-in, referral routes and founding signup are enabled for the test campaign.
2. Provision a separate random LITE_CREATOR_TOKEN (at least 32 characters) on both servers. Never put it in a browser variable. Limit POST /api/internal/lite-creators to the Lite backend at the network boundary where possible. It can create accounts and record settlements. The route is disabled without its secret.
3. Configure Lite CREATOR_API_ORIGIN with the website backend HTTPS origin, excluding /api. Set CREATOR_SITE_ORIGIN to the matching public shop HTTPS origin. Keep staging and production separate. Rotate the service token on both sides together. Do not change the founder pass secret.
4. Restart both services. Log in as owner and open Creator management. Confirm the generated link opens the intended shop and test it with a new verified shopper. Use synthetic data in staging.

## Pre-opening customer links

Set APP_URL to the staff site and CREATOR_SITE_ORIGIN to the public customer website. The QR code and copied link use that same customer origin. Lite refuses to generate customer links to itself or the founder sandbox. On the website set NEXT_PUBLIC_FOUNDING_SIGNUP_ENABLED=true at build time and PASALHO_PREOPEN_FOUNDERS=true on the server. Keep checkout and creator portal access off until separately approved. Verify /r/hari?next=/founding-1000 with an active test creator, a fresh Google account and a test database. Confirm the signup reports a linked referral. Check the phone in store before linking the pass. A signup alone must not generate commission.

## Owner workflow

- Check the creator's Google email and mobile directly before registering. The website uses that Google identity for creator portal access. Open **Create or connect a creator**, enter the exact name, mobile and email, then select **Create & get link**. Share the public URL or QR only.
- Website registration runs first. A failed connection after creation may leave a website record. Retry identical details to finish. The operation matches by email and mobile, checks the name and preserves existing Lite codes. Mismatches or missing contact details on an existing website profile require owner reconciliation. Never invent a second identity to bypass a conflict.
- The creator shares the link before a new customer signs up. Direct registrations earn nothing. Check founder numbers across both lists. In Customers, verify the shopper's mobile and enroll using their signed website pass before checkout. Select the customer at checkout. [Attribution rules](FOUNDING_CREATORS.md) still apply.
- Lite shows all linked founders and the latest 20 website signups. A person may appear in both. Each channel displays eligible sales, pending earnings, payments and the current amount due. The latest ten transfers are shown per channel. Never enter website orders again at the till.
- Approve eligible website rewards after the hold. Match the ledger against the bank. Use separate transfers and unique references for store and website. Only record a full displayed transfer after the bank confirms it. If interrupted, verify the reference before retrying. A reused reference in another system cannot be detected across both databases. For partial store payments use Finance. Website accounts with legacy POS events require separate reconciliation.
- If the website is unavailable, check store balances in Lite and retry later. Do not infer a zero website balance. Disable the integration by unsetting LITE_CREATOR_TOKEN on both servers. Preserve existing creator, enrollment and payment records.

## Regression checks

Run npm run test:isolated and npm run test:e2e:member in a disposable test environment. The browser rehearsal uses a loopback website fixture. Separately exercise staging with the actual website route. Verify repeat creation yields one code, wrong contact details are rejected, scanning the QR opens the same URL, a linked NPR 290 sale earns NPR 2.90 once, direct signup earns zero, premature payment fails, and replaying the same completed transfer yields one ledger payment. Confirm a cashier cannot view the page or invoke its actions.

## Creator portal and pre-opening signup

- Set CREATOR_LITE_ORIGIN to the HTTPS origin of the corresponding Lite host on the website backend. Provision CREATOR_STATEMENT_TOKEN as a separate random secret of at least 32 characters on the backend and Lite. Never reuse the creator management token. The private statement endpoint only reads totals and anonymized activity for a matching active code and mobile. If unavailable, the portal shows website figures alone.
- Deploy the website backend and frontend together. The creator overview contract now contains web and store statements. Configure Firebase Google sign-in and authorized domains, the public site origin and backend proxy. Enable NEXT_PUBLIC_ENABLE_CREATOR_PORTAL and NEXT_PUBLIC_FOUNDING_SIGNUP_ENABLED at build time. In browse-only mode explicitly opt in using PASALHO_PREOPEN_FOUNDERS=true on the frontend server for Google sign-in, logout and founding signup without checkout.
- Creators sign in at /creator with their registered Google email. Share the /r/ link with the founding destination. A creator sees reported visits, founder count, founders divided by recorded visits, six Nepal calendar months of commissions, anonymous purchases and recorded transfers. Visit counts are referral records, not unique people. Store and website figures stay separate.
- Before public invitations, reconcile previous lists against the 1,000 capacity, check persistent backups and recovery, verify two real test Google accounts in staging, and test signing out, shared links, first referral, direct enrollment and a return. Disable the signup flag to stop promoting enrollment and deactivate the database campaign to stop new registrations. Preserve existing pass verification keys.
- The separate Render practice store runs a loopback website fixture with owner-only previews. It uses fictional identities and loses all practice data at restart. Never distribute its QR codes to real shoppers.
