import { createHmac, timingSafeEqual } from "node:crypto";
import { BusinessError } from "@/lib/business-error";

export function readFounderPass(pass: string, phone: string, now = Date.now()) {
  const key = process.env.FOUNDER_PASS_SECRET;
  if (!key || key.length < 32)
    throw new BusinessError(
      "FOUNDER_SETUP_REQUIRED",
      "Configure founder verification first.",
    );
  const invalid = new BusinessError(
    "INVALID_FOUNDER_PASS",
    "Check the member pass and verified phone.",
  );
  const match =
    /^F1\.([1-9]\d{0,3})\.(\d{13})\.([A-Z0-9_-]{3,30}|)\.([\w-]{43})$/.exec(
      pass,
    );
  if (!match || Number(match[1]) > 1000 || Number(match[2]) > now)
    throw invalid;
  const digest = createHmac("sha256", key)
    .update("mobile:" + phone)
    .digest("hex");
  const expected = createHmac("sha256", key)
    .update(pass.slice(0, -43) + digest)
    .digest("base64url");
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(match[4])))
    throw invalid;
  return {
    slot: Number(match[1]),
    joined: new Date(Number(match[2])),
    code: match[3] || null,
  };
}

// PostgreSQL timestamps are UTC. Anniversary and payout months use Nepal time.
const offset = 345 * 60_000;
export function anniversary(start: Date) {
  const date = new Date(start.getTime() + offset);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return new Date(date.getTime() - offset);
}

export function settlementDate(sale: Date) {
  const release = new Date(sale.getTime() + 14 * 86400000 + offset);
  return new Date(
    Date.UTC(release.getUTCFullYear(), release.getUTCMonth() + 1, 1) - offset,
  );
}
