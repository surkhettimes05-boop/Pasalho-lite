import Link from "next/link";
import { requirePageRole } from "@/lib/auth/require-role";
import { prisma } from "@/lib/db";
import {
  websiteView,
  configured,
  IdentityConflict,
} from "@/modules/creator-commission/management";
import { saveCreator } from "./actions";
import { CopyLink } from "./copy-link";
import styles from "./page.module.css";

const problems: Record<string, string> = {
  conflict:
    "Details conflict with an existing account or the balance changed. Check both records before proceeding.",
  invalid: "Check the name, Nepal mobile number, email or transfer details.",
  balance: "Check the available balance and accounting period in Finance.",
  sync: "Registration could not be confirmed. Retry with identical details to resume safely.",
  transfer:
    "Could not confirm this update. Check the ledger and original reference before retrying. Do not send money again.",
};
function payment(id: string, op: "store" | "pay", amount: string) {
  if (Number(amount) <= 0) return null;
  return (
    <form className={styles.pay} action={saveCreator}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="amount" value={amount} />
      <label>
        Bank reference
        <input name="reference" minLength={3} maxLength={120} required />
      </label>
      <label className={styles.check}>
        <input type="checkbox" name="confirmed" value="yes" required /> I
        already transferred Rs {amount} for{" "}
        {op === "store" ? "store" : "website"} earnings.
      </label>
      <button className="primary-button">Record transfer</button>
    </form>
  );
}
export default async function Creators({
  searchParams,
}: {
  searchParams: Promise<{
    id?: string;
    issue?: string;
    saved?: string;
    q?: string;
  }>;
}) {
  const actor = await requirePageRole(["OWNER_ADMIN"]);
  const params = await searchParams;
  const query =
    typeof params.q === "string" ? params.q.trim().slice(0, 120) : "";
  const list = await prisma.creator.findMany({
    where: {
      OR: [
        { code: { contains: query, mode: "insensitive" } },
        { name: { contains: query, mode: "insensitive" } },
      ],
    },
    select: { id: true, code: true, name: true },
    orderBy: { name: "asc" },
    take: 51,
  });
  const id = typeof params.id === "string" ? params.id : list[0]?.id;
  const c = id ? await prisma.creator.findUnique({ where: { id } }) : null;
  const enabled = configured();
  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Founding 1,000</p>
          <h2>Creator management</h2>
          <p>
            1% of eligible purchases for 12 months from signup. Returns reduce
            earnings.
          </p>
        </div>
      </header>
      {params.issue && (
        <p role="alert" className="error-message">
          {Object.hasOwn(problems, params.issue)
            ? problems[params.issue]
            : "Check your details."}
        </p>
      )}
      {params.saved && (
        <p role="status" className="success-message">
          {params.saved === "creator"
            ? "Creator connected."
            : "Ledger updated."}
        </p>
      )}
      {!enabled && (
        <p role="status">
          Website connection is off. Store records remain available. Configure
          the creator service before issuing links.
        </p>
      )}
      <section className="panel">
        <details
          open={
            (!list.length && !query) ||
            params.issue === "sync" ||
            params.issue === "invalid"
          }
        >
          <summary className={styles.summary}>
            Create or connect a creator
          </summary>
          <p>
            Use the creator’s verified Google email. For an existing account,
            enter the same name and mobile number.
          </p>
          <form className="form-grid" action={saveCreator}>
            <input type="hidden" name="op" value="register" />
            <label>
              Full name
              <input name="name" minLength={2} maxLength={120} required />
            </label>
            <label>
              Nepal mobile
              <input name="phone" type="tel" maxLength={25} required />
            </label>
            <label>
              Google email
              <input name="email" type="email" maxLength={254} required />
            </label>
            <div className="form-actions">
              <button disabled={!enabled} className="primary-button">
                Create &amp; get link
              </button>
            </div>
          </form>
        </details>
      </section>
      <section className="panel">
        <form className={styles.search}>
          <input
            type="search"
            name="q"
            aria-label="Search creators"
            placeholder="Name or creator code"
            defaultValue={query}
          />
          <button className="primary-button">Search</button>
        </form>
        <nav className={styles.list} aria-label="Creators">
          {list.slice(0, 50).map((item) => (
            <Link
              key={item.id}
              aria-current={c?.id === item.id ? "page" : undefined}
              href={{ pathname: "/creators", query: { id: item.id, q: query } }}
              prefetch={false}
            >
              {item.name} · {item.code}
            </Link>
          ))}
        </nav>
        {list.length > 50 && (
          <p>Showing 50. Search by code to narrow results.</p>
        )}
        {!list.length && <p>No matching creators.</p>}
      </section>
      {c && <Details key={c.id} actor={actor} c={c} enabled={enabled} />}
    </div>
  );
}
async function Details({
  actor,
  c,
  enabled,
}: {
  actor: Parameters<typeof websiteView>[0];
  c: {
    id: string;
    name: string;
    code: string;
    phone: string | null;
    status: string;
  };
  enabled: boolean;
}) {
  const id = c.id;
  const [web, local] = await Promise.all([
    enabled
      ? websiteView(actor, c).catch((e) =>
          e instanceof IdentityConflict ? ("unlinked" as const) : null,
        )
      : null,
    prisma.$transaction(
      async (tx) => {
        const [balances] = await tx.$queryRaw<
          { pending: string; due: string; paid: string; sales: string }[]
        >`SELECT pending::text, (matured-settled)::text due,settled::text paid,
 (SELECT coalesce(sum("eligibleSpend"),0)::text FROM "CreatorCommissionEntry" WHERE "creatorId"=${id}) sales
 FROM finance_creator WHERE id=${id}`;
        const members = await tx.$queryRaw<
          { id: string; name: string | null; slot: number; sales: string }[]
        >`SELECT c.id,c.name,f.slot,coalesce(sum(e."eligibleSpend"),0)::text sales FROM "FounderLink" f JOIN "Customer" c ON c.id=f.customer LEFT JOIN "CreatorCommissionEntry" e ON e."customerId"=c.id AND e."creatorId"=f.creator WHERE f.creator=${id} GROUP BY c.id,f.slot ORDER BY f.slot DESC`;
        const transfers = await tx.bookEntry.findMany({
          where: { creator: id },
          orderBy: { posted: "desc" },
          take: 10,
        });
        return { balances, members, transfers };
      },
      { isolationLevel: "RepeatableRead" },
    ),
  ]);
  const online = typeof web === "object" ? web : null;
  return (
    <>
      <section className="panel">
        <p className="eyebrow">
          {c.code} · {c.status}
        </p>
        <h2>{c.name}</h2>
        {online?.link && <Link href={"/creator?slug="+online.slug}>Preview creator dashboard →</Link>}
        {online?.link && online.src ? (
          <div className={styles.share}>
            <a href={online.src} download={c.code + ".gif"}>
              <img
                src={online.src}
                width={175}
                height={175}
                alt={"Download referral QR for " + c.name}
              />
            </a>
            <div>
              <strong>Founding member signup</strong>
              <p>
                <a href={online.link} target="_blank" rel="noreferrer">
                  {online.link}
                </a>
              </p>
              <CopyLink url={online.link} />{" "}
              <a href={online.src} download={c.code + ".gif"}>
                Download QR code
              </a>
              <p>
                {online.visits} visits · {online.founders} website members ·{" "}
                {local.members.length} linked in Lite
              </p>
            </div>
          </div>
        ) : (
          <p>
            {web === "unlinked"
              ? "Use Create or connect with matching account details."
              : online
                ? "Sharing disabled for inactive creator."
                : "Website details unavailable. Refresh to retry."}
          </p>
        )}
      </section>
      <div className={styles.grid}>
        <section className="panel">
          <h3>Store and COD</h3>
          <Totals {...local.balances} />
          {c.status === "ACTIVE" &&
            payment(id, "store", Number(local.balances.due).toFixed(2))}
          <details>
            <summary>Linked members ({local.members.length})</summary>
            {local.members.map((m) => (
              <p key={m.id}>
                <Link href={"/customers/" + m.id}>
                  #{m.slot} {m.name}
                </Link>{" "}
                · Rs {m.sales}
              </p>
            ))}
          </details>
          <details>
            <summary>Recent store transfers</summary>
            {local.transfers.map((t) => (
              <p key={t.key}>
                {t.origin ? "Reversal · " : ""}
                {t.memo} · Rs {t.amount.toFixed(2)}
              </p>
            ))}
          </details>
        </section>
        <section className="panel">
          <h3>Website</h3>
          {online ? (
            <>
              <Totals {...online} />
              {!!online.legacy ? (
                <p>
                  Legacy POS records found. Reconcile website payouts separately
                  before settlement.
                </p>
              ) : (
                online.active &&
                c.status === "ACTIVE" && (
                  <>
                    {!!online.ready && (
                      <form action={saveCreator}>
                        <input type="hidden" name="id" value={id} />
                        <button
                          className="primary-button"
                          name="op"
                          value="approve"
                        >
                          Approve {online.ready} matured rewards
                        </button>
                      </form>
                    )}
                    {payment(id, "pay", online.due)}
                  </>
                )
              )}
              <details>
                <summary>Latest website members</summary>
                {online.recent.map((m) => (
                  <p key={m.slot}>
                    #{m.slot} {m.name}
                  </p>
                ))}
              </details>
              <details>
                <summary>Recent website transfers</summary>
                {online.transfers.map((t, i) => (
                  <p key={i}>
                    {t.ref} · Rs {t.amount}
                  </p>
                ))}
              </details>
            </>
          ) : (
            <p>Reconnect to view website sales and transfers.</p>
          )}
        </section>
      </div>
      <p className="muted">
        Match customers by founding number. The same member can appear on both
        lists. Record separate bank transfers for each channel. This screen
        never moves money.{" "}
        <Link href="/finance?tab=Creators">Review Finance</Link>
      </p>
    </>
  );
}
function Totals({
  sales,
  pending,
  paid,
  due,
}: {
  sales: string;
  pending: string;
  paid: string;
  due: string;
}) {
  return (
    <dl className={styles.money}>
      {Object.entries({
        "Eligible sales": sales,
        Pending: pending,
        Transferred: paid,
        "Due after credits": due,
      }).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            Rs{" "}
            {Number(value).toLocaleString("en-IN", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </dd>
        </div>
      ))}
    </dl>
  );
}
