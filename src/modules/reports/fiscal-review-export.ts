import { createHash, randomUUID } from "node:crypto";
import { Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { getFiscalReviewReport, resolveReviewPeriod, type ReviewPeriodInput } from "./fiscal-review-report.service";

export const reviewExportKinds = [
  "sales", "purchases", "vat-sales", "unclassified-products", "returns", "notes", "sequence", "cash", "audit", "summary", "discrepancies",
] as const;
export type ReviewExportKind = typeof reviewExportKinds[number];

// Excel may evaluate a CSV field as a formula even when it was quoted.
export function safeCsvCell(value: unknown) {
  const text = value == null ? "" : Array.isArray(value) ? value.join("|") : String(value);
  const safe = /^[\s\u0000-\u001f]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)
    ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function reviewCsv(rows: Record<string, unknown>[], columns: readonly string[], excelCompatible: boolean) {
  const lines = [
    [safeCsvCell("REVIEW ONLY — NOT FOR OFFICIAL FILING")],
    columns.map(safeCsvCell),
    ...rows.map((row) => columns.map((column) => safeCsvCell(row[column]))),
  ];
  const csv = lines.map((line) => line.join(",")).join("\r\n") + "\r\n";
  return excelCompatible ? `\uFEFF${csv}` : csv;
}

export async function createFiscalReviewExport(actor: SessionUser, input: ReviewPeriodInput,
  kind: ReviewExportKind, format: "csv" | "excel") {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  if (!reviewExportKinds.includes(kind)) throw new BusinessError("REVIEW_EXPORT_KIND", "Unknown review register.");
  const period = resolveReviewPeriod(input);
  let rows: Record<string, unknown>[];
  let columns: string[];
  if (kind === "audit") {
    const evidence = await prisma.auditLog.findMany({ where: { createdAt: { gte: period.start, lt: period.end } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 20_001,
      select: { id: true, actorUserId: true, action: true, entityType: true, entityId: true,
        createdAt: true, reviewSignalCode: true, beforeData: true, afterData: true } });
    if (evidence.length > 20_000) throw new BusinessError("REVIEW_EXPORT_TOO_LARGE", "Split the audit period into smaller ranges.");
    const financialFields = new Set(["amount", "total", "taxBase", "taxAmount", "ratePercent", "role", "active",
      "expectedCash", "actualCash", "variance", "internalNumber", "seriesId", "refundAmount", "grossAmount"]);
    const financialView = (value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return "";
      return JSON.stringify(Object.fromEntries(Object.entries(value)
        .filter(([key, item]) => financialFields.has(key) && ["string", "number", "boolean"].includes(typeof item))));
    };
    rows = evidence.map((entry) => ({
      auditId: entry.id, timestamp: entry.createdAt.toISOString(), actorUserId: entry.actorUserId,
      action: entry.action, entityType: entry.entityType, entityId: entry.entityId,
      reviewSignalCode: entry.reviewSignalCode, financialBefore: financialView(entry.beforeData),
      financialAfter: financialView(entry.afterData),
    }));
    columns = ["auditId", "timestamp", "actorUserId", "action", "entityType", "entityId",
      "reviewSignalCode", "financialBefore", "financialAfter"];
  } else {
    const report = await getFiscalReviewReport(actor, input);
    const registers = {
      sales: report.salesRegister, purchases: report.purchaseRegister,
      "vat-sales": report.vatSalesRegister, returns: report.returnRegister,
      "unclassified-products": report.unclassifiedProductRegister,
      notes: report.noteRegister, sequence: report.sequenceRegister,
      cash: report.cashRegister, discrepancies: report.discrepancies,
      summary: [report.summary],
    };
    rows = registers[kind] as unknown as Record<string, unknown>[];
    if (rows.length > 20_000) throw new BusinessError("REVIEW_EXPORT_TOO_LARGE", "Split the review period into smaller ranges.");
    columns = kind === "summary" ? Object.keys(report.summary) :
      kind === "discrepancies" ? ["code", "reference", "detail"] :
      kind === "sales" ? ["saleId", "receiptNumber", "nepalDate", "finalizedAt", "subtotal", "discount", "total",
        "paymentMethod", "paymentAmount", "reviewSeries", "reviewNumber", "classification"] :
      kind === "purchases" ? ["receiptId", "receiptNumber", "nepalDate", "currentStatus", "supplierId", "supplierInvoiceNumber",
        "supplierInvoiceDate", "supplierRegistration", "productId", "gross", "eligibility", "inputVatAmount", "legallyClaimableVat"] :
      kind === "vat-sales" ? ["invoiceId", "series", "reviewNumber", "nepalDate", "saleId", "sku",
        "description", "classification", "ratePercent", "gross", "discount", "taxBase", "outputVat"] :
      kind === "unclassified-products" ? ["productId", "sku", "name", "active", "basis"] :
      kind === "returns" ? ["returnId", "returnNumber", "nepalDate", "sourceType", "sourceId", "refundMethod",
        "refund", "reviewAdjustmentGross", "reviewVatAdjustment", "reason"] :
      kind === "notes" ? ["noteId", "invoiceId", "series", "reviewNumber", "nepalDate", "kind",
        "returnId", "gross", "taxBase", "vat", "reason"] :
      kind === "sequence" ? ["series", "lastNumber", "invoiceCount", "missingCount", "firstMissingNumbers", "duplicateCount", "outsideCounterCount"] :
      ["nepalDate", "opening", "cashSales", "cod", "electronic", "cashAdded", "cashRefund",
        "cashExpense", "expectedCash", "actualCash", "variance", "closeStatus"];
  }
  const csv = reviewCsv(rows, columns, format === "excel");
  const sha256 = createHash("sha256").update(csv).digest("hex");
  await prisma.auditLog.create({ data: {
    actorUserId: actor.id, action: "REGULATORY_REVIEW_EXPORT", entityType: "ReviewExport", entityId: randomUUID(),
    afterData: { kind, format, periodKind: period.kind, startDateKey: period.startDateKey,
      endDateKey: period.endDateKey, label: period.label, rowCount: rows.length, sha256 },
  } });
  return { csv, sha256, rowCount: rows.length };
}
