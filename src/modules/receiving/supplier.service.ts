import { Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { BusinessError } from "@/lib/business-error";
import { supplierInputSchema, type SupplierInput } from "@/modules/receiving/supplier.schemas";

export async function createSupplier(actor: SessionUser, input: SupplierInput) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.WAREHOUSE_STAFF]);
  const parsed = supplierInputSchema.parse(input);
  return prisma.supplier.create({ data: parsed });
}

export async function updateSupplierTaxRegistration(
  actor: SessionUser, supplierId: string, registrationNumber: string | null, evidence: string,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const number = registrationNumber?.trim() || null;
  const reason = evidence.trim();
  if ((number && number.length > 80) || !reason || reason.length > 500) {
    throw new BusinessError("SUPPLIER_TAX_EVIDENCE_REQUIRED", "Supplier tax registration change requires evidence.");
  }
  return prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
    if (!supplier) throw new BusinessError("SUPPLIER_NOT_FOUND", "Supplier not found.");
    const updated = await tx.supplier.update({ where: { id: supplierId }, data: { taxRegistrationNumber: number } });
    await tx.auditLog.create({ data: {
      actorUserId: actor.id, action: "SUPPLIER_TAX_REGISTRATION_CHANGED",
      entityType: "Supplier", entityId: supplierId,
      beforeData: { taxRegistrationNumber: supplier.taxRegistrationNumber },
      afterData: { taxRegistrationNumber: number }, metadata: { evidence: reason },
    } });
    return updated;
  });
}
