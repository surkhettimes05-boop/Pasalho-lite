import { getCurrentUser } from "@/lib/auth/current-user";
import { finance } from "@/modules/reports/books";
function cell(value: unknown) {
  let text = String(value ?? "");
  if (/^\s*[=+@-]/.test(text) && !/^-[0-9]+(\.\d+)?$/.test(text))
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (user?.role !== "OWNER_ADMIN") return new Response(null, { status: 403 });
  const { from, to, tab } = Object.fromEntries(
    new URL(request.url).searchParams,
  );
  const result = await finance(user.role, from, to, tab, 1, true);
  if (result.more)
    return new Response("Over 20,000 rows. Narrow the date range.", {
      status: 413,
    });
  const lines: unknown[][] = [
    ["PASALHO review only", from, to, "NPR", tab],
    ["Checks through end date"],
    ...Object.entries(result.checks),
    ["Operating activity"],
    ...Object.entries(result.activity),
    ["Posted ledger only"],
    ...Object.entries(result.statements),
    [
      "Account",
      "Type",
      "Period debit",
      "Period credit",
      "Closing debit less credit",
    ],
    ...result.trial.map((a) => [
      a.code,
      a.kind,
      a.debits,
      a.credits,
      a.closing,
    ]),
    [tab],
    Object.keys(result.rows[0] ?? {}),
    ...result.rows.map((r) => Object.values(r)),
  ];
  return new Response(
    "\uFEFF" + lines.map((row) => row.map(cell).join(",")).join("\r\n"),
    {
      headers: {
        "Content-Type": "text/csv;charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Disposition":
          'attachment; filename="PASALHO-' +
          result.section +
          "-" +
          from +
          "-" +
          to +
          '.csv"',
      },
    },
  );
}
