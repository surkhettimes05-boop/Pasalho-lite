import { Prisma, Role, TaxClassification } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";

export async function configureProductTaxClassification(
  actor: SessionUser,
  productId: string,
  classification: TaxClassification,
  evidence: string,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const reason = evidence.trim();
  if (!productId || !reason || reason.length > 500) {
    throw new BusinessError("TAX_EVIDENCE_REQUIRED", "Tax classification requires a product and evidence.");
  }
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId } });
    if (!product) throw new BusinessError("PRODUCT_NOT_FOUND", "Tax classification SKU was not found.");
    const updated = await tx.product.update({
      where: { id: product.id }, data: {
        taxClassification: classification,
        taxClassificationEvidence: reason,
      },
    });
    await tx.auditLog.create({ data: {
      actorUserId: actor.id, action: "PRODUCT_TAX_CLASSIFIED",
      entityType: "Product", entityId: product.id,
      beforeData: { taxClassification: product.taxClassification, evidence: product.taxClassificationEvidence },
      afterData: { taxClassification: classification, evidence: reason },
    } });
    return updated;
  });
}

export async function createTaxRateVersion(
  actor: SessionUser,
  input: { classification: TaxClassification; effectiveFrom: Date; ratePercent: string; evidence: string },
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const evidence = input.evidence.trim();
  const rate = new Prisma.Decimal(input.ratePercent);
  if (input.classification === TaxClassification.UNCLASSIFIED || !evidence || evidence.length > 500 ||
      !Number.isFinite(input.effectiveFrom.getTime()) || !rate.isFinite() || rate.isNegative() ||
      rate.greaterThan(100) || !rate.equals(rate.toDecimalPlaces(4)) ||
      (input.classification !== TaxClassification.TAXABLE && !rate.isZero())) {
    throw new BusinessError("INVALID_TAX_RATE_VERSION", "Tax rate needs a valid classification, date, rate and evidence.");
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('tax-rate-version'), hashtext(${input.classification}))::text`;
    const latest = await tx.taxRateVersion.findFirst({
      where: { classification: input.classification }, orderBy: { effectiveFrom: "desc" },
    });
    if (latest && input.effectiveFrom <= latest.effectiveFrom) {
      throw new BusinessError("TAX_RATE_DATE_CONFLICT", "A rate version must start after the previous version.");
    }
    const created = await tx.taxRateVersion.create({ data: {
      classification: input.classification,
      version: (latest?.version ?? 0) + 1,
      effectiveFrom: input.effectiveFrom,
      ratePercent: rate,
      evidence,
      configuredByUserId: actor.id,
    } });
    await tx.auditLog.create({ data: { actorUserId: actor.id, action: "TAX_RATE_VERSION_CREATED",
      entityType: "TaxRateVersion", entityId: created.id,
      afterData: { classification: created.classification, version: created.version,
        effectiveFrom: created.effectiveFrom.toISOString(), ratePercent: created.ratePercent.toFixed(4), evidence: created.evidence } } });
    return created;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
