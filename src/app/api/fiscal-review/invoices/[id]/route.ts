import { Role } from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getReviewDocument } from "@/modules/fiscal/fiscal-document";
import { renderReviewInvoice, type ReviewTemplate } from "@/modules/fiscal/fiscal-review-template";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return new Response("Unauthorized", { status: 401 });
  if (actor.role !== Role.OWNER_ADMIN && actor.role !== Role.CASHIER_STORE) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "a4";
  if (!["58mm", "80mm", "a4", "json"].includes(format)) return new Response("Invalid format", { status: 400 });
  try {
    const { document, hash } = await getReviewDocument(actor, id);
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Fiscal-Review-SHA256": hash };
    if (format === "json") return new Response(JSON.stringify(document), {
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="pasalho-review-${id}.json"` },
    });
    const html = renderReviewInvoice(document, format as ReviewTemplate);
    const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
    return new Response(html, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      "Content-Disposition": `${disposition}; filename="pasalho-review-${id}-${format}.html"` } });
  } catch {
    return new Response("Review document unavailable or failed integrity verification", { status: 404 });
  }
}
