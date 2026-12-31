import { expect, it } from "vitest";
import { randomUUID, randomInt } from "node:crypto";
import { prisma } from "@/lib/db";
import { Prisma, Role } from "@/generated/prisma/client";
import { enrollLiteMember } from "@/modules/membership/membership.service";
import {
  recordCreatorEarn,
  recordCreatorReversal,
} from "@/modules/creator-commission/commission.service";
import { anniversary } from "@/modules/membership/founder";
import { founderPass } from "./helpers/founder";

it("checks signed identity, registration bounds, refunds after expiry and manual links", async () => {
  const owner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL! },
  });
  const actor = { ...owner, role: Role.OWNER_ADMIN };
  const creator = await prisma.creator.create({
    data: { code: "FC" + randomUUID().slice(0, 8).toUpperCase(), name: "Test" },
  });
  const make = () =>
    prisma.customer.create({
      data: {
        phoneNormalized: "+97798" + randomInt(10000000, 99999999),
        phoneDisplay: "test",
      },
    });
  const member = await make(),
    other = await make();
  const start = new Date(Date.now() - 5000);
  const pass = await founderPass(member.id, creator.code, start.getTime());
  const input = {
    customerId: member.id,
    tier: "FOUNDING_1000",
    creatorCode: null,
    phoneVerified: true,
    verificationMethod: "IN_PERSON",
    verificationNote: "test",
    founderPass: pass,
  };
  await expect(
    enrollLiteMember(actor, { ...input, customerId: other.id }),
  ).rejects.toMatchObject({ code: "INVALID_FOUNDER_PASS" });
  await expect(
    enrollLiteMember(actor, {
      ...input,
      founderPass: pass.replace(creator.code, "OTHER"),
    }),
  ).rejects.toMatchObject({ code: "INVALID_FOUNDER_PASS" });
  await expect(
    enrollLiteMember(actor, { ...input, tier: "REGISTERED_MEMBER" }),
  ).rejects.toMatchObject({ code: "FOUNDER_PASS_ONLY" });
  await enrollLiteMember(actor, input);
  await expect(enrollLiteMember(actor, input)).rejects.toMatchObject({
    code: "MEMBERSHIP_ALREADY_EXISTS",
  });
  const end = anniversary(start);
  const sale = {
    customerId: member.id,
    sourceType: "SALE" as const,
    sourceId: randomUUID(),
    eligibleSpend: new Prisma.Decimal("500.50"),
  };
  await prisma.$transaction(async (tx) => {
    const earn = (occurredAt: Date) =>
      recordCreatorEarn(tx, { ...sale, occurredAt });
    expect(await earn(new Date(+start - 1))).toBeNull();
    expect(await earn(end)).toBeNull();
    expect((await earn(start))?.amount.toFixed(2)).toBe("5.01");
    const refund = await recordCreatorReversal(tx, {
      originalSourceType: "SALE",
      originalSourceId: sale.sourceId,
      returnId: randomUUID(),
      refundedMerchandise: sale.eligibleSpend,
      occurredAt: new Date(+end + 1),
    });
    expect(refund?.amount.toFixed(2)).toBe("-5.01");
  });
});
