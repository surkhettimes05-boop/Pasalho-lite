import { Prisma } from "@/generated/prisma/client";
import { BusinessError } from "@/lib/business-error";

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

  return tx.fiscalInvoice.create({
    data: {
      saleId: sale.id,
      seriesId: series.id,
      currency: sale.currency,
      subtotal: sale.subtotal,
      discountTotal: sale.discountTotal,
      total: sale.total,
      paymentMethod,
      saleFinalizedAt: sale.finalizedAt,
      capturedByUserId: actorUserId,
      items: {
        create: sale.items.map((item) => ({
          saleItemId: item.id,
          skuSnapshot: item.skuSnapshot,
          productNameSnapshot: item.productNameSnapshot,
          quantity: item.quantity,
          regularUnitPrice: item.regularUnitPrice ?? item.unitPrice,
          appliedUnitPrice: item.appliedUnitPrice ?? item.unitPrice,
          discountAmount: item.discountAmount,
          lineTotal: item.lineTotal.sub(item.discountAmount),
        })),
      },
    },
  });
}
