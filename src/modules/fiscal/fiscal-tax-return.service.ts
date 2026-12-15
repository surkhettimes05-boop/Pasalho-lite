import { Prisma } from "@/generated/prisma/client";
import { BusinessError } from "@/lib/business-error";
import { calculateProportionalTaxAdjustment } from "@/modules/tax/tax-engine";

export async function captureFiscalTaxReturnAdjustments(
  tx: Prisma.TransactionClient,
  saleId: string,
  returnItems: readonly { id: string; originalLineId: string; refundAmount: Prisma.Decimal }[],
) {
  const invoice = await tx.fiscalInvoice.findUnique({
    where: { saleId }, include: { items: true },
  });
  if (!invoice || invoice.taxAmount === null) return; // Pre-tax review evidence cannot be backfilled.

  const lineBySaleItem = new Map(invoice.items.map((line) => [line.saleItemId, line]));
  for (const item of returnItems) {
    const original = lineBySaleItem.get(item.originalLineId);
    if (!original || original.taxClassification === null || original.taxRatePercent === null ||
        original.taxAmount === null || original.taxBase === null) {
      throw new BusinessError("FISCAL_TAX_SNAPSHOT_MISSING", "The original review tax line is incomplete.");
    }
    const prior = await tx.fiscalTaxReturnAdjustment.findMany({
      where: { fiscalInvoiceItemId: original.id },
      select: { grossAdjustment: true, taxAmountAdjustment: true },
    });
    const priorGross = prior.reduce((sum, row) => sum.add(row.grossAdjustment), new Prisma.Decimal(0));
    const priorTax = prior.reduce((sum, row) => sum.add(row.taxAmountAdjustment), new Prisma.Decimal(0));
    const adjusted = calculateProportionalTaxAdjustment({
      originalGross: original.lineTotal,
      originalTax: original.taxAmount,
      priorGross,
      priorTax,
      returnGross: item.refundAmount,
    });
    await tx.fiscalTaxReturnAdjustment.create({ data: {
      returnItemId: item.id,
      fiscalInvoiceItemId: original.id,
      taxClassification: original.taxClassification,
      taxRatePercent: original.taxRatePercent,
      grossAdjustment: adjusted.gross,
      taxBaseAdjustment: adjusted.taxBase,
      taxAmountAdjustment: adjusted.taxAmount,
    } });
  }
}
