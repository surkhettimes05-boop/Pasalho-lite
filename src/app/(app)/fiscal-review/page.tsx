import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import { searchReviewDocuments } from "@/modules/fiscal/fiscal-document";
import { configureReviewBuyerAction, configureReviewProfileAction, prepareReviewReprintAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function FiscalReviewPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = await requirePageRole([Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const { q = "" } = await searchParams;
  const invoices = await searchReviewDocuments(actor, q);
  const stores = actor.role === Role.OWNER_ADMIN ? await prisma.location.findMany({ where: { type: "STORE" }, orderBy: { name: "asc" } }) : [];
  return <div className="page-stack"><header className="page-header"><div><p className="eyebrow">Fiscal review</p>
    <h2>Review invoices</h2><p className="muted">NOT A TAX INVOICE. Internal evidence only; no official issuance.</p>
    {actor.role === Role.OWNER_ADMIN ? <Link href="/fiscal-review/cbms">CBMS simulation evidence</Link> : null}</div></header>
    <section className="panel"><form method="get" className="form-grid"><label>Search receipt, buyer or series
      <input name="q" defaultValue={q.slice(0, 100)} maxLength={100} /></label>
      <div className="form-actions"><button type="submit">Search</button></div></form></section>
    {actor.role === Role.OWNER_ADMIN ? <section className="panel"><h3>Review identity settings</h3>
      <p className="muted">New versions affect future review captures only. Use verified identifiers; blank fields stay blank.</p>
      <form action={configureReviewProfileAction} className="form-grid">
        <label>Store<select name="storeLocationId" required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>
        <label>Seller name<input name="sellerName" maxLength={200} required /></label>
        <label>Seller PAN<input name="sellerPan" maxLength={200} /></label><label>Seller VAT<input name="sellerVat" maxLength={200} /></label>
        <label>Branch<input name="branchLabel" maxLength={200} /></label><label>Fiscal year label<input name="fiscalYearLabel" maxLength={200} /></label>
        <label>Address<input name="address" maxLength={200} /></label><label>Phone<input name="phone" maxLength={200} /></label>
        <div className="form-actions"><button type="submit">Save review profile version</button></div></form>
      <h3>Buyer review identifiers</h3><form action={configureReviewBuyerAction} className="form-grid">
        <label>Customer ID<input name="customerId" required /></label><label>Buyer PAN<input name="pan" maxLength={100} /></label>
        <label>Buyer VAT<input name="vat" maxLength={100} /></label><div className="form-actions"><button type="submit">Save buyer IDs</button></div></form>
    </section> : null}
    <section className="panel"><h3>Captured reviews</h3>{invoices.length === 0 ? <p>No review invoices found.</p> :
      <div className="table-wrap"><table><thead><tr><th>Review number</th><th>Receipt</th><th>Captured</th><th>Total</th><th>Actions</th></tr></thead>
      <tbody>{invoices.map((invoice) => <tr key={invoice.id}><td>{invoice.internalNumber}</td><td>{invoice.sale.receiptNumber}</td>
        <td>{invoice.capturedAt.toLocaleString("en-NP", { timeZone: "Asia/Kathmandu" })}</td><td>{invoice.currency} {invoice.total.toFixed(2)}</td>
        <td>{invoice.document ? <><Link href={`/api/fiscal-review/invoices/${invoice.id}?format=a4`}>Preview A4</Link>{" · "}
          <Link href={`/api/fiscal-review/invoices/${invoice.id}?format=json`}>Export JSON</Link>{" · "}
          <Link href={`/api/fiscal-review/invoices/${invoice.id}?format=a4&download=1`}>Export HTML</Link>
          <form action={prepareReviewReprintAction}><input type="hidden" name="invoiceId" value={invoice.id} />
            <select name="template" aria-label="Reprint size"><option value="58mm">58mm</option><option value="80mm">80mm</option><option value="a4">A4</option></select>
            <button type="submit">Prepare reprint</button></form></> : "Legacy review evidence"}</td></tr>)}</tbody></table></div>}</section></div>;
}
