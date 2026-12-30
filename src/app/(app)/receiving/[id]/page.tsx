import { submitControl } from "@/app/(app)/stock-control/actions";
import Link from "next/link";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { paySupplierAction } from "../actions";
import { Role, Prisma } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import { formatNepalDateTime } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function ReceiptDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ success?: string; saved?:string;error?:string }>;
}) {
  const actor = await requirePageRole([Role.OWNER_ADMIN, Role.WAREHOUSE_STAFF]);
  const { id } = await params;
  const query = await searchParams;

  const receipt = await prisma.purchaseReceipt.findUnique({
    where: { id },
    include: {
      supplier: true,
      postedBy: {
        select: {
          name: true,
          email: true,
        },
      },
      items: {
        include: {
          product: {
            select: {
              sku: true,
              name: true,
              unit: true,
            },
          },
        },
      },
    },
  });

  if (!receipt) {
    notFound();
  }

  const totalCost = receipt.items.reduce(
    (sum, item) => sum.add(item.lineTotal),
    new Prisma.Decimal(0),
  );
  const payments = actor.role === Role.OWNER_ADMIN && receipt.dueOn
    ? await prisma.supplierSettlement.findMany({where:{receiptId:id},orderBy:{createdAt:"asc"}}) : [];
  const credits=await prisma.supplierCredit.findMany({where:{receiptId:id}});
  const movements=await prisma.inventoryMovement.findMany({where:{referenceId:id,type:"PURCHASE_RECEIPT"},select:{id:true}});
  const lots=await prisma.stockLot.findMany({where:{movementId:{in:movements.map(m=>m.id)}}});
  const due = credits.reduce((v,c)=>v.sub(c.amount),payments.reduce((value,p)=>value.sub(p.amount),totalCost));

  return (
    <div className="page-stack narrow-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Purchase receipt</p>
          <h2>{receipt.receiptNumber}</h2>
          <p className="muted">
            Posted receipts are immutable receiving evidence.
          </p>
        </div>
        <Link className="text-link" href="/receiving">
          Back to receiving
        </Link>
      </header>
      {query.error && <p role="alert">{query.error}</p>}
      {query.saved && <p role="status">Stock removed and supplier credit posted.</p>}
      {actor.role===Role.OWNER_ADMIN && receipt.status==="POSTED" && receipt.supplierId && <details className="panel">
        <summary>Supplier returns · {credits.length} credits</summary>
        <p>Return physical goods from this receipt. The credit uses discounted cost across paid and free units. Freight is excluded. No cash changes hands.</p>
        {receipt.items.map(item=>{
          const options=lots.filter(l=>l.productId===item.productId);
          return <form key={item.id} action={submitControl} className="form-grid">
            <input type="hidden" name="op" value="return"/><input type="hidden" name="id" value={randomUUID()}/>
            <input type="hidden" name="receipt" value={id}/><input type="hidden" name="itemId" value={item.id}/>
            <label>{item.product.sku} · Return units<input name="quantity" required inputMode="decimal"/></label>
            {options.length>0 && <label>Original lot<select name="lotId" required>
              {options.map(l=><option key={l.id} value={l.id}>{l.code} · {l.remaining.toString()} left</option>)}
            </select></label>}
            <label>Credit note reference<input name="reference" required/></label><button>Post supplier return</button>
          </form>;
        })}
        {credits.map(c=><p key={c.id}>{c.reference} · {receipt.items.find(i=>i.id===c.itemId)?.product.sku} × {c.quantity.toString()} · Rs {c.amount.toFixed(2)}</p>)}
      </details>}
      {receipt.dueOn && actor.role === Role.OWNER_ADMIN && <section className="panel">
        <h3>Supplier balance · Rs {due.toFixed(2)}</h3>
        <p>Due {receipt.dueOn.toISOString().slice(0,10)}</p>
        {payments.map(p=><p key={p.id}>{formatNepalDateTime(p.createdAt)} · {p.method} · {p.reference} · Rs {p.amount.toFixed(2)}</p>)}
        {query.success==="payment-failed" && <p role="alert">Check payment history, amount, reference and day status before retrying.</p>}
        {due.gt(0) && <form action={paySupplierAction} className="form-grid">
          <input type="hidden" name="receiptId" value={id}/>
          <input type="hidden" name="idempotencyKey" value={randomUUID()}/>
          <label>Amount paid (NPR)<input required name="amount" inputMode="decimal"/></label>
          <label>Payment reference<input required minLength={3} name="reference"/></label>
          <label>Paid from<select name="method"><option value="BANK">Bank</option><option value="CASH">Cash drawer</option></select></label>
          <p>Record a completed payment only. Cash payouts reduce drawer cash automatically. No money is sent.</p>
          <button className="primary-button" type="submit">Record payment</button>
        </form>}
      </section>}

      {query.success === "posted" ? (
        <div className="success-message" role="status">
          Receipt posted. Store stock is updated and these products are available
          to POS and orders.
        </div>
      ) : null}

      <section className="summary-grid">
        <article className="summary-card">
          <span>Supplier</span>
          <strong className="summary-text">
            {receipt.supplier?.name ?? "—"}
          </strong>
          <small>{receipt.supplierReference ?? "No supplier reference"}</small>
        </article>
        <article className="summary-card">
          <span>Received</span>
          <strong className="summary-text">
            {formatNepalDateTime(receipt.receivedAt)}
          </strong>
          <small>Nepal operational time</small>
        </article>
        <article className="summary-card">
          <span>Total received cost</span>
          <strong>Rs {totalCost.toFixed(2)}</strong>
          <small>{receipt.items.length} item line(s)</small>
        </article>
      </section>

      <section className="panel">
        <div className="receipt-meta">
          <div>
            <span>Status</span>
            <strong>{receipt.status}</strong>
          </div>
          <div>
            <span>Posted by</span>
            <strong>{receipt.postedBy?.name ?? "—"}</strong>
          </div>
          <div>
            <span>Notes</span>
            <strong>{receipt.notes ?? "—"}</strong>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th>Paid + free / lot</th>
                <th>Unit cost</th>
                <th>Line total</th>
              </tr>
            </thead>
            <tbody>
              {receipt.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.product.sku}</td>
                  <td>{item.product.name}</td>
                  <td>
                    {item.quantity.toString()} + {item.freeQuantity.toString()} {item.product.unit}
                    {lots.filter(l=>l.productId===item.productId).map(l=><small key={l.id}> · {l.code} · {l.expiresOn?.toISOString().slice(0,10)} · {l.remaining.toString()} left</small>)}
                    {Array.isArray(item.lots) && item.lots.map((entry,index)=>{
                      if(!entry || typeof entry!=="object" || Array.isArray(entry))return null;
                      return <small key={index}> · Received {String(entry.code)} × {String(entry.quantity)}</small>;
                    })}
                    {item.orderId && <small> · PO {item.orderId}</small>}
                  </td>
                  <td>Rs {item.unitCost.toFixed(2)}</td>
                  <td>Rs {item.lineTotal.toFixed(2)}
                    {item.discount.gt(0) && <small> · discount {item.discount.toFixed(2)}</small>}
                    {item.freightShare.gt(0) && <small> · freight {item.freightShare.toFixed(2)}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
