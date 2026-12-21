import {
  CashMovementEffect, CashMovementType, InputVatEligibility, PaymentMethod,
  PaymentSourceType, Prisma, PurchaseReceiptStatus, Role,
  TaxClassification,
} from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { getNepalOperatingDateKey, nepalOperatingDayBounds, parseOperatingDate } from "@/lib/time";
import { reviewHash, type ReviewDocument } from "@/modules/fiscal/fiscal-document";

const zero = () => new Prisma.Decimal(0);
const add = (values: Prisma.Decimal[]) => values.reduce((sum, value) => sum.add(value), zero());
const money = (value: Prisma.Decimal) => value.toFixed(2);
const localDay = (date: Date) => getNepalOperatingDateKey(date);
const dateKey = (date: Date) => date.toISOString().slice(0, 10);

export type ReviewPeriodInput = {
  kind: "DAY" | "MONTH_AD" | "EXPLICIT_FISCAL_YEAR";
  startDateKey: string;
  endDateKey: string;
  label?: string;
};

export function resolveReviewPeriod(input: ReviewPeriodInput) {
  const first = parseOperatingDate(input.startDateKey);
  const last = parseOperatingDate(input.endDateKey);
  const days = Math.floor((last.getTime() - first.getTime()) / 86_400_000) + 1;
  if (days < 1 || days > 366) throw new BusinessError("REVIEW_PERIOD_INVALID", "Review period must contain 1–366 Nepal operating days.");
  if (input.kind === "DAY" && days !== 1) throw new BusinessError("REVIEW_PERIOD_INVALID", "A daily register needs one date.");
  if (input.kind === "MONTH_AD") {
    const monthEnd = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    if (first.getUTCDate() !== 1 || last.getTime() !== monthEnd.getTime()) {
      throw new BusinessError("REVIEW_PERIOD_INVALID", "An AD calendar-month register needs its exact first and last dates.");
    }
  }
  if (input.kind === "EXPLICIT_FISCAL_YEAR" && !input.label?.trim()) {
    throw new BusinessError("REVIEW_PERIOD_INVALID", "An explicit fiscal-year range needs a verified label.");
  }
  return {
    kind: input.kind, startDateKey: input.startDateKey, endDateKey: input.endDateKey,
    label: input.kind === "EXPLICIT_FISCAL_YEAR" ? input.label!.trim().slice(0, 100) : null,
    start: nepalOperatingDayBounds(input.startDateKey).start,
    end: nepalOperatingDayBounds(input.endDateKey).end, days,
  };
}

export function reconcileReviewSequence(series: string, lastNumber: number, numbers: number[]) {
  const unique = new Set(numbers);
  const sorted = [...unique].filter((number) => number > 0 && number <= lastNumber).sort((a, b) => a - b);
  const firstMissingNumbers: number[] = [];
  let missingCount = 0;
  let previous = 0;
  for (const number of [...sorted, lastNumber + 1]) {
    const gap = number - previous - 1;
    if (gap > 0) {
      missingCount += gap;
      for (let candidate = previous + 1; candidate < number && firstMissingNumbers.length < 100; candidate += 1) {
        firstMissingNumbers.push(candidate);
      }
    }
    previous = number;
  }
  return { series, lastNumber, invoiceCount: numbers.length, missingCount,
    firstMissingNumbers, duplicateCount: numbers.length - unique.size,
    outsideCounterCount: numbers.filter((number) => number < 1 || number > lastNumber).length };
}

