import { readFounderPass } from "./founder";
import "server-only";
import { Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { normalizeCustomerPhone } from "@/modules/customers/customer.service";
import { z } from "zod";

const tierSchema = z.enum(["REGISTERED_MEMBER", "FOUNDING_1000"]);
const statusSchema = z.enum(["ACTIVE", "SUSPENDED", "CANCELLED"]);
const codeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,30}$/);

export async function createCreator(actor: SessionUser, raw: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const input = z.object({ code: codeSchema, name: z.string().trim().min(1).max(120), phone: z.string().min(7).max(25) }).strict().parse(raw);
  const phone = normalizeCustomerPhone(input.phone);
  if (!/^\+9779[6-9]\d{8}$/.test(phone)) throw new BusinessError("INVALID_CREATOR_PHONE", "Creator requires a Nepal mobile number.");
  return prisma.$transaction(async (tx) => {
    const creator = await tx.creator.create({ data: { code: input.code, name: input.name, phone } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "CREATOR_CREATED", entityType: "Creator", entityId: creator.id, afterData: { code: creator.code, name: creator.name } } });
    return creator;
  });
}

export async function enrollLiteMember(actor: SessionUser, raw: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const input = z.object({ customerId: z.string().uuid(), tier: tierSchema, founderPass: z.string().trim().max(180).optional(), creatorCode: codeSchema.nullable(), phoneVerified: z.literal(true), verificationMethod: z.enum(["IN_PERSON", "CALLBACK"]), verificationNote: z.string().trim().min(3).max(500) }).strict().parse(raw);
  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer?.active) throw new BusinessError("CUSTOMER_NOT_AVAILABLE", "Customer is unavailable.");
    if (customer.membershipNumber !== null) throw new BusinessError("MEMBERSHIP_ALREADY_EXISTS", "Customer is already enrolled.");
    if (!/^\+9779[6-9]\d{8}$/.test(customer.phoneNormalized)) throw new BusinessError("INVALID_MEMBER_PHONE", "Membership requires a verified Nepal mobile number.");
    if (input.tier === "FOUNDING_1000") {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(271828)::text AS locked`;
      if (await tx.customer.count({ where: { membershipTier: "FOUNDING_1000" } }) >= 1000) throw new BusinessError("FOUNDING_TIER_FULL", "Founding 1,000 enrollment is full.");
    }
    if (input.creatorCode || (input.tier !== "FOUNDING_1000" && input.founderPass)) {
      throw new BusinessError("FOUNDER_PASS_ONLY", "Use a signed founding pass instead of a manual code.");
    }
    const proof = input.tier === "FOUNDING_1000"
      ? readFounderPass(input.founderPass ?? "", customer.phoneNormalized) : null;
    const creator = proof?.code ? await tx.creator.findUnique({ where: { code: proof.code } }) : null;
    if (proof?.code && (!creator || creator.status !== "ACTIVE")) throw new BusinessError("CREATOR_NOT_AVAILABLE", "Creator code is unavailable.");
    if (creator?.phone === customer.phoneNormalized) throw new BusinessError("SELF_REFERRAL", "A creator cannot refer themselves.");
    if (proof) {
      const inserted = await tx.$executeRaw`INSERT INTO "FounderLink" (slot,customer,creator,joined)
        VALUES (${proof.slot}::int,${customer.id},${creator?.id ?? null},${proof.joined}) ON CONFLICT DO NOTHING`;
      if (!inserted) throw new BusinessError("FOUNDER_ALREADY_LINKED", "Founder already linked.");
    }
    const sequence = await tx.$queryRaw<Array<{ number: bigint }>>`SELECT nextval('"LiteMembershipNumberSeq"') AS number`;
    const member = await tx.customer.update({
      where: { id: customer.id },
      data: { membershipNumber: Number(sequence[0].number), membershipTier: input.tier, membershipStatus: "ACTIVE", membershipEnrolledAt: proof?.joined ?? new Date(), phoneVerifiedAt: new Date(), phoneVerificationMethod: input.verificationMethod, phoneVerificationNote: input.verificationNote, phoneVerifiedByUserId: actor.id, creatorId: creator?.id ?? null },
    });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "MEMBER_ENROLLED", entityType: "Customer", entityId: customer.id, afterData: { membershipNumber: member.membershipNumber, tier: input.tier, creatorId: creator?.id ?? null, phoneVerificationMethod: input.verificationMethod, phoneVerificationNote: input.verificationNote } } });
    return member;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function changeLiteMemberStatus(actor: SessionUser, raw: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const input = z.object({ customerId: z.string().uuid(), status: statusSchema, reason: z.string().trim().min(3).max(500) }).strict().parse(raw);
  return prisma.$transaction(async (tx) => {
    const current = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!current?.membershipNumber) throw new BusinessError("MEMBERSHIP_NOT_FOUND", "Customer has no Lite membership.");
    if (current.membershipStatus === "CANCELLED" && input.status !== "CANCELLED") throw new BusinessError("INVALID_STATE_TRANSITION", "Cancelled memberships cannot be reactivated.");
    const member = await tx.customer.update({ where: { id: input.customerId }, data: { membershipStatus: input.status } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "MEMBER_STATUS_CHANGED", entityType: "Customer", entityId: member.id, beforeData: { status: current.membershipStatus }, afterData: { status: member.membershipStatus, reason: input.reason } } });
    return member;
  });
}

export async function saveMemberPriceRule(actor: SessionUser, raw: unknown) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const input = z.object({ productId: z.string().uuid(), tier: tierSchema, channel: z.enum(["POS", "COD"]), memberPrice: z.string().regex(/^(?:0|[1-9]\d{0,9})\.\d{2}$/), startsAt: z.coerce.date(), endsAt: z.coerce.date(), active: z.boolean() }).strict().parse(raw);
  if (input.endsAt <= input.startsAt) throw new BusinessError("INVALID_PRICE_PERIOD", "End must be after start.");
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: input.productId } });
    if (!product?.active) throw new BusinessError("PRODUCT_NOT_AVAILABLE", "Product is unavailable.");
    const price = new Prisma.Decimal(input.memberPrice);
    if (price.greaterThan(product.sellingPrice) || price.lessThan(product.costPrice)) throw new BusinessError("INVALID_MEMBER_PRICE", "Member price must be between catalog cost and selling price.");
    const key = { productId_tier_channel: { productId: input.productId, tier: input.tier, channel: input.channel } };
    const before = await tx.memberPriceRule.findUnique({ where: key });
    const rule = await tx.memberPriceRule.upsert({ where: key, create: { ...input, memberPrice: price, createdByUserId: actor.id }, update: { memberPrice: price, startsAt: input.startsAt, endsAt: input.endsAt, active: input.active, version: { increment: 1 } } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: before ? "MEMBER_PRICE_CHANGED" : "MEMBER_PRICE_CREATED", entityType: "MemberPriceRule", entityId: rule.id, beforeData: before ? { memberPrice: before.memberPrice.toFixed(2), active: before.active, version: before.version } : undefined, afterData: { memberPrice: rule.memberPrice.toFixed(2), tier: rule.tier, channel: rule.channel, active: rule.active, version: rule.version } } });
    return rule;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
