import { CashCount } from "@/components/cash-count";
import { prisma } from "@/lib/db";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Role } from "@/generated/prisma/client";
import { units } from "@/modules/daily-close/shifts";
import { shiftAction, closeOperatingDayAction } from "@/app/(app)/daily-close/actions";
import { requirePageRole } from "@/lib/auth/require-role";
import {
  getNepalOperatingDateKey, nepalOperatingDayBounds,
} from "@/lib/time";
import {
  getDailyClosePage,
  getDailyClosePreview,
} from "@/modules/daily-close/daily-close.service";

const errors: Record<string, string> = {
  SHIFT_REQUIRED:"Start a shift before taking payments.",
  SHIFT_PENDING:"Finish counting and obtain owner approval before starting again or closing.",
  SHIFT_MISMATCH:"Match the approved count. For late postings open a follow-up shift and recount.",
  FLOAT_MISMATCH:"Opening cash must match the previous handover or the existing drawer.",
  WRONG_CASHIER:"The assigned cashier or owner must count this drawer.",
  OFFLINE_CASH_UNRESOLVED: "Resolve pending offline receipts before closing.",
  TERMINAL_OWNER_REVIEW:"Owner must document retired or missing terminal reconciliation before closing.",
  TERMINAL_CHECK_REQUIRED: "Confirm all active registers have synchronized, then retry.",
  DAILY_CLOSE_ALREADY_EXISTS:
    "This operating date already has an active CLOSED record.",
  VARIANCE_NOTE_REQUIRED:
    "A non-zero cash variance requires an explanation note.",
  FUTURE_OPERATING_DATE:
    "A future operating date cannot be closed.",
  INVALID_DAILY_CLOSE:
    "Check the operating date, physical cash count and note.",
  DAILY_CLOSE_FAILED:
    "The daily close could not be completed.",
};

export const dynamic = "force-dynamic";

