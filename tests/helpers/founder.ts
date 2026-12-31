import { createHmac } from "node:crypto";
import { prisma } from "@/lib/db";

export async function founderPass(
  customerId: string,
  code = "",
  joined = Date.now() - 1000,
) {
  const key = (process.env.FOUNDER_PASS_SECRET =
    "isolated-test-signing-key-for-founders-123");
  const { phoneNormalized } = await prisma.customer.findUniqueOrThrow({
    where: { id: customerId },
  });
  const [row] = await prisma.$queryRaw<
    { slot: number }[]
  >`SELECT coalesce(max(slot),0)+1 AS slot FROM "FounderLink"`;
  const digest = createHmac("sha256", key)
    .update("mobile:" + phoneNormalized)
    .digest("hex");
  const payload = ["F1", row.slot, joined, code, ""].join(".");
  return (
    payload +
    createHmac("sha256", key)
      .update(payload + digest)
      .digest("base64url")
  );
}
