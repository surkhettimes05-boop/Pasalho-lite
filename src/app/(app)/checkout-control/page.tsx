import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Role, Prisma } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import {
  getNepalOperatingDateKey,
  parseOperatingDate,
  formatNepalDateTime,
} from "@/lib/time";
import { manageCheckout } from "./actions";
export default async function Checkout({
  searchParams,
}: {
  searchParams: Promise<{
    day?: string;
    notice?: string;
    error?: string;
    page?: string;
  }>;
}) {
  await requirePageRole([Role.OWNER_ADMIN]);
  const q = await searchParams;
  const today = getNepalOperatingDateKey();
  let date = parseOperatingDate(today);
  try {
    if (q.day && q.day <= today) date = parseOperatingDate(q.day);
  } catch {}
  const day = date.toISOString().slice(0, 10);
  const page = Math.max(1, Math.min(100000, parseInt(q.page ?? "1", 10) || 1));
  const [suppliers, offers, events, pending, legs] = await Promise.all([
    prisma.supplier.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    prisma.$queryRaw<
      {
        id: string;
        name: string;
        sku: string;
        minQty: string;
        discount: string;
        partner: string | null;
        supplier: string | null;
        startsAt: Date;
        endsAt: Date;
      }[]
    >`
SELECT o.id,o.name,p.sku,o."minQty"::text,o.discount::text,c.sku AS partner,s.name AS supplier,o."startsAt",o."endsAt"
FROM "Offer" o JOIN "Product" p ON p.id=o."productId" LEFT JOIN "Product" c ON c.id=o."companionId"
LEFT JOIN "Supplier" s ON s.id=o."supplierId" WHERE o.active AND o."endsAt">now() ORDER BY o."startsAt"`,
    prisma.settlementEvent.findMany({
      where: { day: date },
      orderBy: [{ createdAt: "desc" }, { eventKey: "asc" }],
    }),
    prisma.paymentAllocation.groupBy({
      by: ["method", "state"],
      where: { method: { in: ["QR", "CARD"] } },
      _count: true,
      _sum: { amount: true },
    }),
    prisma.$queryRaw<
      {
        id: string;
        method: string;
        reference: string | null;
        amount: string;
        state: string;
        sale: string;
        receipt: string;
        refund: string;
        createdAt: Date;
      }[]
    >`
SELECT a.id,a.method,a.reference,a.amount::text,a.state,s.id AS sale,s."receiptNumber" AS receipt,a."createdAt",
coalesce((SELECT sum(r.amount) FROM "RefundAllocation" r WHERE r."allocationId"=a.id),0)::text AS refund
FROM "PaymentAllocation" a JOIN "Payment" p ON p.id=a."paymentId" JOIN "Sale" s ON s.id=p."sourceId"
WHERE a.method IN ('QR','CARD') AND (a.state NOT IN ('CONFIRMED','REFUNDED') OR
 (a.state='CONFIRMED' AND EXISTS (SELECT 1 FROM "RefundAllocation" r WHERE r."allocationId"=a.id)))
ORDER BY (a.state='LEGACY'),a."createdAt" DESC,a.id LIMIT 51 OFFSET ${(page - 1) * 50}`,
  ]);
  const issues = events.filter(
    (e) =>
      !["MATCHED", "DUPLICATE"].includes(e.result) ||
      (["FAILED", "REVERSED"].includes(e.state) && e.result === "MATCHED"),
  );
  const sum = (rows: typeof events) =>
    rows
      .reduce((acc, e) => acc.add(e.amount), new Prisma.Decimal(0))
      .toFixed(2);
  return (
    <div className="page-stack">
      <header className="page-header">
        <h2>Offers and settlements</h2>
        <Link href="/pos">Back to register</Link>
      </header>
      {q.notice && <p role="status">{q.notice}</p>}
      {q.error && (
        <p className="error-message" role="alert">
          {q.error}
        </p>
      )}
      <section className="panel">
        <h3>Card and QR review · all days</h3>
        <p>
          Gross amounts by current state. Verify receipts on the merchant
          device. Refunds require a separate payout.
        </p>
        {pending.map((p) => (
          <p key={p.method + p.state}>
            {p.method} {p.state} · {p._count} · Rs {p._sum.amount?.toFixed(2)}
          </p>
        ))}
        <h4>Open items and refunds to verify</h4>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Recorded</th>
                <th>Method</th>
                <th>Reference</th>
                <th>Amount</th>
                <th>Refund allocated</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {legs.slice(0, 50).map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link href={"/pos/" + l.sale}>{l.receipt}</Link>
                  </td>
                  <td>{formatNepalDateTime(l.createdAt)}</td>
                  <td>{l.method}</td>
                  <td>{l.reference ?? "No reference"}</td>
                  <td>{l.amount}</td>
                  <td>{l.refund}</td>
                  <td>{l.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page > 1 && (
          <Link href={"?day=" + day + "&page=" + (page - 1)}>Previous 50</Link>
        )}{" "}
        {legs.length > 50 && (
          <Link href={"?day=" + day + "&page=" + (page + 1)}>Next 50</Link>
        )}
      </section>
      <section className="panel">
        <h3>Statement for {day}</h3>
        <form>
          <label>
            Statement date
            <input
              type="date"
              name="day"
              required
              max={today}
              defaultValue={day}
            />
          </label>
          <button>View day</button>
        </form>
        <p>
          New confirmations Rs{" "}
          {sum(
            events.filter(
              (e) => e.result === "MATCHED" && e.state === "CONFIRMED",
            ),
          )}{" "}
          · {issues.length} exception events totalling Rs {sum(issues)}
        </p>
        <details>
          <summary>Review {events.length} events</summary>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Method</th>
                  <th>Reference</th>
                  <th>Amount</th>
                  <th>State</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td>{e.eventKey}</td>
                    <td>{e.method}</td>
                    <td>{e.reference}</td>
                    <td>{e.amount.toFixed(2)}</td>
                    <td>{e.state}</td>
                    <td>{e.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <form action={manageCheckout} className="page-stack">
          <input type="hidden" name="action" value="statement" />
          <input type="hidden" name="day" value={day} />
          <label>
            Upload merchant CSV for {day} (up to 500 rows)
            <input type="file" name="file" accept=".csv,text/csv" />
          </label>
          <label>
            Or paste CSV if no file selected
            <textarea
              name="statement"
              placeholder="event,method,reference,amount,state"
              maxLength={150000}
            />
          </label>
          <p>
            Use event,method,reference,amount,state as the header. Example row{" "}
            <code>EV123,QR,TX123,1305.00,CONFIRMED</code>. Only use verified
            merchant records.
          </p>
          <button className="primary-button">Import statement for {day}</button>
        </form>
      </section>
      <section className="panel">
        <h3>Current and scheduled register offers</h3>
        {offers.map((o) => (
          <form key={o.id} action={manageCheckout}>
            <input type="hidden" name="action" value="stop" />
            <input type="hidden" name="id" value={o.id} />
            <strong>
              {o.name} · {o.sku}
            </strong>{" "}
            · minimum {o.minQty} · Rs {o.discount} off each{" "}
            {o.partner && " with " + o.partner}{" "}
            {o.supplier && " funded by " + o.supplier} ·{" "}
            {formatNepalDateTime(o.startsAt)} to {formatNepalDateTime(o.endsAt)}{" "}
            <button>Stop offer</button>
          </form>
        ))}
        <h4>Create offer</h4>
        <p>
          Lowest eligible price wins. Discounts never stack. The minimum price
          is the higher of product cost and store average cost. Times are local
          to Nepal.
        </p>
        <form action={manageCheckout} className="page-stack">
          <input type="hidden" name="action" value="create" />
          <input type="hidden" name="id" value={randomUUID()} />
          <label>
            Offer name shown at checkout
            <input name="name" minLength={2} maxLength={60} required />
          </label>
          <label>
            Product SKU
            <input name="sku" required />
          </label>
          <label>
            Minimum quantity
            <input
              type="number"
              name="minQty"
              min="0.001"
              step="0.001"
              defaultValue="1"
              required
            />
          </label>
          <label>
            Discount per unit in Rs
            <input
              type="number"
              name="discount"
              min="0.01"
              step="0.01"
              required
            />
          </label>
          <label>
            Require another SKU in cart (optional)
            <input name="companion" />
          </label>
          <label>
            Funding
            <select name="supplierId">
              <option value="">Store</option>
              {suppliers.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Starts
            <input type="datetime-local" name="startsAt" required />
          </label>
          <label>
            Ends
            <input type="datetime-local" name="endsAt" required />
          </label>
          <button className="primary-button">Save offer</button>
        </form>
      </section>
    </div>
  );
}
