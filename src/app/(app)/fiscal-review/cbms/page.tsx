import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { getCbmsReviewDashboard } from "@/modules/cbms/cbms-review.service";
import { recordCbmsReviewAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function CbmsReviewPage() {
  const actor = await requirePageRole([Role.OWNER_ADMIN]);
  const dashboard = await getCbmsReviewDashboard(actor);
  return <div className="page-stack"><header className="page-header"><div><p className="eyebrow">Fiscal review</p>
    <h2>CBMS simulation evidence</h2><p className="muted">REVIEW ONLY — NOT A TAX INVOICE. No official fiscal issuance or live CBMS transmission.</p>
    <Link href="/fiscal-review">Review invoices</Link></div></header>
    <section className="panel"><h3>Reconciliation</h3><p>Missing outbox records, including legacy invoices: {dashboard.missingOutboxCount}.</p>
      <p>Document hash mismatches in the latest 200 records: {dashboard.hashMismatchCount}.</p>
      <p>All records: pending {dashboard.counts.PENDING}, in flight {dashboard.counts.IN_FLIGHT}, retry wait {dashboard.counts.RETRY_WAIT},
        acknowledged {dashboard.counts.ACKNOWLEDGED}, rejected {dashboard.counts.REJECTED}, unresolved {dashboard.counts.UNRESOLVED}.</p></section>
    <section className="panel"><h3>Latest 200 transmission records</h3><div className="table-wrap"><table><thead><tr><th>Review invoice</th><th>Status</th><th>Attempts</th><th>Evidence</th><th>Manual review</th></tr></thead>
      <tbody>{dashboard.rows.map((row) => <tr key={row.id}><td>{row.series} / {row.internalNumber}</td><td>{row.status}</td>
        <td>{row.attemptCount}</td><td>{row.documentHashMatches ? "Document hash matches" : "HASH MISMATCH"}{row.lastAttempt ? `; ${row.lastAttempt.event}: ${row.lastAttempt.outcome}` : ""}</td>
        <td>{row.status === "UNRESOLVED" || row.status === "REJECTED" ? <form action={recordCbmsReviewAction}>
          <input type="hidden" name="outboxId" value={row.id} /><label>Neutral review note<input name="reason" minLength={3} maxLength={500} required /></label>
          <button type="submit">Record review</button></form> : "—"}</td></tr>)}</tbody></table></div></section></div>;
}