export default async function DailyClosePage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; error?: string }>;
}) {
  const actor=await requirePageRole([Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const params = await searchParams;
  const operatingDate = params.date ?? getNepalOperatingDateKey();
  const [preview, history] = await Promise.all([
    getDailyClosePreview(operatingDate),
    getDailyClosePage(1, 30),
  ]);
  const s = preview.snapshot;
  const shifts=await prisma.cashierShift.findMany({where:{storeId:preview.store.id,day:s.operatingDate},orderBy:{startedAt:"asc"}});
  const staff=await prisma.user.findMany({where:{id:{in:shifts.map(r=>r.cashierId)}},select:{id:true,name:true}});
  const last=shifts.at(-1);
  const pending=last && !last.approvedAt ? last : undefined;
  const owner=actor.role===Role.OWNER_ADMIN;
  const bounds=nepalOperatingDayBounds(operatingDate);
  const retired=await prisma.offlineTerminal.findMany({where:{storeLocationId:preview.store.id,
    createdAt:{lt:bounds.end},revokedAt:{gte:bounds.start}},select:{id:true}});
  const terminals = await prisma.offlineTerminal.findMany({
    where: { storeLocationId: preview.store.id, createdAt:{lt:bounds.end}, revokedAt: null },
    select: { id: true, cashier: { select: { name: true } } },
  });

  return (
    <div className="page-stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Finance</p>
          <h2>Daily close</h2>
          <p className="muted">
            Reconcile the Pasalho Store physical drawer against system cash.
          </p>
        </div>
        <form method="get" className="date-filter-form">
          <input type="date" name="date" defaultValue={operatingDate} />
          <button className="secondary-light-button" type="submit">
            Preview date
          </button>
        </form>
      </header>

      {params.error ? (
        <p className="error-message" role="alert">
          {errors[params.error] ?? "Daily close failed."}
        </p>
      ) : null}

      <section className="panel">
        <h3>Register 01 · cashier handover</h3>
        {owner && <a href={"/daily-close/export?day="+operatingDate} download>Export drawer totals (CSV)</a>}
        <p>Start before the first payment. Carry the approved count into the next shift.</p>
        {shifts.map(r=><article key={r.id}>
          <strong>{staff.find(u=>u.id===r.cashierId)?.name} · {r.startedAt.toLocaleTimeString("en-NP",{timeZone:"Asia/Kathmandu"})}</strong>
          <p>Float Rs {r.opening.toFixed(2)} · {r.counted && r.expected
            ? "Net Rs "+r.expected.sub(r.opening).toFixed(2)+" · Count Rs "+r.counted.toFixed(2)+" · Variance Rs "+r.counted.sub(r.expected).toFixed(2)
            : "Open"} {r.approvedAt ? "· Approved" : r.endedAt ? "· Awaiting approval" : ""}</p>
          {r.reason && <p>{r.reason}</p>}
        </article>)}
        {!preview.activeClose && (pending ? pending.endedAt ? owner : owner || pending.cashierId===actor.id : operatingDate===getNepalOperatingDateKey() || (owner && operatingDate<getNepalOperatingDateKey())) &&
          <form action={shiftAction} className="form-grid">
            <input type="hidden" name="id" value={pending?.id ?? randomUUID()}/>
            <input type="hidden" name="day" value={operatingDate}/>
            {!pending ? <label>Opening float (Rs)<input name="opening" type="number" min="0" step="0.01" required defaultValue={last?.counted?.toFixed(2)}/></label> :
              !pending.endedAt && <>
                {units.map(unit=><label key={unit}>Rs {unit} × pieces
                  <input name={"pieces_"+unit} type="number" min="0" max="999999" defaultValue="0" required/>
                </label>)}
                <label>Explain variance or supervisor count<input name="reason" maxLength={500}/></label>
              </>}
            <button className="primary-button" name="action" value={!pending?"start":pending.endedAt?"approve":"count"}>
              {!pending?"Start shift":pending.endedAt?"Approve handover":"Submit count"}
            </button>
          </form>}
      </section>

      {preview.activeClose ? (
        <p className="info-message">
          This day is already CLOSED.{" "}
          <Link
            className="text-link"
            href={`/daily-close/${preview.activeClose.id}`}
          >
            Open the persisted close
          </Link>
          .
        </p>
      ) : null}

      <section className="panel close-ledger">
        <div className="panel-heading close-ledger-heading">
          <div>
            <p className="eyebrow">Drawer reconciliation</p>
            <h3>Expected cash</h3>
            <p className="muted">
              The system builds the drawer total from recorded cash activity.
            </p>
          </div>
          <strong className="close-expected">Rs {s.expectedCash.toFixed(2)}</strong>
        </div>

        <div className="close-ledger-grid">
          <div className="close-ledger-rows" role="list" aria-label="Expected cash calculation">
            <div className="close-ledger-row" role="listitem">
              <span>Opening cash</span>
              <strong>Rs {s.openingCash.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row" role="listitem">
              <span>Cash POS sales</span>
              <strong>+ Rs {s.cashPosSales.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row" role="listitem">
              <span>COD collected</span>
              <strong>+ Rs {s.codCashCollected.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row" role="listitem">
              <span>Cash added</span>
              <strong>+ Rs {s.cashAdded.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row close-ledger-out" role="listitem">
              <span>Cash refunds</span>
              <strong>− Rs {s.cashRefunds.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row close-ledger-out" role="listitem">
              <span>Expenses / payouts</span>
              <strong>− Rs {s.cashExpenses.toFixed(2)}</strong>
            </div>
            <div className="close-ledger-row close-ledger-total" role="listitem">
              <span>Expected physical cash</span>
              <strong>Rs {s.expectedCash.toFixed(2)}</strong>
            </div>
          </div>

          <aside className="close-side-facts" aria-label="Non-cash context">
            <div>
              <span>Card sales</span><strong>Rs {s.cardSales.toFixed(2)}</strong>
              <span>QR sales</span>
              <strong>Rs {s.qrNonCashSales.toFixed(2)}</strong>
              <small>Not included in drawer cash.</small>
            </div>
            <div>
              <span>Pending COD</span>
              <strong>Rs {s.pendingCodAmount.toFixed(2)}</strong>
              <small>Outstanding orders, not cash collected.</small>
            </div>
          </aside>
        </div>
      </section>

      {!preview.activeClose ? (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Physical count</p>
              <h3>Close {operatingDate}</h3>
            </div>
          </div>

          <form action={closeOperatingDayAction} className="form-grid">
            <input type="hidden" name="operatingDate" value={operatingDate} />
            <input
              type="hidden"
              name="idempotencyKey"
              value={randomUUID()}
            />
            {retired.length>0 && <p role="alert">Owner review required for retired terminals {retired.map(t=>t.id).join(", ")}.
              Match the independent receipt log to cash and stock. Record the evidence in the close note.</p>}
            <CashCount />
            {terminals.length > 0 && <fieldset className="span-2">
              <legend>Check each offline terminal before closing</legend>
              <p>Confirm zero pending receipts on the device. If a terminal is missing, contact the owner.</p>
              {terminals.map(t=><label key={t.id}>
                <input required type="checkbox" name="checkedTerminal" value={t.id}/>
                {t.cashier.name} · {t.id} · synced
              </label>)}
            </fieldset>}
            <label className="span-2">
              Variance note
              <textarea
                name="notes"
                maxLength={1000}
                placeholder="Required if actual cash differs from expected cash."
              />
            </label>
            <div className="form-actions span-2">
              <button className="primary-button" type="submit">
                Close operating day
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">History</p>
            <h3>Daily close records</h3>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Status</th>
                <th>Expected</th>
                <th>Actual</th>
                <th>Variance</th>
                <th>Closed by</th>
              </tr>
            </thead>
            <tbody>
              {history.closes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-cell">
                    No daily closes yet.
                  </td>
                </tr>
              ) : (
                history.closes.map((close) => (
                  <tr key={close.id}>
                    <td>
                      <Link
                        className="text-link"
                        href={`/daily-close/${close.id}`}
                      >
                        {close.operatingDate.toISOString().slice(0, 10)}
                      </Link>
                    </td>
                    <td>{close.status}</td>
                    <td>Rs {close.expectedCash.toFixed(2)}</td>
                    <td>Rs {close.actualCash.toFixed(2)}</td>
                    <td>Rs {close.variance.toFixed(2)}</td>
                    <td>{close.closedBy.name}</td>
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
