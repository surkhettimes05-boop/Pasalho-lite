import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { pilot, clearDay, recordPilot } from "@/modules/reports/pilot";

async function submit(data: FormData) {
  "use server";
  const actor = await requirePageRole([Role.OWNER_ADMIN]);
  try {
    await recordPilot(actor, Object.fromEntries(data.entries()));
  } catch {
    redirect("/pilot?error=1");
  }
  revalidatePath("/pilot");
  redirect("/pilot");
}
export default async function Pilot({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const actor = await requirePageRole([Role.OWNER_ADMIN]);
  const report = await pilot(actor.role);
  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Owner · one counter</p>
          <h2>Store pilot</h2>
        </div>
        <Link href="/reports">Reports</Link>
        <Link href="/finance">Finance</Link>
        <Link href="/checkout-control">Settlements</Link>
      </header>
      {(await searchParams).error && (
        <p role="alert" className="error-message">
          Review could not be saved. Check evidence, exceptions and current
          close.
        </p>
      )}
      <section className="panel">
        <h3>{report.streak} of 14 consecutive trading days checked</h3>
        <p>
          {report.streak === 14 && !report.issues.length
            ? "Ready for a manual expansion review."
            : "Keep expansion on hold."}{" "}
          This count never authorizes another register or commercial billing.
        </p>
        <p>
          Includes the latest Nepal dates with sales, delivered orders or
          refunds. A missing or reopened close breaks the count. Confirm the
          trading calendar independently.
        </p>
        {report.issues.length > 0 && (
          <p role="alert" className="error-message">
            Resolve store exceptions in Reports first ·{" "}
            {report.issues.map(([name, n]) => name + " " + n).join(" · ")}
          </p>
        )}
        <p>
          Before marking a day checked, verify the physical stock count, drawer,
          outstanding payments, official invoice links, reconciliation and
          incident log. Record a stop for any lost receipt, duplicate payment,
          incorrect invoice, unexplained difference or failed recovery. Pause
          the affected operation separately.
        </p>
      </section>
      {!report.rows.length && (
        <section className="panel">No trading records yet.</section>
      )}
      {report.rows.map((d) => (
        <section className="panel" key={d.day}>
          <div className="panel-heading">
            <h3>
              {d.day} · {d.documents} documents
            </h3>
            {d.closeId ? (
              <Link href={"/daily-close/" + d.closeId}>
                Drawer variance Rs {d.variance}
              </Link>
            ) : (
              <Link href="/daily-close">Missing close</Link>
            )}
          </div>
          <p>
            Unlinked documents {d.unlinked} · unresolved payments {d.pending} ·
            journal differences {d.unposted} · unmatched bank entries {d.bank}
          </p>
          <p>
            {d.decision === "PILOT_STOP"
              ? "Stopped"
              : d.decision === "PILOT_CHECKED" && clearDay(d)
                ? "Checked"
                : "Awaiting review"}{" "}
            {d.note && " · " + d.note}
          </p>
          {d.closeId && (
            <form className="form-grid" action={submit}>
              <input type="hidden" name="id" value={d.closeId} />
              <label>
                Evidence or incident reference
                <input
                  name="note"
                  required
                  minLength={8}
                  maxLength={240}
                  placeholder="Log reference, no customer details"
                />
              </label>
              <label>
                Decision
                <select required name="decision" defaultValue="">
                  <option value="">Choose</option>
                  <option value="PILOT_STOP">Stop and investigate</option>
                  {clearDay(d) && !report.issues.length && (
                    <option value="PILOT_CHECKED">All checks completed</option>
                  )}
                </select>
              </label>
              <button>Record review</button>
            </form>
          )}
        </section>
      ))}
    </div>
  );
}
