import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCreatorCommissionSummary } from "@/modules/creator-commission/commission.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const token = process.env.LITE_CREATOR_DASHBOARD_TOKEN;
  if (!token || token.length < 32) return NextResponse.json({ error: "Creator dashboard feed is not configured" }, { status: 503 });
  const supplied = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const expected = Buffer.from(token);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const code = request.nextUrl.searchParams.get("code")?.trim().toUpperCase() ?? "";
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return NextResponse.json({ error: "Invalid creator code" }, { status: 400 });
  const creator = await prisma.creator.findUnique({ where: { code }, select: { id: true } });
  if (!creator) return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  const summary = await getCreatorCommissionSummary(creator.id);
  if (!summary) return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  return NextResponse.json({
    code,
    balance_npr: summary.total.toFixed(2),
    pending_npr: summary.pending.toFixed(2),
    available_npr: summary.available.toFixed(2),
    recent: summary.entries.slice(0, 25).map((entry) => ({
      event_type: entry.eventType,
      source_type: entry.sourceType,
      eligible_spend_npr: entry.eligibleSpend.toFixed(2),
      amount_npr: entry.amount.toFixed(2),
      created_at: entry.createdAt.toISOString(),
      available_at: entry.availableAt.toISOString(),
    })),
  }, { headers: { "cache-control": "private, no-store" } });
}
