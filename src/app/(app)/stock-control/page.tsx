import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Prisma,Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { requirePageRole } from "@/lib/auth/require-role";
import { formatNepalDateTime } from "@/lib/time";
import { reorder,statement,traceLots } from "@/modules/inventory/planning";
import { submitControl } from "./actions";

export const dynamic="force-dynamic";
export default async function StockControl({searchParams}:{searchParams:Promise<{sku?:string;supplier?:string;error?:string;saved?:string;statement?:string}>}){
  const actor=await requirePageRole([Role.OWNER_ADMIN,Role.WAREHOUSE_STAFF]);
  const owner=actor.role===Role.OWNER_ADMIN;
  const q=await searchParams;
  const sku=q.sku?.trim().toUpperCase()??"";
  const product=owner && sku?await prisma.product.findUnique({where:{sku},include:{packs:true}}):null;
  const suppliers=owner?await prisma.supplier.findMany({where:{active:true},orderBy:{name:"asc"}}):[];
  const supplier=suppliers.find(s=>s.id===q.supplier);
  const orders=owner?await prisma.purchaseOrder.findMany({where:{...(product?{productId:product.id}:{}),...(supplier?{supplierId:supplier.id}:{})},orderBy:[{closed:"asc"},{createdAt:"desc"}],take:100}):[];
  const counts=await prisma.stockCount.findMany({where:{approvedAt:null},orderBy:{cutoff:"asc"}});
  const names=await prisma.product.findMany({where:{id:{in:[...counts,...orders].map(x=>x.productId)}},select:{id:true,sku:true,name:true}});
  const lots=await prisma.stockLot.findMany({where:{OR:[{id:{in:counts.flatMap(c=>c.lotId?[c.lotId]:[])}},...(product?[{productId:product.id}]:[])]}});
  const bills=supplier?await statement(actor.role,supplier.id):[];
  const net=bills.reduce((sum,b)=>sum.add(b.balance),new Prisma.Decimal(0));
  const trace=product?.trackLots?await traceLots(actor.role,product.id):[];
  const suggestions=owner?await reorder(actor.role,sku):[];
  function fields(op:string,id=randomUUID() as string){
    return <><input type="hidden" name="id" value={id}/><input type="hidden" name="op" value={op}/>
      <input type="hidden" name="sku" value={sku}/><input type="hidden" name="productId" value={product?.id??""}/>
      <input type="hidden" name="supplierId" value={supplier?.id??""}/></>;
  }
  return <main className="page-stack">
    <header className="page-header"><h2>Stock control</h2><Link href="/receiving">Receive goods →</Link></header>
    {q.error && <p role="alert" className="error-message">{q.error}</p>}
    {q.saved && <p role="status">Saved and recorded in the audit log.</p>}
    <section className="panel"><h3>Blind counts · {counts.length} open</h3>
      <p>Count physical units at the cutoff. Record later sales and deliveries separately. The system preserves those movements.</p>
      {counts.map(c=>{
        const repeat=c.counted && c.counted.sub(c.baseline).abs().gt(c.threshold) && !c.recount;
        const lot=lots.find(l=>l.id===c.lotId);
        const item=names.find(n=>n.id===c.productId);
        return <article key={c.id}><h4>{item?.sku} · {item?.name} {lot && "· "+lot.code+" · "+lot.id.slice(-6)}</h4>
          <p>Cutoff {formatNepalDateTime(c.cutoff)}</p>
          {!c.counted || repeat ? <form action={submitControl} className="form-grid">{fields(repeat?"recount":"count",c.id)}
            <label>{repeat?"Recount":"Physical units"}<input required inputMode="decimal" name="quantity"/></label><button>Submit count</button></form>
          : owner?<form action={submitControl} className="form-grid">{fields("approve",c.id)}
            <p>Expected {c.baseline.toString()} · Count {c.counted.toString()} · Recount {c.recount?.toString()??"—"} · Adjustment {(c.recount??c.counted).sub(c.baseline).toString()}</p>
            <label>Reason<select name="reason">{["COUNT","DAMAGE","THEFT","EXPIRY","FOUND"].map(r=><option key={r}>{r}</option>)}</select></label>
            <button>Approve and post</button></form>:<p>Awaiting owner approval</p>}
        </article>;
      })}
    </section>
    {owner && <>
    <section className="panel"><h3>Choose an item or supplier</h3>
      <form className="form-grid"><label>Exact SKU<input name="sku" defaultValue={sku}/></label>
      <label>Supplier<select name="supplier" defaultValue={supplier?.id??""}><option value="">All suppliers</option>
      {suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><button>Load records</button></form>
      {sku && !product && <p>SKU not found.</p>}
    </section>
    {product && <section className="panel" key={product.id}><h3>{product.name} · {product.category} · {product.unit}</h3>
      <form className="form-grid" action={submitControl}>{fields("start")}
        {product.trackLots && <label>Lot<select name="lotId" required>{lots.filter(l=>l.productId===product.id).map(l=><option key={l.id} value={l.id}>{l.code} · {l.expiresOn?.toISOString().slice(0,10)} · {l.id.slice(-6)}</option>)}</select></label>}
        <label>Recount when variance exceeds<input name="threshold" required defaultValue="0"/></label><button>Start blind count</button>
      </form>
      {trace.length>0 && <details><summary>Lot trace · receipts and stock removed</summary>
        {trace.map((l,i)=><p key={i}>
          {l.code} · {l.expires??"Quarantine"} · {l.original?.toString()} received · {l.remaining.toString()} remaining ·{" "}
          {l.receipt && <Link href={"/receiving/"+l.receipt}>{l.supplier??"Supplier receipt"}</Link>}
          {l.reference && <> · {l.units?.toString()} out · {l.kind==="SALE" || l.kind==="CUSTOMER_ORDER"
            ? <Link href={(l.kind==="SALE"?"/pos/":"/orders/")+l.reference}>{l.kind} {l.reference}</Link>
            : l.kind+" "+l.reference}</>}
        </p>)}
      </details>}
      <details><summary>Catalogue and reorder settings</summary>
        <form className="form-grid" action={submitControl}>{fields("profile")}
        {([["brand","Brand"],["parentCategory","Parent category"],["variantGroup","Variant group"],["shelf","Shelf"],["taxClass","Tax classification"],["reorderQty","Minimum reorder units"],["leadDays","Lead time in days"]] as const).map(([k,label])=>
          <label key={k}>{label}<input name={k} defaultValue={product[k]?.toString()??""}/></label>)}
        <button>Save settings</button></form>
        <p>Pack barcodes use the current price per stock unit.</p>
        {product.packs.map(p=><p key={p.code}>{p.code} · {p.label} × {p.units.toString()}</p>)}
        <form className="form-grid" action={submitControl}>{fields("pack")}
          <label>Barcode<input name="code" required/></label><label>Pack name<input name="label" required/></label>
          <label>Stock units per scan<input name="units" defaultValue="1" required/></label><button>Add barcode</button>
        </form>
      </details>
      {supplier && <form action={submitControl} className="form-grid">{fields("order")}
        <label>Order units from {supplier.name}<input name="quantity" required/></label>
        <label>Agreed cost per unit<input name="unitCost" defaultValue={product.costPrice.toFixed(2)} required/></label><button>Create purchase order</button>
      </form>}
    </section>}
    <section className="panel"><h3>Purchase orders · first 100</h3>
      <p>Select an SKU and supplier above to order. Select the matching order on each receipt line. Free units do not consume ordered units.</p>
      {orders.map(o=><article key={o.id}>
        <strong>{names.find(n=>n.id===o.productId)?.sku} · {suppliers.find(s=>s.id===o.supplierId)?.name}</strong>
        <p>{o.id} · Rs {o.unitCost.toFixed(2)} each · Received {o.received.toString()} of {o.quantity.toString()} · Difference {o.quantity.sub(o.received).toString()}</p>
        {o.closed?<p>Closed</p>:<form action={submitControl}>{fields("closeOrder",o.id)}<button>Cancel remaining units</button></form>}
      </article>)}
    </section>
    {supplier && <section className="panel"><h3>{supplier.name} · supplier statement</h3>
      <form action={submitControl} className="form-grid">{fields("terms")}<label>Credit days<input required name="termDays" defaultValue={supplier.termDays}/></label><button>Save terms</button></form>
      <p>Net payable Rs {net.toFixed(2)}. Direct receipts have no tracked payable. Negative balances represent unapplied credits.</p>
      <form className="form-grid"><input type="hidden" name="supplier" value={supplier.id}/><input type="hidden" name="sku" value={sku}/>
        <label>Supplier statement balance<input name="statement" required defaultValue={q.statement}/></label><button>Compare balances</button></form>
      {q.statement && /^-?\d{1,12}(\.\d{1,2})?$/.test(q.statement) && <p>Ledger less supplier statement Rs {net.sub(q.statement).toFixed(2)}</p>}
      <div className="table-wrap"><table className="data-table"><thead><tr>{["Invoice","Gross","Payments","Credits","Balance","Due","Age"].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{bills.map(b=><tr key={b.id}><td><Link href={"/receiving/"+b.id}>{b.ref}</Link></td>
        {[b.gross,b.paid,b.credit,b.balance].map((v,i)=><td key={i}>{v.toFixed(2)}</td>)}<td>{b.due??"—"}</td>
        <td>{b.balance.lte(0)||b.late===null?"—":b.late<=0?"Current":b.late<=30?"1–30 days":b.late<=60?"31–60 days":b.late<=90?"61–90 days":"90+ days"}</td>
      </tr>)}</tbody></table></div>
    </section>}
    <section className="panel"><h3>Suggested purchases · first 100</h3>
      <p>Thirty-day net sales × lead days ÷ 30, plus minimum stock, less available units and open orders. Positive shortages round up to at least the minimum reorder quantity.</p>
      {suggestions.map(r=><p key={r.sku}><Link href={"/stock-control?sku="+encodeURIComponent(r.sku)}>{r.sku}</Link> · Sold {r.sold.toString()} · Available {r.available.toString()} · On order {r.pending.toString()} · Buy {r.buy.toString()}</p>)}
    </section>
    </>}
  </main>;
}