export async function getFiscalReviewReport(actor: SessionUser, input: ReviewPeriodInput) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const period = resolveReviewPeriod(input);
  const span = { gte: period.start, lt: period.end };
  const dateSpan = { gte: parseOperatingDate(period.startDateKey), lte: parseOperatingDate(period.endDateKey) };
  const source = await prisma.$transaction(async (tx) => {
    // One repeatable-read snapshot keeps concurrently committed sales and
    // their invoice, payment, return and cash evidence in the same report view.
    const sales = await tx.sale.findMany({ where: { finalizedAt: span }, select: { id: true, receiptNumber: true, finalizedAt: true,
      subtotal: true, discountTotal: true, total: true, paymentStatus: true,
      items: { select: { lineTotal: true, discountAmount: true } } }, orderBy: { finalizedAt: "asc" } }),
    invoices = await tx.fiscalInvoice.findMany({ where: { saleFinalizedAt: span }, include: { series: true, items: true, document: true },
      orderBy: { saleFinalizedAt: "asc" } }),
    purchases = await tx.purchaseReceipt.findMany({ where: { status: { in: [PurchaseReceiptStatus.POSTED, PurchaseReceiptStatus.REVERSED] }, postedAt: span },
      include: { items: true },
      orderBy: { postedAt: "asc" } }),
    notes = await tx.fiscalReviewNote.findMany({ where: { createdAt: span }, include: { invoice: { select: { internalNumber: true, series: { select: { seriesKey: true } } } } },
      orderBy: { createdAt: "asc" } }),
    returns = await tx.returnRecord.findMany({ where: { completedAt: span }, select: { id: true, returnNumber: true, sourceType: true,
      sourceId: true, completedAt: true, refundAmount: true, refundMethod: true, reason: true,
      items: { select: { refundAmount: true } } }, orderBy: { completedAt: "asc" } }),
    adjustments = await tx.fiscalTaxReturnAdjustment.findMany({ where: { OR: [
      { returnItem: { returnRecord: { completedAt: span } } },
      { returnItem: { returnId: { in: notes.flatMap((note) => note.returnId ? [note.returnId] : []) } } },
    ] },
      include: { returnItem: { select: { returnId: true } }, fiscalInvoiceItem: { select: { invoiceId: true } } } }),
    payments = await tx.payment.findMany({ where: { collectedAt: span }, select: { id: true, sourceType: true, sourceId: true,
      method: true, amount: true, collectedAt: true, status: true } }),
    movements = await tx.cashMovement.findMany({ where: { operatingDate: dateSpan }, select: { id: true, operatingDate: true,
      type: true, effect: true, amount: true } }),
    closes = await tx.dailyClose.findMany({ where: { operatingDate: dateSpan }, select: { operatingDate: true, expectedCash: true,
      actualCash: true, variance: true, status: true, id: true } }),
    series = await tx.fiscalSeries.findMany({ select: { id: true, seriesKey: true, lastNumber: true } }),
    allNumbers = await tx.fiscalInvoice.findMany({ select: { seriesId: true, internalNumber: true } }),
    unclassifiedProducts = await tx.product.findMany({ where: { taxClassification: TaxClassification.UNCLASSIFIED },
      select: { id: true, sku: true, name: true, active: true }, orderBy: { sku: "asc" } });
    return { sales, invoices, purchases, notes, returns, adjustments, payments, movements, closes, series, allNumbers, unclassifiedProducts };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
  const { sales, invoices, purchases, notes, returns, adjustments, payments, movements, closes, series, allNumbers, unclassifiedProducts } = source;

  const discrepancies: { code: string; reference: string; detail: string }[] = [];
  const invoiceBySale = new Map(invoices.map((invoice) => [invoice.saleId, invoice]));
  const paymentBySale = new Map(payments.filter((payment) => payment.sourceType === PaymentSourceType.SALE)
    .map((payment) => [payment.sourceId, payment]));
  const salesRegister = sales.map((sale) => {
    const invoice = invoiceBySale.get(sale.id);
    const payment = paymentBySale.get(sale.id);
    if (invoice && !invoice.total.equals(sale.total)) {
      discrepancies.push({ code: "SALE_INVOICE_PAYMENT_MISMATCH", reference: sale.receiptNumber,
        detail: "Review invoice and sale totals differ." });
    }
    if (!payment || !payment.amount.equals(sale.total)) {
      discrepancies.push({ code: "SALE_PAYMENT_MISMATCH", reference: sale.receiptNumber,
        detail: "Sale and source payment totals differ." });
    }
    // SaleItem.lineTotal stores the regular pre-discount line amount. The
    // customer-paid total is the subtotal less the immutable line discounts.
    if (!add(sale.items.map((item) => item.lineTotal)).equals(sale.subtotal) ||
        !add(sale.items.map((item) => item.discountAmount)).equals(sale.discountTotal) ||
        !sale.subtotal.sub(sale.discountTotal).equals(sale.total)) {
      discrepancies.push({ code: "SALE_LINE_MISMATCH", reference: sale.receiptNumber,
        detail: "Sale lines and sale totals or discounts differ." });
    }
    return { saleId: sale.id, receiptNumber: sale.receiptNumber, nepalDate: localDay(sale.finalizedAt),
      finalizedAt: sale.finalizedAt.toISOString(), subtotal: money(sale.subtotal), discount: money(sale.discountTotal),
      total: money(sale.total), paymentMethod: payment?.method ?? null,
      paymentAmount: payment ? money(payment.amount) : null,
      reviewSeries: invoice?.series.seriesKey ?? null, reviewNumber: invoice?.internalNumber ?? null,
      classification: invoice ? "SNAPSHOT_REVIEW" : "UNCLASSIFIED_REVIEW_REQUIRED" };
  });

  const classGross = new Map<TaxClassification, Prisma.Decimal>([
    [TaxClassification.TAXABLE, zero()], [TaxClassification.EXEMPT, zero()],
    [TaxClassification.ZERO_RATED, zero()], [TaxClassification.UNCLASSIFIED, zero()],
  ]);
  const vatSalesRegister = invoices.flatMap((invoice) => {
    const document = invoice.document?.snapshot as ReviewDocument | undefined;
    if (!document || reviewHash(document) !== invoice.document?.sha256 ||
        document.total !== money(invoice.total) || document.taxAmount !== money(invoice.taxAmount ?? zero())) {
      discrepancies.push({ code: "DOCUMENT_INTEGRITY", reference: invoice.id, detail: "Review document hash or total differs." });
    }
    const lineGross = add(invoice.items.map((item) => item.lineTotal));
    const lineTax = add(invoice.items.map((item) => item.taxAmount ?? zero()));
    if (!lineGross.equals(invoice.total) || !lineTax.equals(invoice.taxAmount ?? zero())) {
      discrepancies.push({ code: "INVOICE_LINE_MISMATCH", reference: invoice.id, detail: "Immutable line and invoice totals differ." });
    }
    return invoice.items.map((item) => {
      const classification = item.taxClassification ?? TaxClassification.UNCLASSIFIED;
      classGross.set(classification, classGross.get(classification)!.add(item.lineTotal));
      return { invoiceId: invoice.id, series: invoice.series.seriesKey, reviewNumber: invoice.internalNumber,
        nepalDate: localDay(invoice.saleFinalizedAt), saleId: invoice.saleId, sku: item.skuSnapshot,
        description: item.productNameSnapshot, classification, ratePercent: item.taxRatePercent?.toFixed(4) ?? null,
        gross: money(item.lineTotal), discount: money(item.discountAmount),
        taxBase: money(item.taxBase ?? zero()), outputVat: money(item.taxAmount ?? zero()) };
    });
  });

  const purchaseRegister = purchases.flatMap((receipt) => receipt.items.map((item) => ({
    receiptId: receipt.id, receiptNumber: receipt.receiptNumber, nepalDate: localDay(receipt.postedAt!),
    currentStatus: receipt.status,
    supplierId: receipt.supplierId, supplierInvoiceNumber: receipt.supplierTaxInvoiceNumber,
    supplierInvoiceDate: receipt.supplierTaxInvoiceDate ? dateKey(receipt.supplierTaxInvoiceDate) : null,
    supplierRegistration: receipt.supplierTaxRegistrationSnapshot, productId: item.productId,
    gross: money(item.lineTotal), eligibility: item.inputVatEligibility,
    inputVatAmount: null as string | null, legallyClaimableVat: null as string | null,
  })));
  for (const receipt of purchases) for (const item of receipt.items) {
    if (!item.quantity.mul(item.unitCost).toDecimalPlaces(2).equals(item.lineTotal)) {
      discrepancies.push({ code: "PURCHASE_LINE_MISMATCH", reference: receipt.receiptNumber,
        detail: "Posted purchase line total differs from quantity and recorded unit cost." });
    }
  }
  const documentedEligiblePurchaseGross = add(purchases.filter((receipt) => receipt.status === PurchaseReceiptStatus.POSTED).flatMap((receipt) => receipt.items
    .filter((item) => item.inputVatEligibility === InputVatEligibility.ELIGIBLE &&
      receipt.supplierTaxInvoiceNumber && receipt.supplierTaxInvoiceDate && receipt.supplierTaxRegistrationSnapshot)
    .map((item) => item.lineTotal)));

  const adjustmentByReturn = new Map<string, typeof adjustments>();
  for (const row of adjustments) adjustmentByReturn.set(row.returnItem.returnId,
    [...(adjustmentByReturn.get(row.returnItem.returnId) ?? []), row]);
  const returnRegister = returns.map((returned) => {
    const rows = adjustmentByReturn.get(returned.id) ?? [];
    const gross = add(rows.map((row) => row.grossAdjustment));
    const tax = add(rows.map((row) => row.taxAmountAdjustment));
    if (rows.length && !gross.equals(returned.refundAmount)) {
      discrepancies.push({ code: "RETURN_TAX_MISMATCH", reference: returned.returnNumber,
        detail: "Immutable tax adjustments do not equal the original refund." });
    }
    if (!add(returned.items.map((item) => item.refundAmount)).equals(returned.refundAmount)) {
      discrepancies.push({ code: "RETURN_LINE_MISMATCH", reference: returned.returnNumber,
        detail: "Return item refunds do not equal the recorded return refund." });
    }
    return { returnId: returned.id, returnNumber: returned.returnNumber, nepalDate: localDay(returned.completedAt),
      sourceType: returned.sourceType, sourceId: returned.sourceId, refundMethod: returned.refundMethod,
      refund: money(returned.refundAmount), reviewAdjustmentGross: rows.length ? money(gross) : null,
      reviewVatAdjustment: rows.length ? money(tax) : null, reason: returned.reason };
  });
  const noteRegister = notes.map((note) => {
    if (reviewHash(note.snapshot) !== note.sha256) discrepancies.push({ code: "NOTE_INTEGRITY", reference: note.id,
      detail: "Review note hash differs from its immutable snapshot." });
    if (!note.taxBase.add(note.taxAmount).equals(note.grossAmount)) discrepancies.push({
      code: "NOTE_TOTAL_MISMATCH", reference: note.id, detail: "Review note base and VAT do not equal its gross amount." });
    return { noteId: note.id, invoiceId: note.invoiceId, series: note.invoice.series.seriesKey,
      reviewNumber: note.invoice.internalNumber, nepalDate: localDay(note.createdAt), kind: note.kind,
      returnId: note.returnId, gross: money(note.grossAmount), taxBase: money(note.taxBase),
      vat: money(note.taxAmount), reason: note.reason };
  });
  for (const note of notes.filter((row) => row.kind === "CREDIT" && row.returnId)) {
    const linked = adjustmentByReturn.get(note.returnId!) ?? [];
    if (!note.grossAmount.equals(add(linked.map((row) => row.grossAdjustment))) ||
        !note.taxAmount.equals(add(linked.map((row) => row.taxAmountAdjustment)))) {
      discrepancies.push({ code: "CREDIT_ADJUSTMENT_MISMATCH", reference: note.id,
        detail: "Credit note does not reconcile with immutable return tax adjustments." });
    }
  }

  const numberGroups = new Map<string, number[]>();
  for (const invoice of allNumbers) {
    const group = numberGroups.get(invoice.seriesId) ?? [];
    group.push(invoice.internalNumber);
    numberGroups.set(invoice.seriesId, group);
  }
  const sequenceRegister = series.map((row) => {
    const numbers = numberGroups.get(row.id) ?? [];
    const result = reconcileReviewSequence(row.seriesKey, row.lastNumber, numbers);
    if (result.missingCount || result.duplicateCount || result.outsideCounterCount) {
      discrepancies.push({ code: "REVIEW_SEQUENCE_DISCREPANCY", reference: row.seriesKey,
        detail: "Internal review sequence has missing, duplicate or out-of-counter numbers." });
    }
    return result;
  });

  const cashRegister = [];
  for (let cursor = parseOperatingDate(period.startDateKey); cursor <= parseOperatingDate(period.endDateKey);
    cursor = new Date(cursor.getTime() + 86_400_000)) {
    const key = dateKey(cursor);
    const dayPayments = payments.filter((row) => row.collectedAt && localDay(row.collectedAt) === key);
    const dayMovements = movements.filter((row) => dateKey(row.operatingDate) === key);
    const dayReturns = returns.filter((row) => localDay(row.completedAt) === key);
    const paymentSum = (method: PaymentMethod, source?: PaymentSourceType) =>
      add(dayPayments.filter((row) => row.method === method && (!source || row.sourceType === source)).map((row) => row.amount));
    const movementSum = (type: CashMovementType, effect?: CashMovementEffect) =>
      add(dayMovements.filter((row) => row.type === type && (!effect || row.effect === effect)).map((row) => row.amount));
    const opening = movementSum(CashMovementType.OPENING_CASH);
    const cashSales = paymentSum(PaymentMethod.CASH, PaymentSourceType.SALE);
    const cod = paymentSum(PaymentMethod.COD, PaymentSourceType.CUSTOMER_ORDER);
    const electronic = paymentSum(PaymentMethod.QR_NON_CASH);
    const cashAdded = add(dayMovements.filter((row) => row.effect === CashMovementEffect.IN &&
      (row.type === CashMovementType.CASH_ADDED || row.type === CashMovementType.OTHER_APPROVED)).map((row) => row.amount));
    const cashRefund = movementSum(CashMovementType.REFUND_OUT);
    const cashExpense = add(dayMovements.filter((row) => row.effect === CashMovementEffect.OUT &&
      (row.type === CashMovementType.EXPENSE || row.type === CashMovementType.CASH_PAYOUT ||
       row.type === CashMovementType.OTHER_APPROVED)).map((row) => row.amount));
    const expected = opening.add(cashSales).add(cod).add(cashAdded).sub(cashRefund).sub(cashExpense);
    const sourceCashRefund = add(dayReturns.filter((row) => row.refundMethod === PaymentMethod.CASH).map((row) => row.refundAmount));
    const close = closes.find((row) => dateKey(row.operatingDate) === key);
    if (!cashRefund.equals(sourceCashRefund)) discrepancies.push({ code: "CASH_REFUND_MISMATCH", reference: key,
      detail: "Cash refund movements do not equal completed cash refunds." });
    if (close && (!close.expectedCash.equals(expected) || !close.actualCash.sub(close.expectedCash).equals(close.variance))) {
      discrepancies.push({ code: "DAILY_CLOSE_MISMATCH", reference: close.id,
        detail: "Stored daily close does not reconcile with source payments and drawer movements." });
    }
    cashRegister.push({ nepalDate: key, opening: money(opening), cashSales: money(cashSales), cod: money(cod),
      electronic: money(electronic), cashAdded: money(cashAdded), cashRefund: money(cashRefund),
      cashExpense: money(cashExpense), expectedCash: money(expected), actualCash: close ? money(close.actualCash) : null,
      variance: close ? money(close.variance) : null, closeStatus: close?.status ?? null });
  }

  const outputVat = add(invoices.map((row) => row.taxAmount ?? zero()));
  const creditVat = add(notes.filter((row) => row.kind === "CREDIT").map((row) => row.taxAmount));
  const debitVat = add(notes.filter((row) => row.kind === "DEBIT").map((row) => row.taxAmount));
  const unclassifiedSalesGross = add(sales.filter((row) => !invoiceBySale.has(row.id)).map((row) => row.total));
  return {
    marking: "REVIEW ONLY — NOT FOR OFFICIAL FILING" as const,
    period: { kind: period.kind, startDateKey: period.startDateKey, endDateKey: period.endDateKey,
      label: period.label, timeZone: "Asia/Kathmandu", days: period.days },
    salesRegister, purchaseRegister, vatSalesRegister, returnRegister, noteRegister, sequenceRegister, cashRegister,
    unclassifiedProductRegister: unclassifiedProducts.map((product) => ({ productId: product.id,
      sku: product.sku, name: product.name, active: product.active, basis: "CURRENT_CATALOG_UNVERIFIED" })),
    summary: { saleGross: money(add(sales.map((row) => row.total))),
      purchaseGross: money(add(purchases.filter((row) => row.status === PurchaseReceiptStatus.POSTED)
        .flatMap((row) => row.items.map((item) => item.lineTotal)))),
      reversedPurchaseGross: money(add(purchases.filter((row) => row.status === PurchaseReceiptStatus.REVERSED)
        .flatMap((row) => row.items.map((item) => item.lineTotal)))),
      taxableGross: money(classGross.get(TaxClassification.TAXABLE)!),
      exemptGross: money(classGross.get(TaxClassification.EXEMPT)!),
      zeroRatedGross: money(classGross.get(TaxClassification.ZERO_RATED)!),
      unclassifiedNonFiscalGross: money(unclassifiedSalesGross),
      currentUnclassifiedProductCount: unclassifiedProducts.length,
      outputVatBeforeNotes: money(outputVat), reviewCreditVat: money(creditVat), reviewDebitVat: money(debitVat),
      reviewOutputVatAfterNotes: money(outputVat.sub(creditVat).add(debitVat)),
      documentedEligiblePurchaseGross: money(documentedEligiblePurchaseGross),
      documentedInputVatAmount: null as string | null, legallyClaimableInputVat: null as string | null },
    discrepancies,
    provenance: { saleIds: sales.map((row) => row.id), purchaseReceiptIds: purchases.map((row) => row.id),
      invoiceIds: invoices.map((row) => row.id), returnIds: returns.map((row) => row.id),
      noteIds: notes.map((row) => row.id) },
  };
}
