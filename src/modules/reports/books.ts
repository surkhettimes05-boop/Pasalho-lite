import "server-only";
import { requiresInvoiceLinks, sameInvoiceLink } from "./invoice-policy";
import { z } from "zod";
import { Prisma, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import {
  getNepalOperatingDateKey,
  parseOperatingDate,
  nepalOperatingDayBounds,
} from "@/lib/time";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
const ref = z.string().trim().min(3).max(160);
const money = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/)
  .refine((s) => Number(s) > 0);
const note = z.string().trim().min(5).max(240);
const command = z.discriminatedUnion("op", [
  z.object({ op: z.literal("post") }),
  z.object({ op: z.literal("close"), confirm: z.literal("yes") }),
  z.object({
    op: z.literal("journal"),
    id: z.string().uuid(),
    debit: ref,
    credit: ref,
    amount: money,
    memo: note,
  }),
  z.object({ op: z.literal("reverse"), key: ref, memo: note }),
  z.object({
    op: z.literal("match"),
    key: ref,
    reference: ref,
    amount: money,
    side: z.enum(["IN", "OUT"]),
  }),
  z.object({
    op: z.literal("invoice"),
    key: ref,
    reference: ref,
    amount: money,
  }),
  z.object({
    op: z.literal("payout"),
    creator: z.string().uuid(),
    reference: ref,
    amount: money,
  }),
  z.object({ op: z.literal("resolve"), key: ref, amount: money, memo: note }),
]);
function fail(message: string): never {
  throw new BusinessError("BOOK", message);
}
export function period(from: string, to: string) {
  const first = parseOperatingDate(from),
    last = parseOperatingDate(to);
  if (
    first > last ||
    to > getNepalOperatingDateKey() ||
    +last - +first > 365 * 86400000
  )
    fail("Choose up to 366 days ending today or earlier.");
  return {
    first,
    last,
    start: nepalOperatingDayBounds(from).start,
    end: nepalOperatingDayBounds(to).end,
  };
}
type Event = {
  key: string;
  day: Date;
  debit: string;
  credit: string;
  amount: Prisma.Decimal | null;
  memo: string;
};
const openEvents = Prisma.sql`FROM finance_events e LEFT JOIN "BookEntry" b ON b.key=e.key WHERE b.key IS NULL`;
async function checks(tx: Tx, last: Date, end: Date) {
  const [counts] = await tx.$queryRaw<
    { open: number; missing: number; unmatched: number; changed: number; unlinked: number }[]
  >`
 SELECT count(*)::int AS open,count(*) FILTER(WHERE e.amount IS NULL)::int AS missing,
 (SELECT count(*)::int FROM finance_documents d
  LEFT JOIN "InvoiceLink" l ON l.source=d.source
  WHERE d.occurred<${end} AND (l.source IS NULL OR trim(l.external)='')) unlinked,
 (SELECT count(*)::int FROM "BookEntry" x LEFT JOIN "BankMatch" m ON x.key=m.entry
  WHERE x.day<=${last} AND 'Bank' IN (x.debit,x.credit) AND m.entry IS NULL) unmatched,
 (SELECT count(*)::int FROM "BookEntry" x LEFT JOIN finance_events f ON f.key=x.key
 WHERE x.day<=${last} AND x.key NOT LIKE 'manual/%' AND x.key NOT LIKE 'payout/%' AND x.key NOT LIKE 'reverse/%'
 AND (f.key IS NULL OR (f.amount IS NOT NULL AND f.amount<>x.amount) OR f.debit<>x.debit OR f.credit<>x.credit)) changed
 ${openEvents} AND e.day<=${last}`;
  return counts;
}
export async function book(
  actor: SessionUser,
  from: string,
  to: string,
  input: unknown,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const c = command.parse(input);
  const { first, last, end } = period(from, to);
  return prisma.$transaction(
    async (tx) => {
      // Serialize ledger writers. Read committed gives waiters a fresh snapshot after taking the lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(731094)`;
      const locked = (
        await tx.bookClose.findFirst({ orderBy: { until: "desc" } })
      )?.until;
      const entry = { actor: actor.id, day: last };
      let source = to;
      if (c.op === "match") {
        const b = await tx.bookEntry.findUniqueOrThrow({
          where: { key: c.key },
        });
        if (
          (c.side === "IN" ? b.debit : b.credit) !== "Bank" ||
          !b.amount.eq(c.amount)
        )
          fail("Check the bank amount and direction.");
        await tx.bankMatch.create({
          data: {
            actor: actor.id,
            entry: b.key,
            reference: c.reference.toUpperCase(),
          },
        });
        source = b.key;
      } else if (c.op === "invoice") {
        const [row] = await tx.$queryRaw<
          { amount: Prisma.Decimal }[]
        >`SELECT amount FROM finance_documents WHERE source=${c.key}`;
        if (!row?.amount.eq(c.amount))
          fail("Check the invoice ID and gross amount.");
        const external = c.reference.toUpperCase();
        const prior = await tx.invoiceLink.findFirst({
          where: { OR: [{ source: c.key }, { external }] },
        });
        if (prior) {
          if (sameInvoiceLink(prior, c.key, external)) return c.key;
          fail("That document or external reference is already linked. Review Invoices.");
        }
        await tx.invoiceLink.create({
          data: {
            actor: actor.id,
            source: c.key,
            external,
          },
        });
        source = c.key;
      } else {
        if (locked && last <= locked)
          fail("Books already locked through this date.");
        switch (c.op) {
          case "post": {
            const count =
              await tx.$executeRaw`INSERT INTO "BookEntry"(key,day,debit,credit,amount,memo,actor)
 SELECT key,day,debit,credit,amount,memo,${actor.id} FROM finance_events
 WHERE day BETWEEN ${first} AND ${last} AND day>coalesce((SELECT max(until) FROM "BookClose"),'-infinity'::date) AND amount>0
 ON CONFLICT(key) DO NOTHING`;
            source = from + " to " + to + " · " + count + " rows";
            break;
          }
          case "close": {
            if (to >= getNepalOperatingDateKey())
              fail("Only past dates can be locked.");
            const check = await checks(tx, last, end);
            const { unlinked, ...ledger } = check;
            if (requiresInvoiceLinks(process.env.REQUIRE_INVOICE_LINKS) && unlinked)
              fail(`Link ${unlinked} outstanding invoices or credit notes through ${to} before closing.`);
            if (Object.values(ledger).some(Boolean))
              fail(
                "Resolve open events, changed sources and unmatched bank entries first.",
              );
            await tx.bookClose.create({
              data: { until: last, actor: actor.id },
            });
            break;
          }
          case "resolve": {
            const [e] = await tx.$queryRaw<
              Event[]
            >`SELECT e.* ${openEvents} AND e.key=${c.key}`;
            if (
              !e ||
              e.day > last ||
              (e.amount &&
                (!locked || e.day > locked || !e.amount.eq(c.amount)))
            )
              fail(
                "Only missing costs or late locked events can be resolved. Preserve the recorded amount.",
              );
            source = e.key;
            await tx.bookEntry.create({
              data: {
                ...entry,
                key: e.key,
                amount: c.amount,
                debit: e.debit,
                credit: e.credit,
                memo:
                  "Evidence for " +
                  e.day.toISOString().slice(0, 10) +
                  " " +
                  c.memo,
              },
            });
            break;
          }
          case "journal": {
            if (
              c.debit === c.credit ||
              [c.debit, c.credit].includes("CommissionDue")
            )
              fail(
                "Use different accounts. Record creator payments separately.",
              );
            source = "manual/" + c.id;
            await tx.bookEntry.create({
              data: {
                ...entry,
                key: source,
                debit: c.debit,
                credit: c.credit,
                amount: c.amount,
                memo: c.memo,
              },
            });
            break;
          }
          case "reverse": {
            const b = await tx.bookEntry.findUniqueOrThrow({
              where: { key: c.key },
            });
            if (b.origin || b.day > last)
              fail(
                "Choose an original entry dated on or before this reversal.",
              );
            source = "reverse/" + b.key;
            await tx.bookEntry.create({
              data: {
                ...entry,
                key: source,
                origin: b.key,
                creator: b.creator,
                debit: b.credit,
                credit: b.debit,
                amount: b.amount,
                memo: c.memo,
              },
            });
            break;
          }
          case "payout": {
            if (to !== getNepalOperatingDateKey())
              fail("Record a verified transfer today.");
            const [balance] = await tx.$queryRaw<
              { due: Prisma.Decimal }[]
            >`SELECT matured-settled due FROM finance_creator WHERE id=${c.creator}`;
            if (!balance || balance.due.lt(c.amount))
              fail("Payment exceeds matured earnings.");
            source = "payout/" + c.reference.toUpperCase();
            await tx.bookEntry.create({
              data: {
                ...entry,
                key: source,
                creator: c.creator,
                debit: "CommissionDue",
                credit: "Bank",
                amount: c.amount,
                memo: c.reference,
              },
            });
            break;
          }
        }
      }
      await tx.auditLog.create({
        data: {
          action: "BOOK_" + c.op.toUpperCase(),
          actorUserId: actor.id,
          entityType: "Book",
          entityId: source,
          metadata: { from, to },
        },
      });
      return source;
    },
    { timeout: 30000, isolationLevel: "ReadCommitted" },
  );
}

