import { randomUUID } from "node:crypto";
import { Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { reviewHash } from "./fiscal-document";

const clean = (value?: string | null) => value?.trim() || null;

export async function configureReviewProfile(actor: SessionUser, input: {
  storeLocationId: string; sellerName: string; sellerPan?: string | null; sellerVat?: string | null;
  branchLabel?: string | null; fiscalYearLabel?: string | null; address?: string | null; phone?: string | null;
}) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  if (!input.sellerName.trim() || input.sellerName.length > 200 ||
      [input.sellerPan, input.sellerVat, input.branchLabel, input.fiscalYearLabel, input.address, input.phone].some((x) => (x?.length ?? 0) > 200)) {
    throw new BusinessError("FISCAL_PROFILE_INVALID", "Review profile fields are invalid.");
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('fiscal-review-profile'), hashtext(${input.storeLocationId}))::text`;
    const store = await tx.location.findUnique({ where: { id: input.storeLocationId } });
    if (!store || store.type !== "STORE") throw new BusinessError("FISCAL_PROFILE_STORE", "Review profile requires a store.");
    const latest = await tx.fiscalReviewProfile.findFirst({ where: { storeLocationId: store.id }, orderBy: { version: "desc" } });
    const created = await tx.fiscalReviewProfile.create({ data: {
      storeLocationId: store.id, version: (latest?.version ?? 0) + 1,
      sellerName: input.sellerName.trim(), sellerPan: clean(input.sellerPan), sellerVat: clean(input.sellerVat),
      branchLabel: clean(input.branchLabel), fiscalYearLabel: clean(input.fiscalYearLabel),
      address: clean(input.address), phone: clean(input.phone), configuredByUserId: actor.id,
    } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "FISCAL_REVIEW_PROFILE_CONFIGURED",
      entityType: "FiscalReviewProfile", entityId: created.id,
      afterData: { storeLocationId: store.id, version: created.version, sellerName: created.sellerName,
        sellerPanPresent: !!created.sellerPan, sellerVatPresent: !!created.sellerVat,
        branchLabel: created.branchLabel, fiscalYearLabel: created.fiscalYearLabel } } });
    return created;
  });
}

export async function configureReviewBuyer(actor: SessionUser, customerId: string, pan: string | null, vat: string | null) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  if ((pan?.length ?? 0) > 100 || (vat?.length ?? 0) > 100) throw new BusinessError("FISCAL_BUYER_INVALID", "Buyer ID is too long.");
  return prisma.$transaction(async (tx) => {
    const before = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { reviewPan: true, reviewVat: true } });
    const updated = await tx.customer.update({ where: { id: customerId }, data: { reviewPan: clean(pan), reviewVat: clean(vat) } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "FISCAL_REVIEW_BUYER_IDS_UPDATED",
      entityType: "Customer", entityId: customerId,
      beforeData: { panPresent: !!before.reviewPan, vatPresent: !!before.reviewVat },
      afterData: { panPresent: !!updated.reviewPan, vatPresent: !!updated.reviewVat } } });
    return updated;
  });
}

export async function captureReviewCreditForReturn(tx: Prisma.TransactionClient, returnId: string, actorUserId: string) {
  const returned = await tx.returnRecord.findUniqueOrThrow({ where: { id: returnId } });
  if (returned.sourceType !== "SALE") return null;
  const invoice = await tx.fiscalInvoice.findUnique({ where: { saleId: returned.sourceId } });
  if (!invoice?.taxAmount) return null;
  const series = await tx.fiscalSeries.findUniqueOrThrow({ where: { id: invoice.seriesId } });
  const adjustments = await tx.fiscalTaxReturnAdjustment.findMany({ where: { returnItem: { returnId } } });
  const sum = (field: "grossAdjustment" | "taxBaseAdjustment" | "taxAmountAdjustment") => adjustments.reduce((value, item) => value.add(item[field]), new Prisma.Decimal(0));
  const gross = sum("grossAdjustment"), base = sum("taxBaseAdjustment"), tax = sum("taxAmountAdjustment");
  if (!gross.equals(returned.refundAmount) || !base.add(tax).equals(gross)) {
    throw new BusinessError("FISCAL_CREDIT_RECONCILIATION", "Return and tax adjustments do not reconcile.");
  }
  const snapshot = { version: 1, marking: "NOT A TAX INVOICE", kind: "CREDIT", invoiceId: invoice.id,
    originalSeriesKey: series.seriesKey, originalInternalNumber: invoice.internalNumber,
    returnId, returnNumber: returned.returnNumber, grossAmount: gross.toFixed(2), taxBase: base.toFixed(2),
    taxAmount: tax.toFixed(2), reason: returned.reason,
    adjustments: adjustments.map((item) => ({ returnItemId: item.returnItemId, gross: item.grossAdjustment.toFixed(2),
      taxBase: item.taxBaseAdjustment.toFixed(2), taxAmount: item.taxAmountAdjustment.toFixed(2) })).sort((a, b) => a.returnItemId.localeCompare(b.returnItemId)),
  };
  const note = await tx.fiscalReviewNote.create({ data: { invoiceId: invoice.id, returnId, requestKey: `return:${returnId}`,
    kind: "CREDIT", grossAmount: gross, taxBase: base, taxAmount: tax, reason: returned.reason,
    snapshot, sha256: reviewHash(snapshot), actorUserId } });
  await tx.auditLog.create({ data: { actorUserId, action: "FISCAL_REVIEW_CREDIT_CAPTURED",
    entityType: "FiscalReviewNote", entityId: note.id,
    afterData: { invoiceId: invoice.id, returnId, grossAmount: gross.toFixed(2),
      taxBase: base.toFixed(2), taxAmount: tax.toFixed(2), reason: returned.reason } } });
  return note;
}

export async function createReviewDebitNote(actor: SessionUser, input: {
  invoiceId: string; requestKey: string; grossAmount: string; taxBase: string; taxAmount: string; reason: string;
}) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  if (!input.requestKey.trim() || !input.reason.trim() || input.reason.length > 500) {
    throw new BusinessError("FISCAL_NOTE_INVALID", "A review note needs a request key and reason.");
  }
  const gross = new Prisma.Decimal(input.grossAmount), base = new Prisma.Decimal(input.taxBase), tax = new Prisma.Decimal(input.taxAmount);
  if (!gross.isFinite() || !base.isFinite() || !tax.isFinite() || gross.lte(0) || base.lt(0) || tax.lt(0) ||
      !base.add(tax).equals(gross) || [gross, base, tax].some((x) => !x.equals(x.toDecimalPlaces(2)))) {
    throw new BusinessError("FISCAL_NOTE_INVALID", "Review note totals are invalid.");
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('fiscal-review-note-key'), hashtext(${input.requestKey}))::text`;
    const existing = await tx.fiscalReviewNote.findUnique({ where: { requestKey: input.requestKey } });
    if (existing) {
      if (existing.invoiceId !== input.invoiceId || existing.kind !== "DEBIT" || !existing.grossAmount.equals(gross) ||
          !existing.taxBase.equals(base) || !existing.taxAmount.equals(tax) || existing.reason !== input.reason.trim()) {
        throw new BusinessError("FISCAL_NOTE_IDEMPOTENCY_CONFLICT", "Review note key was reused with different details.");
      }
      return existing;
    }
    const invoice = await tx.fiscalInvoice.findUnique({ where: { id: input.invoiceId } });
    if (!invoice) throw new BusinessError("FISCAL_INVOICE_NOT_FOUND", "Original review invoice was not found.");
    const snapshot = { version: 1, marking: "NOT A TAX INVOICE", kind: "DEBIT", invoiceId: invoice.id,
      originalInternalNumber: invoice.internalNumber, grossAmount: gross.toFixed(2), taxBase: base.toFixed(2),
      taxAmount: tax.toFixed(2), reason: input.reason.trim() };
    const note = await tx.fiscalReviewNote.create({ data: { invoiceId: invoice.id, requestKey: input.requestKey, kind: "DEBIT",
      grossAmount: gross, taxBase: base, taxAmount: tax, reason: input.reason.trim(), snapshot,
      sha256: reviewHash(snapshot), actorUserId: actor.id } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "FISCAL_REVIEW_DEBIT_CREATED",
      entityType: "FiscalReviewNote", entityId: note.id,
      afterData: { invoiceId: invoice.id, grossAmount: gross.toFixed(2), taxBase: base.toFixed(2),
        taxAmount: tax.toFixed(2), reason: input.reason.trim() } } });
    return note;
  });
}

