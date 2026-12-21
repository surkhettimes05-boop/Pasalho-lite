import { describe, expect, it } from "vitest";
import { reconcileReviewSequence, resolveReviewPeriod } from "./fiscal-review-report.service";
import { reviewCsv, safeCsvCell } from "./fiscal-review-export";

describe("review reporting periods and spreadsheet safety", () => {
  it("uses exact Nepal day boundaries across UTC dates", () => {
    const period = resolveReviewPeriod({ kind: "DAY", startDateKey: "2026-12-16", endDateKey: "2026-12-16" });
    expect(period.start.toISOString()).toBe("2026-12-15T18:15:00.000Z");
    expect(period.end.toISOString()).toBe("2026-12-16T18:15:00.000Z");
    expect(period.days).toBe(1);
  });

  it("validates real AD month ends and never assumes a fiscal-year boundary", () => {
    expect(resolveReviewPeriod({ kind: "MONTH_AD", startDateKey: "2028-02-01", endDateKey: "2028-02-29" }).days).toBe(29);
    expect(() => resolveReviewPeriod({ kind: "MONTH_AD", startDateKey: "2027-02-01", endDateKey: "2027-02-29" })).toThrow();
    expect(() => resolveReviewPeriod({ kind: "MONTH_AD", startDateKey: "2028-02-02", endDateKey: "2028-02-29" })).toThrow();
    expect(() => resolveReviewPeriod({ kind: "EXPLICIT_FISCAL_YEAR", startDateKey: "2026-01-01", endDateKey: "2026-12-31" })).toThrow();
    expect(resolveReviewPeriod({ kind: "EXPLICIT_FISCAL_YEAR", startDateKey: "2026-01-01",
      endDateKey: "2026-12-31", label: "Synthetic verified range" }).days).toBe(365);
  });

  it("escapes formulas, quotes and line breaks in both CSV variants", () => {
    for (const value of ["=1+1", " +SUM(A1)", "-2+3", "@SUM(A1)", "\t=HYPERLINK(1)", "\r=1"]) {
      expect(safeCsvCell(value)).toContain("'");
    }
    const csv = reviewCsv([{ name: "=HYPERLINK(\"x\")", note: "one\r\ntwo" }], ["name", "note"], true);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("REVIEW ONLY — NOT FOR OFFICIAL FILING");
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain('""x""');
    expect(reviewCsv([], ["name"], false).startsWith("\uFEFF")).toBe(false);
  });

  it("detects missing, duplicate and out-of-counter internal review numbers", () => {
    expect(reconcileReviewSequence("synthetic", 4, [1, 3, 3, 5])).toEqual({
      series: "synthetic", lastNumber: 4, invoiceCount: 4,
      missingCount: 2, firstMissingNumbers: [2, 4],
      duplicateCount: 1, outsideCounterCount: 1,
    });
  });
});
