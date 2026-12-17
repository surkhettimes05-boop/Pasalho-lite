import { Role } from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth/current-user";
import { BusinessError } from "@/lib/business-error";
import { createFiscalReviewExport, reviewExportKinds, type ReviewExportKind } from "@/modules/reports/fiscal-review-export";
import type { ReviewPeriodInput } from "@/modules/reports/fiscal-review-report.service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const actor = await getCurrentUser();
  if (!actor) return new Response("Unauthorized", { status: 401 });
  if (actor.role !== Role.OWNER_ADMIN) return new Response("Forbidden", { status: 403 });
  const origin = request.headers.get("origin");
  let originUrl: URL | null = null;
  try { if (origin) originUrl = new URL(origin); } catch { /* malformed origin */ }
  // Next may expose an internal request URL behind a proxy. Browser Origin
  // must still match the Host received for this request.
  if (!originUrl || !["http:", "https:"].includes(originUrl.protocol) ||
      originUrl.host !== request.headers.get("host")) {
    return new Response("Invalid origin", { status: 403 });
  }
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    return new Response("Invalid form", { status: 415 });
  }
  const body = await request.text();
  if (body.length > 2000) return new Response("Form too large", { status: 413 });
  const form = new URLSearchParams(body);
  const kind = form.get("kind");
  const format = form.get("format");
  const periodKind = form.get("periodKind");
  if (!kind || !reviewExportKinds.includes(kind as ReviewExportKind) ||
      (format !== "csv" && format !== "excel") ||
      (periodKind !== "DAY" && periodKind !== "MONTH_AD" && periodKind !== "EXPLICIT_FISCAL_YEAR")) {
    return new Response("Invalid report request", { status: 400 });
  }
  const input: ReviewPeriodInput = {
    kind: periodKind, startDateKey: form.get("startDateKey") ?? "",
    endDateKey: form.get("endDateKey") ?? "", label: form.get("label") ?? "",
  };
  try {
    const output = await createFiscalReviewExport(actor, input, kind as ReviewExportKind, format);
    const filename = `pasalho-review-${kind}-${input.startDateKey}-${input.endDateKey}.csv`;
    return new Response(output.csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "X-Review-SHA256": output.sha256, "X-Review-Row-Count": String(output.rowCount),
    } });
  } catch (error) {
    if (error instanceof BusinessError || error instanceof Error && error.message === "Invalid operating date.") {
      return new Response("Invalid review period or export range", { status: 400 });
    }
    return new Response("Review export unavailable", { status: 500 });
  }
}
