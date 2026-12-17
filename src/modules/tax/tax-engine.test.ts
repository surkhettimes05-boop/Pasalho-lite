import { describe, expect, it } from "vitest";
import { Prisma, TaxClassification } from "@/generated/prisma/client";
import { calculateInclusiveTaxLine, calculateProportionalTaxAdjustment, calculateTaxBasket } from "./tax-engine";

const d = (value: string) => new Prisma.Decimal(value);

describe("synthetic review tax engine", () => {
  it("extracts tax from discounted inclusive gross with fixed half-up rounding", () => {
    const regular = calculateInclusiveTaxLine({ gross: d("100.00"), classification: TaxClassification.TAXABLE, ratePercent: d("12.5000") });
    const member = calculateInclusiveTaxLine({ gross: d("90.00"), classification: TaxClassification.TAXABLE, ratePercent: d("12.5000") });
    expect([regular.taxBase.toFixed(2), regular.taxAmount.toFixed(2)]).toEqual(["88.89", "11.11"]);
    expect([member.taxBase.toFixed(2), member.taxAmount.toFixed(2)]).toEqual(["80.00", "10.00"]);
    expect(member.taxBase.add(member.taxAmount).toFixed(2)).toBe("90.00");
  });

  it("reconciles a mixed taxable, exempt and zero-rated basket", () => {
    const result = calculateTaxBasket([
      { gross: d("100.00"), classification: TaxClassification.TAXABLE, ratePercent: d("12.5000") },
      { gross: d("50.00"), classification: TaxClassification.EXEMPT, ratePercent: d("0") },
      { gross: d("25.00"), classification: TaxClassification.ZERO_RATED, ratePercent: d("0") },
    ]);
    expect([result.gross.toFixed(2), result.taxBase.toFixed(2), result.taxAmount.toFixed(2)])
      .toEqual(["175.00", "163.89", "11.11"]);
    expect(result.lines.map((line) => line.taxAmount.toFixed(2))).toEqual(["11.11", "0.00", "0.00"]);
  });

  it("rejects unclassified and contradictory rates", () => {
    expect(() => calculateInclusiveTaxLine({ gross: d("5.00"), classification: TaxClassification.UNCLASSIFIED, ratePercent: d("0") })).toThrow();
    expect(() => calculateInclusiveTaxLine({ gross: d("5.00"), classification: TaxClassification.EXEMPT, ratePercent: d("12.5") })).toThrow();
  });

  it("allocates partial return tax cumulatively and closes without a cent of drift", () => {
    const first = calculateProportionalTaxAdjustment({ originalGross: d("100.00"), originalTax: d("11.11"), priorGross: d("0"), priorTax: d("0"), returnGross: d("33.33") });
    const second = calculateProportionalTaxAdjustment({ originalGross: d("100.00"), originalTax: d("11.11"), priorGross: first.gross, priorTax: first.taxAmount, returnGross: d("66.67") });
    expect(first.taxAmount.toFixed(2)).toBe("3.70");
    expect(second.taxAmount.toFixed(2)).toBe("7.41");
    expect(first.taxAmount.add(second.taxAmount).toFixed(2)).toBe("11.11");
    expect(first.taxBase.add(second.taxBase).toFixed(2)).toBe("88.89");
  });
});
