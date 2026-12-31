import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import { getCreatorCommissionSummary } from "@/modules/creator-commission/commission.service";
import { createCreatorAction, saveMemberPriceRuleAction } from "./actions";

export const dynamic = "force-dynamic";

const nepalDateTimeInput = (time: number) => new Date(time + 345 * 60_000).toISOString().slice(0, 16);
const nepalDisplay = new Intl.DateTimeFormat("en-NP", { timeZone: "Asia/Kathmandu", dateStyle: "medium", timeStyle: "short" });
function priceRuleStatus(rule: { active: boolean; startsAt: Date; endsAt: Date }, now: number) {
  if (!rule.active) return "Paused";
  if (rule.startsAt.getTime() > now) return "Scheduled";
  if (rule.endsAt.getTime() <= now) return "Expired";
  return "Active now";
}
const priceErrors: Record<string, string> = {
  PRODUCT_NOT_AVAILABLE: "Choose an active product from the SKU list.",
  INVALID_MEMBER_PRICE: "Member price must be between the listed cost and regular price.",
  INVALID_PRICE_PERIOD: "The end date must be later than the start date.",
};

export default async function MemberPricingPage({ searchParams }: { searchParams: Promise<{ error?: string; success?: string }> }) {
  await requirePageRole([Role.OWNER_ADMIN]);
  const query = await searchParams;
  const [creators, rules, products, clock] = await Promise.all([
    prisma.creator.findMany({ orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.memberPriceRule.findMany({ include: { product: { select: { sku: true, name: true, sellingPrice: true } } }, orderBy: { updatedAt: "desc" }, take: 100 }),
    prisma.product.findMany({ where: { active: true }, select: { sku: true, name: true, costPrice: true, sellingPrice: true }, orderBy: [{ name: "asc" }, { sku: "asc" }] }),
    prisma.$queryRaw<Array<{ epochMs: bigint }>>`SELECT (EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::bigint AS "epochMs"`,
  ]);
  const summaries = await Promise.all(creators.map((creator) => getCreatorCommissionSummary(creator.id)));
  const now = Number(clock[0].epochMs);
  return <div className="page-stack">
    <header className="page-header"><div><p className="eyebrow">Management</p><h2>Lite membership, prices and creators</h2><p className="muted">Owner-controlled membership prices and creator commission. POS and COD use Lite data.</p></div></header>
    {query.error && <p className="error-message" role="alert">{priceErrors[query.error] ?? `Operation failed: ${query.error}`}</p>}
    {query.success && <p className="success-message" role="status">Saved: {query.success}</p>}
    <section className="panel"><div className="panel-heading"><h3>Create creator</h3></div>
      <p className="muted">Match the website creator code. Verify the phone and paste the member’s website pass under Customers before the first sale. Linked founders earn the creator 1% of net POS and delivered COD merchandise for 12 months from website registration. After a 14-day hold, earnings become payable on the first of the following month (Nepal time). Record transfers in Finance.</p>
      <form action={createCreatorAction} className="form-grid">
        <label>Creator code<input name="code" required minLength={3} maxLength={30} /></label>
        <label>Name<input name="name" required /></label>
        <label>Phone<input name="phone" required inputMode="tel" /></label>
        <div className="form-actions span-2"><button className="primary-button" type="submit">Create creator</button></div>
      </form>
    </section>
    <section className="panel"><div className="panel-heading"><h3>Set member price</h3></div>
      <p className="muted">Choose an active product, then set its member price for one tier and channel. The price must be between the listed cost and regular price. Dates use Nepal time.</p>
      <form action={saveMemberPriceRuleAction} className="form-grid">
        <label>Product / SKU<select name="sku" defaultValue="" required>
          <option value="" disabled>Choose a product</option>
          {products.map((product) => <option key={product.sku} value={product.sku}>{product.sku} — {product.name} · cost Rs {product.costPrice.toFixed(2)} · regular Rs {product.sellingPrice.toFixed(2)}</option>)}
        </select></label>
        <label>Member price (NPR)<input name="memberPrice" type="number" min="0" step="0.01" required /></label>
        <label>Tier<select name="tier"><option value="REGISTERED_MEMBER">Registered member</option><option value="FOUNDING_1000">Founding 1,000</option></select></label>
        <label>Channel<select name="channel"><option value="POS">POS</option><option value="COD">COD</option></select></label>
        <label>Starts at<input name="startsAt" type="datetime-local" defaultValue={nepalDateTimeInput(now - 60_000)} required /></label>
        <label>Ends at<input name="endsAt" type="datetime-local" defaultValue={nepalDateTimeInput(now + 365 * 86_400_000)} required /></label>
        <label><input name="active" type="checkbox" defaultChecked /> Active</label>
        <div className="form-actions span-2"><button className="primary-button" type="submit" disabled={products.length === 0}>Save member price</button></div>
      </form>
    </section>
    <section className="panel"><div className="panel-heading"><h3>Price rules</h3></div><div className="table-wrap"><table className="data-table"><thead><tr><th>SKU</th><th>Tier</th><th>Channel</th><th>Regular</th><th>Member</th><th>Period (Nepal time)</th><th>Status</th></tr></thead><tbody>{rules.map((rule) => <tr key={rule.id}><td>{rule.product.sku}</td><td>{rule.tier}</td><td>{rule.channel}</td><td>Rs {rule.product.sellingPrice.toFixed(2)}</td><td>Rs {rule.memberPrice.toFixed(2)}</td><td>{nepalDisplay.format(rule.startsAt)} – {nepalDisplay.format(rule.endsAt)}</td><td>{priceRuleStatus(rule, now)}</td></tr>)}</tbody></table></div></section>
    <section className="panel"><div className="panel-heading"><h3>Creators and commission</h3></div><div className="table-wrap"><table className="data-table"><thead><tr><th>Code</th><th>Name</th><th>Status</th><th>Ledger balance</th><th>Pending</th><th>Available</th></tr></thead><tbody>{summaries.map((item) => item && <tr key={item.creator.id}><td>{item.creator.code}</td><td>{item.creator.name}</td><td>{item.creator.status}</td><td>Rs {item.total.toFixed(2)}</td><td>Rs {item.pending.toFixed(2)}</td><td>Rs {item.available.toFixed(2)}</td></tr>)}</tbody></table></div></section>
  </div>;
}