// A print adapter confirms only the local handoff, never physical delivery. Each retry has its own request key.
export async function handoffReviewPrint(actor: SessionUser, input: {
  invoiceId: string; requestKey: string; template: "58mm" | "80mm" | "a4";
}, adapter: () => Promise<void>) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const requestKey = input.requestKey.trim();
  if (!requestKey || requestKey.length > 100) throw new BusinessError("FISCAL_PRINT_KEY", "Print request key is invalid.");
  const invoice = await prisma.fiscalInvoice.findUnique({ where: { id: input.invoiceId }, include: { document: true } });
  if (!invoice?.document) throw new BusinessError("FISCAL_DOCUMENT_NOT_FOUND", "Review document was not found.");
  const existing = await prisma.fiscalReviewPrintEvent.findUnique({ where: { requestKey_event: { requestKey, event: "REQUESTED" } } });
  if (existing) {
    if (existing.invoiceId !== input.invoiceId || existing.template !== input.template) throw new BusinessError("FISCAL_PRINT_IDEMPOTENCY_CONFLICT", "Print key was reused.");
    return prisma.fiscalReviewPrintEvent.findFirst({ where: { requestKey, event: { in: ["SUCCEEDED", "FAILED"] } } });
  }
  await prisma.fiscalReviewPrintEvent.create({ data: { invoiceId: input.invoiceId, requestKey, event: "REQUESTED", template: input.template, actorUserId: actor.id } });
  let event = "SUCCEEDED";
  try { await adapter(); } catch { event = "FAILED"; }
  return prisma.fiscalReviewPrintEvent.create({ data: { invoiceId: input.invoiceId, requestKey, event, template: input.template, actorUserId: actor.id } });
}

export function newPrintRequestKey() { return randomUUID(); }

export async function recordReviewReprint(actor: SessionUser, invoiceId: string, template: "58mm" | "80mm" | "a4") {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const invoice = await prisma.fiscalInvoice.findUnique({ where: { id: invoiceId }, include: { document: true } });
  if (!invoice?.document) throw new BusinessError("FISCAL_DOCUMENT_NOT_FOUND", "Review document was not found.");
  return prisma.fiscalReviewPrintEvent.create({ data: {
    invoiceId, requestKey: randomUUID(), event: "REPRINT_REQUESTED", template, actorUserId: actor.id,
  } });
}
