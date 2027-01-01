import Link from "next/link";
import { notFound } from "next/navigation";
import { Role } from "@/generated/prisma/client";
import { changeLiteMemberStatusAction, enrollLiteMemberAction } from "@/app/(app)/customers/actions";
import { requirePageRole } from "@/lib/auth/require-role";
import { formatNepalDateTime } from "@/lib/time";
import { getCustomerById } from "@/modules/customers/customer.service";
import { isLoyaltyEarningEnabled } from "@/modules/loyalty/loyalty.service";

export const dynamic = "force-dynamic";

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ success?: string; error?: string }>;
}) {
  const user = await requirePageRole([Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const { id } = await params;
  const query = await searchParams;
  const customer = await getCustomerById(id);
  const loyaltyEnabled = isLoyaltyEarningEnabled();

  if (!customer) {
    notFound();
  }

  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Customer</p>
          <h2>{customer.name ?? customer.phoneDisplay}</h2>
          <p className="muted">
            {customer.phoneDisplay} · {customer.phoneNormalized}
          </p>
        </div>
        <Link className="text-link" href="/customers">
          Back to customers
        </Link>
      </header>

      {query.success === "member-enrolled" || query.success === "member-status-updated" ? (
        <p className="success-message" role="status">
          Lite membership updated.
        </p>
      ) : null}

      {query.error ? (
        <p className="error-message" role="alert">
          Membership could not be updated ({query.error}).
        </p>
      ) : null}

      {query.success === "created" ? (
        <p className="success-message" role="status">
          Customer created with a zero-balance loyalty account.
        </p>
      ) : null}

      {user.role === Role.OWNER_ADMIN ? (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Lite membership</p>
              <h3>Member enrollment and creator attribution</h3>
              <p className="muted">
                Verify the customer phone before enrolling. Creator attribution is fixed at enrollment.
              </p>
            </div>
          </div>
          {customer.membershipNumber === null ? (
            <form action={enrollLiteMemberAction} className="form-grid">
              <input type="hidden" name="customerId" value={customer.id} />
              <label>Tier
                <select name="tier" required>
                  <option value="REGISTERED_MEMBER">Registered member</option>
                  <option value="FOUNDING_1000">Founding 1,000</option>
                </select>
              </label>
              <label>Website pass (required for Founding 1,000 only)
                <input name="founderPass" autoComplete="off" placeholder="Paste signed F1 pass" maxLength={180} autoCapitalize="none" />
              </label>
              <label>Phone verification method
                <select name="verificationMethod" required><option value="IN_PERSON">In person</option><option value="CALLBACK">Call back</option></select>
              </label>
              <label>Verification note<input name="verificationNote" required minLength={3} placeholder="How was the number confirmed?" /></label>
              <label className="span-2"><input name="phoneVerified" type="checkbox" required /> I verified this customer&apos;s mobile number.</label>
              <div className="form-actions span-2">
                <button className="primary-button" type="submit">
                  Enroll verified customer
                </button>
              </div>
            </form>
          ) : (
            <div>
              <p>Member #{customer.membershipNumber} · {customer.membershipTier} · {customer.membershipStatus}</p>
              <p className="muted">Creator: {customer.creator ? `${customer.creator.name} (${customer.creator.code})` : "None"}</p>
              <form action={changeLiteMemberStatusAction} className="form-grid">
              <input type="hidden" name="customerId" value={customer.id} />
              <label>Status
                <select name="status" defaultValue={customer.membershipStatus ?? "ACTIVE"}>
                  <option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option><option value="CANCELLED">Cancelled</option>
                </select>
              </label>
              <label>Reason<input name="reason" required minLength={3} /></label>
              <div className="form-actions span-2"><button className="primary-button" type="submit">Update status</button></div>
              </form>
            </div>
          )}
        </section>
      ) : null}

      <section className="summary-grid">
        <article className="summary-card">
          <span>{loyaltyEnabled ? "Points" : "Historical points"}</span>
          <strong>{customer.loyaltyAccount?.pointBalance ?? 0}</strong>
          <small>
            {loyaltyEnabled
              ? "No redemption in V1"
              : "Historical balance preserved; new earning is disabled."}
          </small>
        </article>
        <article className="summary-card">
          <span>Spend remainder</span>
          <strong>
            Rs {customer.loyaltyAccount?.spendRemainder.toFixed(2) ?? "0.00"}
          </strong>
          <small>
            {loyaltyEnabled
              ? "Carried toward the next Rs 500 threshold"
              : "Historical remainder is read-only"}
          </small>
        </article>
        <article className="summary-card">
          <span>Net eligible spend</span>
          <strong>Rs {customer.loyaltyEligibleSpendTotal.toFixed(2)}</strong>
          <small>Sum of loyalty ledger spend deltas</small>
        </article>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Purchase history</p>
            <h3>Recent POS sales</h3>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Time</th>
                <th>Items</th>
                <th>Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {customer.sales.length === 0 ? (
                <tr>
                  <td colSpan={5} className="empty-cell">
                    No identified POS sales yet.
                  </td>
                </tr>
              ) : (
                customer.sales.map((sale) => (
                  <tr key={sale.id}>
                    <td>
                      <Link className="text-link" href={`/pos/${sale.id}`}>
                        {sale.receiptNumber}
                      </Link>
                    </td>
                    <td>{formatNepalDateTime(sale.finalizedAt)}</td>
                    <td>{sale.items.length}</td>
                    <td>Rs {sale.total.toFixed(2)}</td>
                    <td>{sale.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Loyalty ledger</p>
            <h3>Recent transactions</h3>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Type</th>
                <th>Points</th>
                <th>Eligible spend</th>
                <th>Source</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {customer.loyaltyTransactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-cell">
                    No loyalty transactions yet.
                  </td>
                </tr>
              ) : (
                customer.loyaltyTransactions.map((transaction) => (
                  <tr key={transaction.id}>
                    <td>{formatNepalDateTime(transaction.createdAt)}</td>
                    <td>{transaction.type}</td>
                    <td>
                      {transaction.pointsDelta >= 0 ? "+" : ""}
                      {transaction.pointsDelta}
                    </td>
                    <td>
                      {Number(transaction.eligibleSpendDelta) >= 0 ? "+" : ""}
                      Rs {transaction.eligibleSpendDelta.toFixed(2)}
                    </td>
                    <td>
                      {transaction.sourceType}
                      <small>{transaction.sourceId}</small>
                    </td>
                    <td>{transaction.reason ?? "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
