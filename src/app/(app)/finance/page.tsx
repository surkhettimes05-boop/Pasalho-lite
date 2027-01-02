import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { getNepalOperatingDateKey } from "@/lib/time";
import { finance, period, sections } from "@/modules/reports/books";
import { record } from "./actions";

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const owner = await requirePageRole([Role.OWNER_ADMIN]);
  const today = getNepalOperatingDateKey(),
    q = await searchParams;
  const from = q.from ?? today,
    to = q.to ?? today,
    tab = sections.find((s) => s === q.tab) ?? "Journal";
  const page = Math.min(100000, Math.max(1, parseInt(q.page, 10) || 1));
  try {
    period(from, to);
  } catch {
    return <Link href="/finance">Invalid range. Return to today’s books.</Link>;
  }
  const r = await finance(owner.role, from, to, tab, page);
  const path = "?from=" + from + "&to=" + to + "&tab=";
  const hidden = (op: string) => (
    <>
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
      <input type="hidden" name="tab" value={tab} />
    </>
  );
  const money = (
    <label>
      Amount (NPR)
      <input type="number" step="0.01" min="0.01" name="amount" required />
    </label>
  );
  const field = (name: string, label: string) => (
    <label>
      {label}
      <input
        name={name}
        required
        maxLength={160}
        minLength={name === "memo" ? 5 : 3}
      />
    </label>
  );
  const account = (name: string) => (
    <label>
      {name}
      <select required name={name}>
        <option value="">Choose account</option>
        {r.trial
          .filter((a) => a.code !== "CommissionDue")
          .map((a) => (
            <option key={a.code}>{a.code}</option>
          ))}
      </select>
    </label>
  );
  const { unlinked, ...ledger } = r.checks;
  const unresolved = Object.values(ledger).some(Boolean) ||
    (r.invoiceLinksRequired && unlinked > 0);
  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Owner · NPR · Nepal dates</p>
          <h2>Finance and accounting</h2>
          <Link href="/reports">Reports</Link> ·{" "}
          <Link href="/checkout-control">Merchant settlements</Link>
        </div>
        <form className="report-range-form">
          <input type="hidden" name="tab" value={tab} />
          <label>
            From
            <input
              name="from"
              type="date"
              max={today}
              required
              defaultValue={from}
            />
          </label>
          <label>
            Through
            <input
              name="to"
              type="date"
              max={today}
              required
              defaultValue={to}
            />
          </label>
          <button>Review dates</button>
        </form>
      </header>
      <section className="panel">
        <h3>
          Review books ·{" "}
          {r.locked ? "Locked through " + r.locked : "No lock yet"}
        </h3>
        <p>
          Internal review only. No tax invoice is issued. Confirm opening
          balances and the accounting policy before relying on these figures.
        </p>
        {q.error ? (
          <p role="alert" className="error-message">
            {q.error.slice(0, 170)}
          </p>
        ) : q.saved ? (
          <p role="status">Request processed. Review the refreshed totals.</p>
        ) : null}
        <p>
          Through {to} · {r.checks.open} unposted ({r.checks.missing} without
          costs) · {r.checks.unmatched} unmatched bank entries ·{" "}
          {r.checks.changed} changed sources · {unlinked} missing external invoice or credit note links
          {r.invoiceLinksRequired ? " (required to close)" : " (advisory)"}
        </p>
        <form action={record}>
          {hidden("post")}
          <button className="primary-button">
            Post eligible events for selected dates
          </button>
        </form>
        <p>
          Repeated posting skips existing entries. Resolve missing costs and
          late events in Unposted. Compare the Sources tab against the journal.
        </p>
      </section>
      <section className="panel">
        <h3>Operating activity</h3>
        <div className="report-value-list">
          {Object.entries(r.activity).map(([k, v]) => (
            <div key={k}>
              <span>{k}</span>
              <strong>{v ?? "—"}</strong>
            </div>
          ))}
        </div>
        <p>
          Collections include pending electronic settlements. Contribution
          excludes provisional and missing costs. Stock figures reflect current
          balances.
        </p>
      </section>
      <section className="panel">
        <h3>Profit and loss · balance sheet · cash flow</h3>
        <p role="status">
          {unresolved
            ? "Incomplete books. Resolve outstanding checks before relying on profit. "
            : ""}
          Posted entries only. Income and cash flow cover this range. Balances
          include earlier periods.
        </p>
        <div className="report-value-list">
          {Object.entries(r.statements).map(([k, v]) => (
            <div key={k}>
              <span>{k}</span>
              <strong>{v.toFixed(2)}</strong>
            </div>
          ))}
        </div>
        <details>
          <summary>Chart of accounts and trial balance</summary>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Type</th>
                  <th>Debit</th>
                  <th>Credit</th>
                  <th>Closing debit less credit</th>
                </tr>
              </thead>
              <tbody>
                {r.trial.map((a) => (
                  <tr key={a.code}>
                    <td>{a.code}</td>
                    <td>{a.kind}</td>
                    <td>{a.debits.toFixed(2)}</td>
                    <td>{a.credits.toFixed(2)}</td>
                    <td>{a.closing.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>
      <section className="panel">
        <div className="panel-heading">
          <h3>
            {tab} · page {page}
          </h3>
          <a href={"/finance/export" + path + tab}>Export accountant CSV</a>
        </div>
        <nav aria-label="Finance reports">
          {sections.map((s) => (
            <span key={s}>
              {s === tab ? (
                <strong>{s}</strong>
              ) : (
                <Link href={path + s}>{s}</Link>
              )}
              {" · "}
            </span>
          ))}
        </nav>
        <p>
          {["Stock", "Creators"].includes(tab)
            ? "Current snapshot across all dates."
            : ["Bank", "Payables", "Unposted"].includes(tab)
              ? "Through " + to
              : "Selected dates only."}{" "}
          {tab === "Creators" &&
            "Matured earnings include reversals. Settled transfers reduce outstanding."}
        </p>
        {r.rows.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {Object.keys(r.rows[0]).map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row, i) => (
                  <tr key={i}>
                    {Object.entries(row).map(([k, v]) => (
                      <td key={k}>{v ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No rows for this view.</p>
        )}
        {page > 1 && (
          <Link href={path + tab + "&page=" + (page - 1)}>Previous 50</Link>
        )}{" "}
        {r.more && (
          <Link href={path + tab + "&page=" + (page + 1)}>Next 50</Link>
        )}
      </section>
      <section className="panel">
        <h3>Owner actions</h3>
        <p>
          Entries post on {to}. Use verified records only. These actions do not
          move money or change the register.
        </p>
        <details>
          <summary>Record adjustment or opening balance</summary>
          <form action={record} className="form-grid">
            {hidden("journal")}
            <input type="hidden" name="id" value={randomUUID()} />
            {account("debit")}
            {account("credit")}
            {money}
            {field("memo", "Reason and evidence")}
            <button>Post journal</button>
          </form>
        </details>
        <details>
          <summary>Reverse a journal entry</summary>
          <form action={record} className="form-grid">
            {hidden("reverse")}
            {field("key", "Original journal key")}
            {field("memo", "Reason for reversal")}
            <button>Post opposite entry</button>
          </form>
        </details>
        <details>
          <summary>Resolve a late event or missing value</summary>
          <form action={record} className="form-grid">
            {hidden("resolve")}
            {field("key", "Unposted event key")}
            {money}
            {field("memo", "Cost evidence or late posting reason")}
            <button>Record with evidence</button>
          </form>
        </details>
        <details>
          <summary>Match bank statement</summary>
          <form action={record} className="form-grid">
            {hidden("match")}
            {field("key", "Bank journal key")}
            {field("reference", "Unique bank line ID")}
            <label>
              Direction
              <select name="side">
                <option>IN</option>
                <option>OUT</option>
              </select>
            </label>
            {money}
            <button>Match bank line</button>
          </form>
        </details>
        <details>
          <summary>Link external invoice or credit note</summary>
          <form action={record} className="form-grid">
            {hidden("invoice")}
            {field("key", "Source from Invoices")}
            {field("reference", "Unique external document ID")}
            {money}
            <button>Verify amount and link</button>
          </form>
        </details>
        <details>
          <summary>Record completed creator bank transfer</summary>
          <form action={record} className="form-grid">
            {hidden("payout")}
            {field("creator", "Creator ID")}
            {field("reference", "Bank transfer reference")}
            {money}
            <button>Record completed payment</button>
          </form>
        </details>
        <details>
          <summary>Lock all dates through {to}</summary>
          <form action={record}>
            {hidden("close")}
            <label>
              <input type="checkbox" name="confirm" value="yes" required /> I
              reconciled the period, reviewed exceptions and verified opening
              balances. This lock is permanent.
            </label>
            <button
              disabled={
                unresolved || to >= today || !!(r.locked && to <= r.locked)
              }
            >
              Lock through {to}
            </button>
          </form>
        </details>
      </section>
    </div>
  );
}
