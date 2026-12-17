import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { getNepalOperatingDateKey } from "@/lib/time";
import { reviewExportKinds } from "@/modules/reports/fiscal-review-export";
import { getFiscalReviewReport, type ReviewPeriodInput } from "@/modules/reports/fiscal-review-report.service";

export const dynamic = "force-dynamic";

const names: Record<string, string> = {
  sales: "Sales", purchases: "Purchases and supplier evidence", "vat-sales": "VAT sales lines",
  "unclassified-products": "Current unclassified SKU list",
  returns: "Returns and tax adjustments", notes: "Review credit/debit notes",
  sequence: "Internal sequence", cash: "Cash and electronic reconciliation",
  audit: "Audit evidence", summary: "VAT and classification summary", discrepancies: "Discrepancies",
};

export default async function FiscalReviewReportsPage({ searchParams }: {
  searchParams: Promise<{ periodKind?: string; start?: string; end?: string; label?: string }>;
}) {
  const actor = await requirePageRole([Role.OWNER_ADMIN]);
  const params = await searchParams;
  const today = getNepalOperatingDateKey();
  const kind = params.periodKind === "MONTH_AD" || params.periodKind === "EXPLICIT_FISCAL_YEAR"
    ? params.periodKind : "DAY";
  const input: ReviewPeriodInput = { kind, startDateKey: params.start ?? today,
    endDateKey: params.end ?? today, label: params.label ?? "" };
  let report: Awaited<ReturnType<typeof getFiscalReviewReport>> | null = null;
  let error: string | null = null;
  try { report = await getFiscalReviewReport(actor, input); }
  catch (cause) { error = cause instanceof Error ? cause.message : "Review period unavailable."; }
  return <div className="page-stack">
    <header className="page-header"><div><p className="eyebrow">Fiscal review</p><h2>Regulatory review registers</h2>
      <p className="muted">REVIEW ONLY — NOT FOR OFFICIAL FILING. Dates use Nepal operating days.</p></div>
      <Link href="/reports">Operational reports</Link></header>
    <section className="panel"><h3>Reporting period</h3>
      <p className="muted">Daily and AD calendar-month ranges are checked against their exact boundaries.
        Enter a verified start, end and label for a fiscal-year review; no statutory year boundary is assumed.</p>
      <form method="get" className="report-range-form">
        <label>Kind<select name="periodKind" defaultValue={kind}>
          <option value="DAY">Day</option><option value="MONTH_AD">AD calendar month</option>
          <option value="EXPLICIT_FISCAL_YEAR">Explicit fiscal-year range</option>
        </select></label>
        <label>Start<input type="date" name="start" defaultValue={input.startDateKey} required /></label>
        <label>End<input type="date" name="end" defaultValue={input.endDateKey} required /></label>
        <label>Verified label<input name="label" defaultValue={input.label} maxLength={100} /></label>
        <button type="submit">Run review</button>
      </form>
    </section>
    {error ? <p className="error-message" role="alert">{error}</p> : null}
    {report ? <>
      <section className="panel"><p className="eyebrow">{report.marking}</p><h3>Reconciled summary</h3>
        <div className="table-wrap"><table className="data-table"><tbody>
          {Object.entries(report.summary).map(([key, value]) => <tr key={key}><th>{key}</th><td>{value ?? "Not determined from purchase evidence"}</td></tr>)}
        </tbody></table></div>
        <p className="muted">Documented purchase eligibility is a gross evidence amount. Purchase input VAT and legally claimable credit are not calculated from the available records.</p>
      </section>
      <section className="panel"><h3>Registers and exports</h3>
        <p className="muted">Exports log the actor, period, register, row count and digest. CSV and Excel-compatible UTF-8 CSV escape spreadsheet formulas.</p>
        <div className="table-wrap"><table className="data-table"><thead><tr><th>Register</th><th>Rows</th><th>Export</th></tr></thead><tbody>
          {reviewExportKinds.map((entry) => {
            const counts: Record<string, number> = { sales: report.salesRegister.length, purchases: report.purchaseRegister.length,
              "vat-sales": report.vatSalesRegister.length, "unclassified-products": report.unclassifiedProductRegister.length,
              returns: report.returnRegister.length,
              notes: report.noteRegister.length, sequence: report.sequenceRegister.length,
              cash: report.cashRegister.length, audit: -1, summary: 1, discrepancies: report.discrepancies.length };
            return <tr key={entry}><td>{names[entry]}</td><td>{counts[entry] < 0 ? "Current period" : counts[entry]}</td>
              <td><form action="/api/fiscal-review/reports" method="post">
                <input type="hidden" name="kind" value={entry} />
                <input type="hidden" name="periodKind" value={input.kind} />
                <input type="hidden" name="startDateKey" value={input.startDateKey} />
                <input type="hidden" name="endDateKey" value={input.endDateKey} />
                <input type="hidden" name="label" value={input.label} />
                <button type="submit" name="format" value="csv">CSV</button>{" "}
                <button type="submit" name="format" value="excel">Excel CSV</button>
              </form></td></tr>;
          })}
        </tbody></table></div>
      </section>
      <section className="panel"><h3>Neutral discrepancies ({report.discrepancies.length})</h3>
        {report.discrepancies.length ? <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Code</th><th>Reference</th><th>Detail</th></tr></thead><tbody>
            {report.discrepancies.slice(0, 100).map((item, index) => <tr key={`${item.code}-${item.reference}-${index}`}>
              <td>{item.code}</td><td>{item.reference}</td><td>{item.detail}</td></tr>)}
          </tbody></table></div> : <p className="muted">No discrepancy detected in the selected review period.</p>}
      </section>
    </> : null}
  </div>;
}
