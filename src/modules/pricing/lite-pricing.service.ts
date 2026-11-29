import "server-only";
import { Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";

// D-026: isolated test pilot provisioning only. Production offline pricing
// is fetched from Modern Trade in pricing.service.ts.
export async function getLiteRegularPriceCatalog(actor: SessionUser) {
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const store = await prisma.location.findFirst({
    where: { code: "STORE_MAIN", type: "STORE", active: true },
  });
  if (!store) {
    throw new BusinessError("STORE_NOT_FOUND", "The V1 store is not available.");
  }
  const products = await prisma.product.findMany({
    where: { active: true },
    orderBy: { sku: "asc" },
    select: { id: true, sku: true, sellingPrice: true },
  });
  return {
    storeReference: store.id,
    currency: "NPR" as const,
    products: products.map((product) => ({
      productReference: product.id,
      sku: product.sku,
      active: true,
      regularUnitPrice: product.sellingPrice.toFixed(2),
      currency: "NPR",
      memberPricingEligible: false,
      ineligibilityReasons: ["LITE_TEST_PILOT_PRICE_ONLY"],
    })),
  };
}
