import { Prisma, TaxClassification } from "@/generated/prisma/client";
import { BusinessError } from "@/lib/business-error";
import { calculateTaxBasket } from "@/modules/tax/tax-engine";
import { captureReviewDocument } from "@/modules/fiscal/fiscal-document";

export function fiscalReviewSeriesKey(): string | null {
  const enabled = process.env.FISCAL_FOUNDATION_ENABLED ?? "false";
  if (enabled === "false") return null;
  if (enabled !== "true") {
    throw new Error("FISCAL_FOUNDATION_ENABLED must be true or false.");
  }
  if (process.env.APP_ENV !== "test" && process.env.APP_ENV !== "staging") {
    throw new Error("Fiscal review capture is restricted to test and staging.");
  }
  const seriesKey = process.env.FISCAL_REVIEW_SERIES_KEY?.trim();
  if (!seriesKey) {
    throw new Error("FISCAL_REVIEW_SERIES_KEY must identify a preconfigured review series.");
  }
  return seriesKey;
}

type SaleWithItems = Prisma.SaleGetPayload<{ include: { items: true } }>;

export async function captureFiscalReviewInvoice(
  tx: Prisma.TransactionClient,
  sale: SaleWithItems,
  paymentMethod: "CASH" | "QR_NON_CASH",
  actorUserId: string,
  seriesKey: string,
) {
  const series = await tx.fiscalSeries.findUnique({ where: { seriesKey } });
  if (!series || series.storeLocationId !== sale.storeLocationId) {
    throw new BusinessError("FISCAL_REVIEW_SERIES_MISSING", "The review series is not configured for this store.");
  }

  const products = await tx.product.findMany({
    where: { id: { in: sale.items.map((item) => item.productId) } },
    select: { id: true, taxClassification: true },
  });
  const classificationByProduct = new Map(products.map((product) => [product.id, product.taxClassification]));
  if (sale.items.some((item) => !classificationByProduct.get(item.productId) ||
      classificationByProduct.get(item.productId) === TaxClassification.UNCLASSIFIED)) {
    throw new BusinessError("FISCAL_TAX_UNCLASSIFIED", "Every review SKU requires an evidence-backed tax classification.");
  }
  const rate = await tx.taxRateVersion.findFirst({
    where: { classification: TaxClassification.TAXABLE, effectiveFrom: { lte: sale.finalizedAt } },
    orderBy: { effectiveFrom: "desc" },
  });
  if (sale.items.some((item) => classificationByProduct.get(item.productId) === TaxClassification.TAXABLE) && !rate) {
    throw new BusinessError("FISCAL_TAX_RATE_MISSING", "No effective review rate exists for a taxable SKU.");
  }
  const taxLines = sale.items.map((item) => ({
    gross: item.lineTotal.sub(item.discountAmount),
    classification: classificationByProduct.get(item.productId)!,
    ratePercent: classificationByProduct.get(item.productId) === TaxClassification.TAXABLE
      ? rate!.ratePercent : new Prisma.Decimal(0),
  }));
  const tax = calculateTaxBasket(taxLines);
  if (!tax.gross.equals(sale.total)) {
    throw new BusinessError("FISCAL_TAX_RECONCILIATION", "Review tax lines do not match the sale total.");
  }

  const invoice = await tx.fiscalInvoice.create({
    data: {
      saleId: sale.id,
      seriesId: series.id,
      currency: sale.currency,
      subtotal: sale.subtotal,
      discountTotal: sale.discountTotal,
      total: sale.total,
      taxBase: tax.taxBase,
      taxAmount: tax.taxAmount,
      paymentMethod,
      saleFinalizedAt: sale.finalizedAt,
      capturedByUserId: actorUserId,
      items: {
        create: sale.items.map((item, index) => ({
          saleItemId: item.id,
          skuSnapshot: item.skuSnapshot,
          productNameSnapshot: item.productNameSnapshot,
          quantity: item.quantity,
          regularUnitPrice: item.regularUnitPrice ?? item.unitPrice,
          appliedUnitPrice: item.appliedUnitPrice ?? item.unitPrice,
          discountAmount: item.discountAmount,
          lineTotal: item.lineTotal.sub(item.discountAmount),
          taxClassification: taxLines[index].classification,
          taxRateVersionId: taxLines[index].classification === TaxClassification.TAXABLE ? rate!.id : null,
          taxRatePercent: taxLines[index].ratePercent,
          taxBase: tax.lines[index].taxBase,
          taxAmount: tax.lines[index].taxAmount,
        })),
      },
    },
  });
  const document = await captureReviewDocument(tx, invoice.id);
  await tx.cbmsReviewOutbox.create({ data: {
    invoiceId: invoice.id, documentSha256: document.sha256,
  } });
  await tx.auditLog.create({ data: {
    actorUserId, action: "FISCAL_REVIEW_INVOICE_CAPTURED", entityType: "FiscalInvoice", entityId: invoice.id,
    afterData: { saleId: sale.id, seriesId: series.id, internalNumber: invoice.internalNumber,
      total: invoice.total.toFixed(2), taxBase: invoice.taxBase?.toFixed(2), taxAmount: invoice.taxAmount?.toFixed(2) },
  } });
  return invoice;
}