export const sections = [
  "Journal",
  "Unposted",
  "Invoices",
  "Bank",
  "Sales",
  "Payables",
  "SKU",
  "Brand",
  "Category",
  "Stock",
  "Creators",
  "Sources",
] as const;
type Section = (typeof sections)[number];
type Row = Record<string, string | null>;
type Trial = {
  code: string;
  kind: string;
  debits: Prisma.Decimal;
  credits: Prisma.Decimal;
  closing: Prisma.Decimal;
};
export async function finance(
  role: Role,
  from: string,
  to: string,
  tab: string,
  page = 1,
  download = false,
) {
  assertRole(role, [Role.OWNER_ADMIN]);
  const { first, last, start, end } = period(from, to);
  const section: Section = z.enum(sections).parse(tab);
  const size = download ? 20000 : 50;
  if (!Number.isInteger(page) || page < 1 || page > 100000)
    fail("Invalid page.");
  return prisma.$transaction(
    async (tx) => {
      const trial = await tx.$queryRaw<Trial[]>`
 WITH legs AS (SELECT day,debit code,amount dr,0 cr FROM "BookEntry" WHERE day<=${last}
 UNION ALL SELECT day,credit,0,amount FROM "BookEntry" WHERE day<=${last})
 SELECT a.code,a.kind,coalesce(sum(dr) FILTER(WHERE day>=${first}),0)::numeric debits,
 coalesce(sum(cr) FILTER(WHERE day>=${first}),0)::numeric credits,coalesce(sum(dr-cr),0)::numeric closing
 FROM "BookAccount" a LEFT JOIN legs USING(code) GROUP BY a.code ORDER BY a.kind,a.code`;
      const total = (f: (r: Trial) => Prisma.Decimal | number) =>
        trial.reduce((n, r) => n.add(f(r)), new D(0));
      const group = (kind: string) =>
        total((r) => (r.kind === kind ? r.closing : 0));
      const flow = (...codes: string[]) =>
        total((r) => (codes.includes(r.code) ? r.debits.sub(r.credits) : 0));
      const pnl = total((r) =>
        ["Income", "Expense"].includes(r.kind) ? r.credits.sub(r.debits) : 0,
      );
      const statements = {
        "Trial debits": total((r) => r.debits),
        "Trial credits": total((r) => r.credits),
        "Net sales": flow("Sales", "Refunds").negated(),
        "Gross profit": flow("Sales", "Refunds", "CostOfSales").negated(),
        "Period result before tax": pnl,
        "Cash change": flow("Cash"),
        "Bank change": flow("Bank"),
        "Combined cash flow": flow("Cash", "Bank"),
        "Closing assets": group("Asset"),
        "Closing liabilities": group("Liability").negated(),
        "Equity incl. cumulative result": group("Equity")
          .add(group("Income"))
          .add(group("Expense"))
          .negated(),
        "Balance difference": total((r) => r.closing),
      };
      const [activity] = await tx.$queryRaw<Row[]>`
 WITH purchases AS (SELECT "customerId" customer,"finalizedAt" dt,total FROM "Sale" UNION ALL SELECT "customerId","deliveredAt",total FROM "CustomerOrder" WHERE "deliveredAt" IS NOT NULL),
 baskets AS (SELECT * FROM purchases WHERE dt>=${start} AND dt<${end}),
 sales AS (SELECT * FROM finance_lines WHERE occurred>=${start} AND occurred<${end}),
 stock AS (SELECT b.* FROM "StockBalance" b JOIN "Location" l ON l.id=b."locationId" WHERE l.code='STORE_MAIN')
 SELECT
 (SELECT coalesce(sum(total),0)::text FROM "Sale" WHERE "finalizedAt">=${start} AND "finalizedAt"<${end}) "POS",
 (SELECT coalesce(sum(total),0)::text FROM "CustomerOrder" WHERE "createdAt">=${start} AND "createdAt"<${end}) "COD ordered",
 (SELECT coalesce(sum(total),0)::text FROM "CustomerOrder" WHERE "dispatchedAt">=${start} AND "dispatchedAt"<${end}) "COD dispatched",
 (SELECT coalesce(sum(total),0)::text FROM "CustomerOrder" WHERE "deliveredAt">=${start} AND "deliveredAt"<${end}) "COD delivered",
 (SELECT coalesce(sum(amount),0)::text FROM "Payment" WHERE "collectedAt">=${start} AND "collectedAt"<${end}) "Recorded collections",
 (SELECT coalesce(sum("refundAmount"),0)::text FROM "Return" WHERE "completedAt">=${start} AND "completedAt"<${end}) "Refunds",
 (SELECT coalesce(sum(amount),0)::text FROM finance_events WHERE key LIKE 'buy/%' AND day BETWEEN ${first} AND ${last}) "Purchases",
 (SELECT coalesce(sum(amount),0)::text FROM "CashMovement" WHERE type='EXPENSE' AND "operatingDate" BETWEEN ${first} AND ${last}) "Cash expenses",
 (SELECT round(avg(total),2)::text FROM baskets) "Average basket",
 (SELECT count(*)::text FROM (SELECT customer FROM baskets WHERE customer IS NOT NULL GROUP BY customer HAVING count(*)>1) x) "Repeat customers",
 (SELECT count(*)::text FROM sales WHERE cost IS NULL) "Missing cost lines",
 (SELECT count(*)::text FROM sales WHERE provisional) "Provisional lines",
 (SELECT round(sum(net-cost) FILTER(WHERE cost IS NOT NULL AND NOT provisional),2)::text FROM sales) "Verified line contribution",
 (SELECT round(sum("onHand"*"averageUnitCost"),2)::text FROM stock) "Known stock value now",
 (SELECT count(*)::text FROM stock WHERE "onHand">0 AND "averageUnitCost" IS NULL) "Unvalued balances now",
 (SELECT count(*)::text FROM "Product" p LEFT JOIN stock b ON p.id=b."productId" WHERE p.active AND coalesce(b."onHand"-b.reserved,0)<=0) "Stockouts now"`;
      const dim =
        section === "Brand"
          ? Prisma.sql`coalesce(p.brand,'Unassigned')`
          : section === "Category"
            ? Prisma.sql`p.category`
            : Prisma.sql`p.sku`;
      const reports: Record<Section, Prisma.Sql> = {
        Journal: Prisma.sql`SELECT b.day::text,b.key,b.debit,b.credit,b.amount::text,b.memo,b.origin,b.actor FROM "BookEntry" b WHERE day BETWEEN ${first} AND ${last} ORDER BY day DESC,key`,
        Unposted: Prisma.sql`SELECT e.day::text,e.key,e.debit,e.credit,e.amount::text,e.memo ${openEvents} AND e.day<=${last} ORDER BY e.day,e.key`,
        Invoices: Prisma.sql`SELECT d.source,d.document,d.amount::text,l.external FROM finance_documents d LEFT JOIN "InvoiceLink" l USING(source) WHERE occurred>=${start} AND occurred<${end} ORDER BY occurred,source`,
        Bank: Prisma.sql`SELECT b.day::text,b.key,CASE WHEN debit='Bank' THEN 'IN' ELSE 'OUT' END direction,b.amount::text,m.reference,b.memo FROM "BookEntry" b LEFT JOIN "BankMatch" m ON b.key=m.entry WHERE 'Bank' IN (debit,credit) AND b.day<=${last} ORDER BY m.reference IS NOT NULL,b.day,b.key`,
        Sales: Prisma.sql`SELECT d.document,d.amount::text,d.source,(d.occurred+interval '345 minutes')::date::text AS "day" FROM finance_documents d WHERE occurred>=${start} AND occurred<${end} ORDER BY occurred,source`,
        Payables: Prisma.sql`SELECT r."receiptNumber",s.name,r."dueOn"::text,(${last}::date-r."dueOn")::text "days past due",
 ((SELECT sum("lineTotal") FROM "PurchaseReceiptItem" WHERE "purchaseReceiptId"=r.id)
 -coalesce((SELECT sum(amount) FROM "SupplierCredit" WHERE "receiptId"=r.id AND "createdAt"<${end}),0)
 -coalesce((SELECT sum(amount) FROM "SupplierSettlement" WHERE "receiptId"=r.id AND "createdAt"<${end}),0))::text outstanding
 FROM "PurchaseReceipt" r JOIN "Supplier" s ON s.id=r."supplierId" WHERE r.status='POSTED' AND r."dueOn" IS NOT NULL AND r."postedAt"<${end} ORDER BY r."dueOn",r.id`,
        Stock: Prisma.sql`SELECT p.sku,p.name,coalesce(b."onHand",0)::text units,coalesce(b."onHand"-b.reserved,0)::text available,
 round(b."onHand"*b."averageUnitCost",2)::text valuation,
 ((now() AT TIME ZONE 'Asia/Kathmandu')::date-(max(m."createdAt") FILTER(WHERE m.type='PURCHASE_RECEIPT')+interval '345 minutes')::date)::text "days since receipt"
 FROM "Product" p JOIN "Location" l ON l.code='STORE_MAIN' LEFT JOIN "StockBalance" b ON b."locationId"=l.id AND b."productId"=p.id
 LEFT JOIN "InventoryMovement" m ON m."productId"=p.id AND m."locationId"=l.id WHERE p.active GROUP BY p.id,b.id ORDER BY p.sku`,
        Creators: Prisma.sql`SELECT code,name,id,pending::text,matured::text,reversed::text,settled::text,(matured-settled)::text outstanding FROM finance_creator ORDER BY code`,
        Sources: Prisma.sql`SELECT e.day::text,e.key,e.debit,e.credit,e.amount::text,b.amount::text posted,b.day::text "posting date",e.memo FROM finance_events e LEFT JOIN "BookEntry" b ON b.key=e.key WHERE e.day BETWEEN ${first} AND ${last} ORDER BY e.day,e.key`,
        ...(Object.fromEntries(
          ["SKU", "Brand", "Category"].map((k) => [
            k,
            Prisma.sql`
 WITH velocity AS (SELECT m."productId",sum(m."quantityDelta") FILTER(WHERE m."createdAt"<${start}) opening,sum(m."quantityDelta") closing
 FROM "InventoryMovement" m JOIN "Location" l ON l.id=m."locationId" WHERE l.code='STORE_MAIN' AND m."createdAt"<${end} GROUP BY m."productId"),
 lines AS (SELECT "productId",sum(units) units,sum(net) net,sum(net-cost) FILTER(WHERE NOT provisional) contribution,count(*) FILTER(WHERE provisional OR cost IS NULL) excluded
 FROM finance_lines WHERE occurred>=${start} AND occurred<${end} GROUP BY "productId")
 SELECT ${dim} label,sum(l.units)::text units,sum(l.net)::text net,round(sum(l.contribution),2)::text contribution,sum(l.excluded)::text excluded,
 CASE WHEN sum(coalesce(v.opening,0)+v.closing)>0 THEN round(2*sum(l.units)/sum(coalesce(v.opening,0)+v.closing),3)::text END "unit turnover"
 FROM "Product" p LEFT JOIN lines l ON l."productId"=p.id LEFT JOIN velocity v ON v."productId"=p.id
 GROUP BY 1 HAVING count(l.net)>0 ORDER BY 1`,
          ]),
        ) as Record<"SKU" | "Brand" | "Category", Prisma.Sql>),
      };
      const rows = await tx.$queryRaw<
        Row[]
      >`${reports[section]} LIMIT ${size + 1} OFFSET ${(page - 1) * size}`;
      return {
        trial,
        statements,
        activity,
        section,
        rows: rows.slice(0, size),
        more: rows.length > size,
        invoiceLinksRequired: requiresInvoiceLinks(process.env.REQUIRE_INVOICE_LINKS),
        checks: await checks(tx, last, end),
        locked: (
          await tx.bookClose.findFirst({ orderBy: { until: "desc" } })
        )?.until
          .toISOString()
          .slice(0, 10),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
}
