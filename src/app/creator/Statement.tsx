"use client";
import { useState, type ReactNode } from "react";
import css from "./statement.module.css";
type Channel = {
  purchases: number;
  earned: string;
  sales: string;
  paid: string;
  pending: string;
  due: string;
  months: { month: string; earned: string }[];
  recent: { at: string; sales: string; earned: string; label: string }[];
  transfers: { at: string; amount: string }[];
};
export type Report = {
  web: Channel & { visits: number; founders: number; legacy: number };
  store: (Channel & { linked: number }) | null;
};
const cash = (n: string | number) =>
  "Rs " +
  Number(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const day = (v: string) =>
  new Date(/Z$|[+-]\d\d:\d\d$/.test(v) ? v : v + "Z").toLocaleDateString(
    "en-GB",
    {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Kathmandu",
    },
  );
export default function Statement({
  report,
  link,
  qr,
}: {
  report: Report;
  link: string;
  qr: ReactNode;
}) {
  const { web, store } = report;
  const [message, set] = useState("");
  const [tab, choose] = useState<"store" | "web">(store ? "store" : "web");
  const data = tab === "store" && store ? store : web;
  const now = new Date(Date.now() + 345 * 60000);
  const months = Array.from({ length: 6 }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + i, 1))
      .toISOString()
      .slice(0, 7),
  );
  const bars = months.map((m) =>
    Number(data.months.find((row) => row.month === m)?.earned ?? 0),
  );
  const peak = Math.max(1, ...bars.map(Math.abs));
  return (
    <div className={css.root}>
      <section className={css.hero}>
        <div>
          <small>FOUNDING 1,000</small>
          <h2>Your signup link</h2>
          <a href={link} target="_blank" rel="noreferrer">
            {link}
          </a>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                set("Copied");
              } catch {
                set("Press and hold the link to copy.");
              }
            }}
          >
            Copy link
          </button>{" "}
          <span role="status">{message}</span>
        </div>
        {qr}
      </section>
      <section className={css.stats}>
        {[
          ["Referral visits", web.visits],
          ["Founding members", web.founders],
          [
            "Visit conversion",
            web.visits
              ? ((web.founders * 100) / web.visits).toFixed(1) + "%"
              : "—",
          ],
        ].map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </section>
      <p>
        Earn 1% on eligible sales for 12 months from each member’s signup.
        Returns reduce commission.
      </p>
      {!store && (
        <p role="status">
          Store data is unavailable. Refresh to retry. Website figures exclude
          new Lite sales.
        </p>
      )}
      {web.legacy > 0 && (
        <p>
          Website earnings include historical POS entries. Check with PASALHO
          before adding balances.
        </p>
      )}
      <div className={css.tabs}>
        {store && (
          <button
            aria-pressed={tab === "store"}
            onClick={() => choose("store")}
          >
            Store &amp; COD
          </button>
        )}
        <button aria-pressed={data === web} onClick={() => choose("web")}>
          Website
        </button>
      </div>
      <section className={css.totals}>
        {[
          ["Purchases", data.purchases],
          ["Eligible sales", cash(data.sales)],
          ["Net commission", cash(data.earned)],
          ["Pending", cash(data.pending)],
          ["Due after credits", cash(data.due)],
          ["Paid", cash(data.paid)],
        ].map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </section>
      <section className={css.box}>
        <h2>Monthly commission</h2>
        {months.map((m, i) => (
          <div className={css.line} key={m}>
            <span>{m}</span>
            <div>
              <div
                style={{
                  height: 11,
                  borderRadius: 6,
                  background: bars[i] < 0 ? "#a04037" : "#008467",
                  width: (Math.abs(bars[i]) * 100) / peak + "%",
                }}
              />
            </div>
            <b>{cash(bars[i])}</b>
          </div>
        ))}
        <small>Nepal time · Returns appear in the month recorded.</small>
      </section>
      <section className={css.box}>
        <h2>Recent purchases and returns</h2>
        {!data.recent.length && <p>No purchases yet.</p>}
        {data.recent.map((e, i) => (
          <div key={i} className={css.line}>
            <span>
              {day(e.at)}
              <small>{e.label}</small>
            </span>
            <span>{cash(e.sales)}</span>
            <b>
              {cash(e.earned)}
              <small>Commission</small>
            </b>
          </div>
        ))}
      </section>
      <section className={css.box}>
        <h2>Payments recorded</h2>
        {!data.transfers.length && <p>No transfers yet.</p>}
        {data.transfers.map((e, i) => (
          <div className={css.line} key={i}>
            <span>{day(e.at)}</span>
            <span />
            <b>{cash(e.amount)}</b>
          </div>
        ))}
      </section>
    </div>
  );
}
