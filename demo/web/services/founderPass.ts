import { createHmac } from "node:crypto";

export function founderMobile(secret: string, local: string) {
  return createHmac("sha256", secret)
    .update("mobile:+977" + local)
    .digest("hex");
}

export function founderPass(row: Record<string, unknown>) {
  const key = process.env.FOUNDER_PASS_SECRET;
  if (!key || key.length < 32 || !row.mobile_digest) return null;
  const prefix = [
    "F1",
    row.founder_number,
    new Date(row.joined_at as string).getTime(),
    row.referral_code ?? "",
    "",
  ].join(".");
  return (
    prefix +
    createHmac("sha256", key)
      .update(prefix + row.mobile_digest)
      .digest("base64url")
  );
}

// Pin the mobile-deduplication key without storing the secret or customer data.
// A new key must never silently produce a second membership for the same phone.
export function keyMarker(key: string) {
  return createHmac("sha256", key).update("pasalho:founding-1000:registration-key:v1").digest("hex");
}
