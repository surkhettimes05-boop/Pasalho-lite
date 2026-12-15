import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import { createReviewTaxRateAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function TaxReviewPage({ searchParams }: {
  searchParams: Promise<{ error?: string; success?: string }>;
}) {
  await requirePageRole([Role.OWNER_ADMIN]);
  const query = await searchParams;
  const rates = await prisma.taxRateVersion.findMany({
    where: { classification: "TAXABLE" }, orderBy: { effectiveFrom: "desc" },
    include: { configuredBy: { select: { name: true } } },
  });
  return <div className="page-stack narrow-page">
    <header className="page-header"><div><p className="eyebrow">Fiscal review</p><h2>Tax rate versions</h2>
      <p className="muted">Internal review only. These rates do not enable official invoices.</p></div>
      <Link className="text-link" href="/products">Back to products</Link></header>
    {query.error ? <p className="error-message" role="alert">The rate could not be saved. Check the date, rate and evidence.</p> : null}
    {query.success ? <p role="status">Review rate version saved.</p> : null}
    <section className="panel"><h3>Add taxable rate version</h3>
      <form action={createReviewTaxRateAction} className="form-grid">
        <label>Effective at (Nepal local time)<input name="effectiveAt" type="datetime-local" required /></label>
        <label>Rate percent<input name="ratePercent" inputMode="decimal" required placeholder="Synthetic test rate" /></label>
        <label className="span-2">Evidence or review reference<input name="evidence" required maxLength={500} /></label>
        <div className="form-actions span-2"><button className="primary-button" type="submit">Add review version</button></div>
      </form>
    </section>
    <section className="panel"><h3>Recorded versions</h3>
      {rates.length === 0 ? <p className="muted">No rate has been configured.</p> :
        <ul>{rates.map((rate) => <li key={rate.id}>Version {rate.version}: {rate.ratePercent.toFixed(4)}% from {rate.effectiveFrom.toLocaleString("en-NP", { timeZone: "Asia/Kathmandu" })} — {rate.evidence} ({rate.configuredBy.name})</li>)}</ul>}
    </section>
  </div>;
}
