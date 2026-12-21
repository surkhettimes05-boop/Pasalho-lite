import { Prisma, TaxClassification } from "@/generated/prisma/client";

const zero = new Prisma.Decimal(0);
const hundred = new Prisma.Decimal(100);
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export type InclusiveTaxLine = {
  gross: Prisma.Decimal;
  classification: TaxClassification;
  ratePercent: Prisma.Decimal;
};

// The POS amount is the customer-paid, discount-adjusted, tax-inclusive gross.
export function calculateInclusiveTaxLine(line: InclusiveTaxLine) {
  const { gross, classification, ratePercent } = line;
  if (!gross.isFinite() || gross.isNegative() || !gross.equals(money(gross))) {
    throw new Error("Tax gross must be a nonnegative two-decimal amount.");
  }
  if (classification === TaxClassification.UNCLASSIFIED) {
    throw new Error("An unclassified SKU has no review tax calculation.");
  }
  if (!ratePercent.isFinite() || ratePercent.isNegative() || ratePercent.greaterThan(hundred)) {
    throw new Error("Tax rate must be between 0 and 100 percent.");
  }
  if (classification !== TaxClassification.TAXABLE && !ratePercent.isZero()) {
    throw new Error("Exempt and zero-rated lines must use a zero rate.");
  }
  const taxAmount = classification === TaxClassification.TAXABLE
    ? money(gross.mul(ratePercent).div(hundred.add(ratePercent)))
    : zero;
  return { gross, taxBase: gross.sub(taxAmount), taxAmount };
}

export function calculateTaxBasket(lines: readonly InclusiveTaxLine[]) {
  const computed = lines.map(calculateInclusiveTaxLine);
  const gross = computed.reduce((sum, line) => sum.add(line.gross), zero);
  const taxBase = computed.reduce((sum, line) => sum.add(line.taxBase), zero);
  const taxAmount = computed.reduce((sum, line) => sum.add(line.taxAmount), zero);
  if (!taxBase.add(taxAmount).equals(gross)) throw new Error("Tax basket does not reconcile.");
  return { lines: computed, gross, taxBase, taxAmount };
}

export function calculateProportionalTaxAdjustment(input: {
  originalGross: Prisma.Decimal;
  originalTax: Prisma.Decimal;
  priorGross: Prisma.Decimal;
  priorTax: Prisma.Decimal;
  returnGross: Prisma.Decimal;
}) {
  const { originalGross, originalTax, priorGross, priorTax, returnGross } = input;
  const cumulativeGross = priorGross.add(returnGross);
  if (!originalGross.greaterThan(zero) || originalTax.isNegative() ||
      originalTax.greaterThan(originalGross) || priorGross.isNegative() ||
      priorTax.isNegative() || returnGross.isNegative() ||
      cumulativeGross.greaterThan(originalGross)) {
    throw new Error("Return tax adjustment exceeds its original snapshot.");
  }
  const cumulativeTax = cumulativeGross.equals(originalGross)
    ? originalTax
    : money(originalTax.mul(cumulativeGross).div(originalGross));
  const taxAmount = cumulativeTax.sub(priorTax);
  const taxBase = returnGross.sub(taxAmount);
  if (taxAmount.isNegative() || taxBase.isNegative()) {
    throw new Error("Return tax adjustment would be negative.");
  }
  return { gross: returnGross, taxBase, taxAmount };
}
