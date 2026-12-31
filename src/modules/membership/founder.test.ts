import { it, expect } from "vitest";
import { anniversary, settlementDate } from "./founder";
it("clamps leap day at the same local time and handles midnight in Nepal", () => {
  expect(anniversary(new Date("2024-02-28T18:15:00Z")).toISOString()).toBe(
    "2025-02-27T18:15:00.000Z",
  );
  expect(anniversary(new Date("2024-02-29T18:15:00Z")).toISOString()).toBe(
    "2025-02-28T18:15:00.000Z",
  );
});
it("releases earnings on the first of the Nepal month after the hold", () => {
  expect(settlementDate(new Date("2027-01-17T18:14:59Z")).toISOString()).toBe(
    "2027-01-31T18:15:00.000Z",
  );
  expect(settlementDate(new Date("2027-01-17T18:15:00Z")).toISOString()).toBe(
    "2027-02-28T18:15:00.000Z",
  );
});
