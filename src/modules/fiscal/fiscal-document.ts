import { createHash } from "node:crypto";
import { Prisma, Role, type TaxClassification } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";

export type ReviewDocument = {
  version: 1;
  marking: "NOT A TAX INVOICE";
  invoiceId: string; saleId: string; receiptNumber: string;
  seriesKey: string; internalNumber: string; issuedAt: string; offlineCapturedAt?: string; currency: string;
  seller: { name: string; pan: string | null; vat: string | null; branch: string | null; fiscalYear: string | null; address: string | null; phone: string | null };
  buyer: { name: string | null; phone: string | null; pan: string | null; vat: string | null };
  lines: { saleItemId: string; sku: string; description: string; quantity: string; unitPrice: string; grossBeforeDiscount: string; discount: string; total: string; classification: TaxClassification; ratePercent: string; taxBase: string; taxAmount: string }[];
  subtotal: string; discountTotal: string; total: string; taxableAmount: string; taxableBase: string;
  exemptAmount: string; zeroRatedAmount: string; taxBase: string; taxAmount: string;
  payments: { method: string; amount: string }[];
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function reviewHash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

const money = (value: Prisma.Decimal) => value.toFixed(2);
const offlineCaptured = (sale: { pricingQuoteSnapshot: Prisma.JsonValue; finalizedAt: Date }) => {
  const quote = sale.pricingQuoteSnapshot;
  return quote && typeof quote === "object" && !Array.isArray(quote) && typeof quote.offlineSnapshotId === "string"
    ? sale.finalizedAt.toISOString() : null;
};

export async function captureReviewDocument(tx: Prisma.TransactionClient, invoiceId: string) {
  const invoice = await tx.fiscalInvoice.findUniqueOrThrow({
    where: { id: invoiceId }, include: { items: { orderBy: { saleItemId: "asc" } }, series: true, sale: { include: { customer: true } } },
  });
  const payment = await tx.payment.findUniqueOrThrow({ where: { sourceType_sourceId: { sourceType: "SALE", sourceId: invoice.saleId } } });
  if (!invoice.taxBase || !invoice.taxAmount || invoice.items.some((line) => !line.taxClassification || !line.taxBase || !line.taxAmount || !line.taxRatePercent)) {
    throw new BusinessError("FISCAL_DOCUMENT_TAX_MISSING", "Review tax snapshot is incomplete.");
  }
  const profile = await tx.fiscalReviewProfile.findFirst({ where: { storeLocationId: invoice.sale.storeLocationId }, orderBy: { version: "desc" } });
  const store = await tx.location.findUniqueOrThrow({ where: { id: invoice.sale.storeLocationId } });
  const lines: ReviewDocument["lines"] = invoice.items.map((line) => ({
    saleItemId: line.saleItemId, sku: line.skuSnapshot, description: line.productNameSnapshot, quantity: line.quantity.toFixed(3),
    unitPrice: money(line.appliedUnitPrice), grossBeforeDiscount: money(line.lineTotal.add(line.discountAmount)),
    discount: money(line.discountAmount), total: money(line.lineTotal),
    classification: line.taxClassification!, ratePercent: line.taxRatePercent!.toFixed(4),
    taxBase: money(line.taxBase!), taxAmount: money(line.taxAmount!),
  }));
  const sumClass = (classification: TaxClassification) => money(invoice.items.filter((line) => line.taxClassification === classification)
    .reduce((sum, line) => sum.add(line.lineTotal), new Prisma.Decimal(0)));
  const document: ReviewDocument = {
    version: 1, marking: "NOT A TAX INVOICE", invoiceId: invoice.id, saleId: invoice.saleId,
    receiptNumber: invoice.sale.receiptNumber, seriesKey: invoice.series.seriesKey,
    internalNumber: String(invoice.internalNumber), issuedAt: offlineCaptured(invoice.sale) ? invoice.capturedAt.toISOString() : invoice.saleFinalizedAt.toISOString(),
    ...(offlineCaptured(invoice.sale) ? { offlineCapturedAt: invoice.saleFinalizedAt.toISOString() } : {}), currency: invoice.currency,
    seller: { name: profile?.sellerName ?? store.name, pan: profile?.sellerPan ?? null, vat: profile?.sellerVat ?? null,
      branch: profile?.branchLabel ?? null, fiscalYear: profile?.fiscalYearLabel ?? null,
      address: profile?.address ?? null, phone: profile?.phone ?? null },
    buyer: { name: invoice.sale.customer?.name ?? null, phone: invoice.sale.customer?.phoneDisplay ?? null,
      pan: invoice.sale.customer?.reviewPan ?? null, vat: invoice.sale.customer?.reviewVat ?? null },
    lines, subtotal: money(invoice.subtotal), discountTotal: money(invoice.discountTotal), total: money(invoice.total),
    taxableAmount: sumClass("TAXABLE"), exemptAmount: sumClass("EXEMPT"), zeroRatedAmount: sumClass("ZERO_RATED"),
    taxableBase: money(invoice.items.filter((line) => line.taxClassification === "TAXABLE")
      .reduce((sum, line) => sum.add(line.taxBase!), new Prisma.Decimal(0))),
    taxBase: money(invoice.taxBase), taxAmount: money(invoice.taxAmount),
    payments: [{ method: payment.method, amount: money(payment.amount) }],
  };
  if (!new Prisma.Decimal(document.taxableAmount).add(document.exemptAmount).add(document.zeroRatedAmount).equals(invoice.total) ||
      !new Prisma.Decimal(document.payments[0].amount).equals(invoice.total)) {
    throw new BusinessError("FISCAL_DOCUMENT_RECONCILIATION", "Review document totals do not match sale and payment.");
  }
  return tx.fiscalReviewDocument.create({ data: { invoiceId, snapshot: document as unknown as Prisma.InputJsonValue, sha256: reviewHash(document) } });
}

export async function getReviewDocument(actor: SessionUser, invoiceId: string) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const row = await prisma.fiscalReviewDocument.findUnique({ where: { invoiceId }, include: { invoice: { include: { items: true, sale: true, series: true, notes: true } } } });
  if (!row) throw new BusinessError("FISCAL_DOCUMENT_NOT_FOUND", "Review document was not found.");
  const document = row.snapshot as ReviewDocument;
  const payment = await prisma.payment.findUnique({ where: { sourceType_sourceId: { sourceType: "SALE", sourceId: row.invoice.saleId } } });
  const itemMap = new Map(row.invoice.items.map((item) => [item.saleItemId, item]));
  const linesMatch = document.lines.every((line) => {
    const item = itemMap.get(line.saleItemId);
    return item && line.sku === item.skuSnapshot && line.description === item.productNameSnapshot &&
      line.quantity === item.quantity.toFixed(3) && line.total === money(item.lineTotal) &&
      line.discount === money(item.discountAmount) && line.taxBase === money(item.taxBase!) &&
      line.taxAmount === money(item.taxAmount!) && line.classification === item.taxClassification;
  });
  const returns = await prisma.returnRecord.findMany({ where: { sourceType: "SALE", sourceId: row.invoice.saleId }, select: { id: true, refundAmount: true } });
  const adjustments = await prisma.fiscalTaxReturnAdjustment.findMany({ where: { returnItem: { returnId: { in: returns.map((item) => item.id) } } }, include: { returnItem: { select: { returnId: true } } } });
  const creditByReturn = new Map(row.invoice.notes.filter((note) => note.kind === "CREDIT").map((note) => [note.returnId, note]));
  const returnsMatch = returns.every((returned) => {
    const note = creditByReturn.get(returned.id);
    const related = adjustments.filter((adjustment) => adjustment.returnItem.returnId === returned.id);
    const sum = (field: "grossAdjustment" | "taxBaseAdjustment" | "taxAmountAdjustment") => related.reduce((total, adjustment) => total.add(adjustment[field]), new Prisma.Decimal(0));
    return note?.grossAmount.equals(returned.refundAmount) && note.grossAmount.equals(sum("grossAdjustment")) &&
      note.taxBase.equals(sum("taxBaseAdjustment")) && note.taxAmount.equals(sum("taxAmountAdjustment")) &&
      reviewHash(note.snapshot) === note.sha256;
  }) && row.invoice.notes.filter((note) => note.kind === "CREDIT").length === returns.length &&
    payment?.refundedAmount.equals(returns.reduce((total, returned) => total.add(returned.refundAmount), new Prisma.Decimal(0)));
  if (reviewHash(document) !== row.sha256 || document.invoiceId !== row.invoiceId ||
      document.total !== money(row.invoice.total) || document.internalNumber !== String(row.invoice.internalNumber) ||
      document.saleId !== row.invoice.saleId || document.receiptNumber !== row.invoice.sale.receiptNumber ||
      document.seriesKey !== row.invoice.series.seriesKey ||
      document.issuedAt !== (offlineCaptured(row.invoice.sale) ? row.invoice.capturedAt.toISOString() : row.invoice.saleFinalizedAt.toISOString()) ||
      document.offlineCapturedAt !== (offlineCaptured(row.invoice.sale) ?? undefined) ||
      document.subtotal !== money(row.invoice.subtotal) || document.discountTotal !== money(row.invoice.discountTotal) ||
      document.taxBase !== money(row.invoice.taxBase!) || document.taxAmount !== money(row.invoice.taxAmount!) ||
      document.taxableBase !== row.invoice.items.filter((line) => line.taxClassification === "TAXABLE")
        .reduce((sum, line) => sum.add(line.taxBase!), new Prisma.Decimal(0)).toFixed(2) ||
      document.lines.length !== row.invoice.items.length || !linesMatch || !returnsMatch ||
      !payment || document.payments.length !== 1 || document.payments[0].method !== payment.method ||
      document.payments[0].amount !== money(payment.amount) ||
      !document.lines.reduce((sum, line) => sum.add(line.total), new Prisma.Decimal(0)).equals(row.invoice.total)) {
    throw new BusinessError("FISCAL_DOCUMENT_INTEGRITY", "Review document integrity check failed.");
  }
  return { document, hash: row.sha256 };
}

export async function searchReviewDocuments(actor: SessionUser, query: string) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const q = query.trim().slice(0, 100);
  const number = /^\d{1,9}$/.test(q) ? Number(q) : null;
  return prisma.fiscalInvoice.findMany({
    where: q ? { OR: [
      ...(number === null ? [] : [{ internalNumber: number }]),
      { sale: { receiptNumber: { contains: q, mode: "insensitive" } } },
      { sale: { customer: { name: { contains: q, mode: "insensitive" } } } },
      { series: { seriesKey: { contains: q, mode: "insensitive" } } },
    ] } : {},
    orderBy: { capturedAt: "desc" }, take: 50,
    include: { document: { select: { sha256: true } }, sale: { select: { receiptNumber: true } } },
  });
}
