# Stage 4B — Windows host and offline hardware acceptance

**Status: PARTIAL. REVIEW ONLY — NOT CERTIFIED OR PRODUCTION READY.** This record distinguishes a real Windows host running the final portable executable from tests that require store hardware, a separate Windows account, a real backend, or a founder witness. All transactions shown below were synthetic. No operational profile, production database, official fiscal endpoint, or live CBMS service was used.

## Baseline and evidence

- Source baseline: `8b2924eed4ad592608b04dab3e5e1526ffe3f12f` on draft PR [#41](https://github.com/surkhettimes05-boop/Pasalho-lite/pull/41). Final-head [Windows CI run 49807276494](https://github.com/surkhettimes05-boop/Pasalho-lite/actions/runs/49807276494) succeeded.
- GitHub portable artifact `17005151594`: ZIP 161,560,326 bytes, SHA-256 `ede47fbd944f355506bbc603321b1f003af9b4fa9c85b984f5c2ef1559ca8e3e`, matched the downloaded bytes. `Pasalho POS-win32-x64/PasalhoPOS.exe`: 249,978,368 bytes, SHA-256 `F9ECC273A97F5C0185EA655DD11EE6D162EEB160E75593DD18EBB44568AB2DA5`; unsigned review build. The embedded source tree `559456c3ceb8a0070e7aa11849746e323ed5466e` equals the baseline's tree. Embedded `sourceCommit` `faf1ade36453a8f76913bda18fb76709ff1f12c7` is the PR test merge ref, not the branch head. The acceptance checklist was corrected to use the tree and merge ref for provenance.
- GitHub installer artifact `17003569697`: ZIP 309,232,442 bytes, SHA-256 `b58fc91b8951382bd975210d817a3cda7b3f32769fea4f49ab8a7be228222f6e`, matched the downloaded bytes. `squirrel.windows/x64/Pasalho POS-0.1.0 Setup.exe`: 155,086,336 bytes, SHA-256 `D8EB2A3A8EDBE5FF92D12C85F58149E0BFF7C89A52AE75D96A324ADDA7F17AA9`; unsigned review build. The 154,323,119-byte NUPKG matched the SHA-1 and length in `RELEASES`; its SHA-256 was `373E1EFC4E161D0EB8AA2201BD9DE2F8647DF1D91B1ADB6C8589FE1381792BEB`. Its embedded source merge commit and tree matched the portable ZIP.
- Synthetic screenshots: [startup](evidence/stage4b/packaged-startup.png), [locally completed sale](evidence/stage4b/packaged-offline-sale.png), [reconciled sale](evidence/stage4b/packaged-reconciled-sale.png). Raw [final portable smoke](evidence/stage4b/packaged-smoke.log) and [portable upgrade](evidence/stage4b/portable-upgrade.log) logs record test counts and timing. The smoke harness now accepts a packaged EXE and an optional earlier EXE against a disposable profile.

## Host inventory and isolation

| Item | Observation |
| --- | --- |
| Windows device | ASUS VivoBook X415EA; Windows 11 Home Single Language, x64, build 26200 |
| CPU and RAM | Intel Core i5-1135G7, 4 cores/8 logical processors; 7.7 GB RAM, about 0.75 GB free at inventory |
| Free disk | C: about 0.75 GB; D: 58.71 GB; E: 90.96 GB. Test archives, extraction and evidence stayed on E:. |
| Existing POS data | `%APPDATA%\PASALHO Lite Pilot` and `%APPDATA%\pasalho-windows-pos` each contain a ledger. They were not loaded by the application or altered for acceptance tests. Their ledger SHA-256, length and last-write timestamps were unchanged before/after; see [integrity evidence](evidence/stage4b/existing-profile-integrity.json). |
| Printers and scanner | Only Windows virtual printers (Fax, Microsoft Print to PDF/XPS, OneNote) were found. No dedicated barcode scanner was detected. |
| Device encryption | Read-only Settings inspection showed **Device Encryption On**, with a yellow warning: “Sign in with your Microsoft account to finish encrypting this device.” `manage-bde -status C:` and `Get-BitLockerVolume` were denied without elevation. Completion and recovery-key custody remain unverified. No setting was changed. |

The packaged EXE ran with `NODE_ENV=test` and `PASALHO_DESKTOP_TEST_DIR` pointing to a disposable E: test profile. Its HTTP server was a local synthetic mock. The test never used either existing POS profile. Running the Squirrel installer is deferred because it normally writes under `%LOCALAPPDATA%` on C:, where free space is below 1 GB, and operational data already exists. A separate test Windows account with adequate C: space is required before an isolated installer run.

### Local data protection and recovery

The live `cash-ledger.sqlite` uses `node:sqlite` and remains plaintext on disk. Financial snapshots are signed, and the terminal private key is passphrase-encrypted; this detects altered signed receipts but does not hide product, transaction or payment data from a person who can read an unlocked Windows profile. The separate device backup uses AES-256-GCM with a passphrase and readback checksum. Settings shows Device Encryption **On** but explicitly says Microsoft account sign-in is needed to *finish* encryption. Therefore completed at-rest protection and recovery-key custody are **BLOCKED**, even though the feature is available. [Microsoft's Device Encryption guidance](https://support.microsoft.com/en-us/windows/security/encryption/device-encryption-in-windows) says a recovery key is attached to a Microsoft/work/school account when protection is activated; [its recovery guidance](https://support.microsoft.com/en-us/windows/security/encryption/find-your-bitlocker-recovery-key) says a lost key cannot be recreated and device reset removes files. Recommendation: first preserve a verified independent backup, then have the founder finish account setup and verify recovery-key access from another device before relying on disk encryption. Do not send the key to this PR or chat. No OS encryption or recovery setting was changed in Stage 4B.

## Executed software-on-hardware checks

| Check | Result and boundary |
| --- | --- |
| Final portable startup and authentication | **VERIFIED PASS** on this Windows host. The packaged EXE started and exercised mock login/session and catalogue flows, smoke test 1/3. Startup to owner setup was 670 ms; Electron main process RSS 103 MB. The owner sign-in was against a local mock, not a real store backend. |
| Cash checkout, keyboard wedge, receipt recovery | **VERIFIED PASS** for one synthetic NPR 125 cash sale, keyboard-input barcode `123456789`, local receipt persistence after application termination/restart, and recovery after simulated print failure. This verifies keyboard wedge behavior in software; no physical scanner or printer was attached. |
| Duplicate sync and stock evidence | **PARTIAL.** The local mock recorded one accepted sale after two client sync attempts, with one committed transaction; the UI showed `SYNCED`. This is a packaged client/idempotent mock result. A real PostgreSQL stock/payment/fiscal reconciliation on this host was not performed in Stage 4B; the Stage 4A database acceptance evidence remains separate. |
| Automatic reconnection | **VERIFIED PASS** against the synthetic mock: one queued receipt synchronized when its local HTTP backend became reachable, with one sync attempt. The 20,516 ms observation includes the polling interval and is not a network transfer latency measurement. |
| Portable build upgrade | **VERIFIED PASS** for a disposable profile: the earlier Stage 3H portable EXE created a pending sale; the final-head portable EXE reopened that same profile and synchronized it once. This does not constitute a Squirrel installer upgrade. |
| Fiscal/CBMS fail-closed state | **VERIFIED PASS** by source and existing environment tests: both feature flags default false; production rejects enabling either; CBMS adapter only permits simulated loopback in test. Offline receipt source marks `NOT A TAX INVOICE`. No official invoice or external transmission occurred. |

The packaged smoke suite passed **3/3** in 24.6 seconds. An independent old-to-new portable profile run passed **1/1** in 3.6 seconds. Development Electron smoke also passed **3/3** after the harness change, desktop units passed **14/14**, and the production fiscal/CBMS environment guard passed **6/6** with synthetic variables ([log](evidence/stage4b/fiscal-guard.log)). The first guard attempt had no required `DATABASE_URL` or `AUTH_SECRET` and failed at test setup; the configured rerun passed. These test counts overlap in coverage and are reported separately.

### Measured timings

| Measure | Final portable run | Earlier-to-final portable run | Scope |
| --- | ---: | ---: | --- |
| Startup to unlocked sale UI | 462 ms | 527 ms | Test fixture had pre-provisioned local approval. |
| Cash checkout click to saved receipt | 62 ms | 65 ms | One synthetic item; local SQLite and simulated printer failure. |
| Restart through recovered pending receipt | 551 ms | 1,498 ms | Same disposable profile. |
| Manual sync UI response | 54 ms | 60 ms | Local HTTP mock, not real network/backend. |
| Electron main process RSS after sale | 108 MB | 109 MB | Renderer/child process memory and CPU were not measured. |

These are single-run observations, not p50/p95 performance acceptance or target-store operating thresholds.

## Status and remaining physical checks

| Status | Evidence or required action |
| --- | --- |
| **VERIFIED PASS** | Both artifact digests/provenance, packaged startup, mock login, local cash sale and receipt, application close/restart recovery, portable version upgrade preservation, mock duplicate sync and automatic reconnect, disabled official fiscal/CBMS guards. |
| **PARTIAL** | The Windows host and actual packaged EXE were exercised, but the backend was mocked; stock, payment and fiscal records were not reconciled against a live Stage 4B PostgreSQL test backend. Device encryption and full process memory were not observable without added access/instrumentation. |
| **FAILED** | No reproducible application defect was found in the completed packaged smoke runs. The Stage 4A artifact path/provenance checklist contained an error and is corrected in this update. |
| **NOT TESTED** | Physical 58 mm, 80 mm and A4 printing; dedicated barcode scanner; two physical terminals; store network interruption; real payment instrument; witnessed hard power cut; storage exhaustion; physical backup media and key recovery; target-store p50/p95 throughput. The founder confirmed no scanner, printer or second computer is available. |
| **BLOCKED** | Isolated Squirrel install/installer upgrade is awaiting a separate Windows test account with sufficient C: space and no operational POS profile; the founder can provide these but they are not provisioned yet. Completed disk encryption and recovery-key access require founder account action and verification. Power interruption requires founder witness and a disposable test device/UPS arrangement. |

## Safe witnessed test plan

1. Use a dedicated Windows test account and a disposable local approval/profile with synthetic products and cash only. Record baseline profile files, their SHA-256 and one locally completed receipt ID. Keep the normal POS profiles closed and untouched.
2. Install the verified review build only after confirming adequate C: space and isolation. Make a synthetic pending receipt, then hard-power-cycle the **test** machine with the founder present. Do not interrupt an operational terminal or PostgreSQL production host.
3. After boot, record recovery time, verify the signed local receipt and amount, reconnect to an isolated test backend, and reconcile exactly one sale/payment/stock movement and applicable review invoice or an explicit unresolved record. Repeat with the earlier installer version before testing a Squirrel upgrade.
4. Attach actual 58 mm, 80 mm and A4 printers and a scanner. Photograph synthetic receipts showing `NOT A TAX INVOICE`, verify widths/totals and reprint identity, and preserve signed logs with device model, firmware, driver, operator and timestamp. For two-terminal work, record each terminal ID and isolate the test network before controlled outages.

## Founder actions

Provision the offered separate test Windows account with at least 2 GB free on C: before the Squirrel installer/upgrade check. The founder confirmed there is no scanner, receipt printer, A4 printer or second computer; those physical checks remain **NOT TESTED** without purchasing equipment. Arrange a witnessed disposable power-interruption window only when a safe test device and backup exist. For encryption, preserve a verified backup, finish the Microsoft-account prompt personally if desired, and verify recovery-key access independently; do not send the key. These actions do not authorize changing operating-system settings, production data, DNS, fiscal issuance or live CBMS configuration.
