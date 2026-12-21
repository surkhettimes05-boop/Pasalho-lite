# Synthetic demonstration witness and acceptance record

**Blank template — no witness or IRD acceptance claimed.** Use with [script](IRD-DEMONSTRATION-SCRIPT.md). Attach redacted logs/screenshots and hashes, never passwords, keys, real PAN or customer data. A software rehearsal cannot be marked physical or official acceptance.

| Session field | Entry |
| --- | --- |
| Date/time and location; time zone | `[ ]` |
| Exact source SHA, build/artifact SHA-256, CI run | `[ ]` |
| Synthetic database/profile identifier and fixture hash | `[ ]` |
| Operator and independent witness names/roles | `[ ]` |
| OS, CPU/RAM, scanner/printer models, network and backend | `[ ]` |
| IRD officer, office and written protocol (only if genuinely present) | `[ ]` |

| Check / evidence ID | Expected result | Observed result, log or photo hash | Status: VERIFIED PASS / PARTIAL / FAILED / NOT TESTED / BLOCKED | Witness initials/time |
| --- | --- | --- | --- | --- |
| Isolation and disabled official/live flags | No production access or live transmission | `[ ]` | `[ ]` | `[ ]` |
| Four synthetic classifications, stock and supplier receipt | Movements/register reconcile | `[ ]` | `[ ]` | `[ ]` |
| Cashier login and denied privileged action | Server denial and audit evidence | `[ ]` | `[ ]` | `[ ]` |
| Cash/mocked electronic mixed basket, discount, rounding | Snapshot and payment totals reconcile | `[ ]` | `[ ]` | `[ ]` |
| Unclassified fiscal review attempt | Rejected; normal POS unaffected | `[ ]` | `[ ]` | `[ ]` |
| 58/80/A4 review previews and physical prints | **NOT A TAX INVOICE**; original/reprint identical | `[ ]` | `[ ]` | `[ ]` |
| Partial return, credit note, over-adjustment denial | Original snapshot preserved | `[ ]` | `[ ]` | `[ ]` |
| Registers, cash close, CSV and audit export | Totals/authorization/formula safety reconcile | `[ ]` | `[ ]` | `[ ]` |
| Mock CBMS ACK/timeout/restart | Append-only evidence, ambiguity held, zero live send | `[ ]` | `[ ]` | `[ ]` |
| Offline cash, crash/restart, duplicate sync | Exactly one sale/payment/stock/review record | `[ ]` | `[ ]` | `[ ]` |
| Encrypted backup, wrong key/corruption, isolated restore | Digests/sequence reconcile; record measured times | `[ ]` | `[ ]` | `[ ]` |
| Two physical terminals/network failure/power cut | Witnessed with disposable data | `[ ]` | `[ ]` | `[ ]` |
| Current IRD Annex 3 or successor submission/inspection | Written office criteria and officer result | `[ ]` | `[ ]` | `[ ]` |

**Financial reconciliation:** opening stock `[ ]` + direct receipts `[ ]` − sales `[ ]` + returns `[ ]` = closing stock `[ ]`; gross sales `[ ]` − refunds `[ ]` = net `[ ]`; cash expected `[ ]`, counted `[ ]`, variance `[ ]`; electronic payment evidence `[ ]`; review invoices `[ ]`, outboxes `[ ]`, missing/duplicate internal numbers `[ ]`; VAT snapshot totals `[ ]`; backup and restored digests `[ ]`. Attach SQL/report output with synthetic identifiers.

**Deviation register:** `[ID, reproduction, severity, owner, fix/IRD question, retest evidence]`.

**Witness conclusion:** `[VERIFIED PASS / PARTIAL / FAILED / NOT TESTED / BLOCKED]`; software operator signature `[ ]`; independent witness signature `[ ]`; IRD signature/record **only if actually obtained** `[ ]`. This record never itself grants listing or taxpayer permission.
