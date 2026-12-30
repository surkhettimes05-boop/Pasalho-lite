import { randomUUID } from "node:crypto";
import { outstanding } from "@/modules/receiving/payable";
import { getNepalOperatingDateKey } from "@/lib/time";
import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import {
  createSupplierAction,
  postReceiptAction,
} from "@/app/(app)/receiving/actions";
import { ReceiveStockForm } from "@/components/receive-stock-form";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import { formatNepalDateTime } from "@/lib/time";
import { getReceiptPage } from "@/modules/receiving/receipt.service";

const errors: Record<string, string> = {
  DUPLICATE_INVOICE:"This supplier invoice is already posted.",
  COUNT_ACTIVE:"Complete the stock count before changing lot tracking.",
  PO_MISMATCH:"Check the purchase order, SKU, supplier and outstanding quantity.",
  INVOICE_REQUIRED: "Enter an invoice reference for credit purchases.",
  LOT_REQUIRED:"Use distinct lot codes with future expiry. Lot quantities must include free units. Start at zero stock.",
  SUPPLIER_NOT_FOUND: "Select an active supplier.",
  STORE_NOT_FOUND: "The store is unavailable.",
  PRODUCT_NOT_AVAILABLE:
    "Every receipt item must use an active catalog product.",
  IDEMPOTENCY_CONFLICT:
    "This receipt request conflicts with an earlier request.",
  INVALID_RECEIVING_INPUT:
    "Check the supplier and receipt item fields.",
  RECEIVING_OPERATION_FAILED:
    "The receiving operation could not be completed.",
};

function pageNumber(value: string | undefined) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function pageHref(page: number) {
  return `/receiving?page=${page}`;
}

export const dynamic = "force-dynamic";

export default async function ReceivingPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    success?: string;
    page?: string;
  }>;
}) {
  const actor = await requirePageRole([Role.OWNER_ADMIN, Role.WAREHOUSE_STAFF]);
  const payables = actor.role === Role.OWNER_ADMIN ? await outstanding(actor.role) : [];
  const params = await searchParams;
  const currentPage = pageNumber(params.page);

  const [suppliers, products, history, orders] = await Promise.all([
    prisma.supplier.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
      },
    }),
    prisma.product.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: {
        id: true,
        sku: true,
        barcode: true,
        name: true,
        unit: true,
        costPrice: true,
      },
    }),
    getReceiptPage(currentPage, 30),
    prisma.purchaseOrder.findMany({where:{closed:false},orderBy:{createdAt:"asc"}}),
  ]);

  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Inventory</p>
          <h2>Receive stock</h2>
          <p className="muted">
            Post physical supplier deliveries directly into the store. A
            posted receipt is historical evidence and cannot be edited.
          </p>
        </div>
        <span className="status-badge">{history.total} receipts</span>
      </header>
      <Link className="text-link" href="/stock-control">Purchase orders, counts and supplier statements →</Link>
      {payables.length > 0 && <details className="panel">
        <summary>Open supplier credit invoices ({payables.length})</summary>
        {payables.map(p=><p key={p.id}><Link href={`/receiving/${p.id}`}>{p.name} · {p.invoice}</Link>
          {" · Rs "}{p.balance.toFixed(2)} · {p.due < getNepalOperatingDateKey() ? "Overdue" : "Due"} {p.due}</p>)}
      </details>}

      {params.error ? (
        <p className="error-message" role="alert">
          {errors[params.error] ?? "The receiving operation failed."}
        </p>
      ) : null}

      {params.success === "supplier" ? (
        <p className="success-message" role="status">
          Supplier added.
        </p>
      ) : null}

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Supplier</p>
            <h3>{suppliers.length === 0 ? "Add a supplier" : "Suppliers"}</h3>
            <p className="muted">
              {suppliers.length === 0
                ? "Add one supplier to start receiving stock."
                : `${suppliers.length} supplier(s) available. Choose one in the receipt below.`}
            </p>
          </div>
        </div>
        <details open={suppliers.length === 0}>
          <summary>
            {suppliers.length === 0 ? "Supplier details" : "Add another supplier"}
          </summary>
          <form action={createSupplierAction} className="form-grid product-extra-fields">
            <label>
              Supplier name
              <input name="name" required placeholder="Supplier / distributor" />
            </label>
            <label>
              Phone
              <input name="phone" placeholder="Optional" />
            </label>
            <label className="span-2">
              Notes
              <input name="notes" placeholder="Optional" />
            </label>
            <div className="form-actions span-2">
              <button className="secondary-light-button" type="submit">
                Add supplier
              </button>
            </div>
          </form>
        </details>
      </section>

      <section className="panel">
        {suppliers.length === 0 ? (
          <div className="empty-state">
            <h3>Add a supplier first</h3>
            <p className="muted">
              At least one active supplier is required before stock can be
              received.
            </p>
          </div>
        ) : products.length === 0 ? (
          <div className="empty-state">
            <h3>Add products first</h3>
            <p className="muted">
              Receiving can only post against active catalog SKUs.
            </p>
          </div>
        ) : (
          <ReceiveStockForm allowCredit={actor.role === Role.OWNER_ADMIN}
            suppliers={suppliers}
            orders={orders.map(o=>({id:o.id,productId:o.productId,supplierId:o.supplierId,
              remaining:o.quantity.sub(o.received).toString(),cost:o.unitCost.toFixed(2)}))}
            products={products.map((product) => ({
              ...product,
              costPrice: product.costPrice.toFixed(2),
            }))}
            idempotencyKey={randomUUID()}
            action={postReceiptAction}
          />
        )}
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">History</p>
            <h3>Posted receipts</h3>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Received</th>
                <th>Supplier</th>
                <th>Reference</th>
                <th>Items</th>
                <th>Total cost</th>
                <th>Posted by</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {history.receipts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="empty-cell">
                    No purchase receipts posted yet.
                  </td>
                </tr>
              ) : (
                history.receipts.map((receipt) => (
                  <tr key={receipt.id}>
                    <td>
                      <Link
                        className="text-link"
                        href={`/receiving/${receipt.id}`}
                      >
                        {receipt.receiptNumber}
                      </Link>
                    </td>
                    <td>{formatNepalDateTime(receipt.receivedAt)}</td>
                    <td>{receipt.supplier?.name ?? "—"}</td>
                    <td>{receipt.supplierReference ?? "—"}</td>
                    <td>{receipt.items.length}</td>
                    <td>
                      Rs{" "}
                      {receipt.items
                        .reduce(
                          (sum, item) => sum + Number(item.lineTotal),
                          0,
                        )
                        .toFixed(2)}
                    </td>
                    <td>{receipt.postedBy?.name ?? "—"}</td>
                    <td>
                      <span className="type-pill">{receipt.status}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="pagination">
          <span>
            Page {history.page} of {history.totalPages} · {history.total} receipt
            {history.total === 1 ? "" : "s"}
          </span>
          <div>
            {history.page > 1 ? (
              <Link className="text-link" href={pageHref(history.page - 1)}>
                Previous
              </Link>
            ) : null}
            {history.page < history.totalPages ? (
              <Link className="text-link" href={pageHref(history.page + 1)}>
                Next
              </Link>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
