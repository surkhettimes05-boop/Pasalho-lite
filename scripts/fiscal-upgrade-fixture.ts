import { randomUUID } from "node:crypto";
import { PaymentMethod } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { adjustInventory } from "@/modules/inventory/inventory.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { installModernPricingMock } from "../tests/helpers/modern-pricing-mock";

const restorePricingMock = installModernPricingMock();
try {
  const user = await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() } });
  const actor = { id: user.id, name: user.name, email: user.email, role: user.role };
  const store = await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });
  const token = randomUUID().slice(0, 8);
  const product = await createProduct(actor, {
    sku: `UPGRADE-${token}`, barcode: "", name: `Upgrade product ${token}`,
    category: "Test", unit: "pcs", costPrice: "10.00", sellingPrice: "25.00",
    mrp: "25.00", warehouseMinStock: "0", storeMinStock: "0", active: true,
  });
  await adjustInventory(actor, {
    productId: product.id, locationId: store.id, direction: "IN", quantity: "2",
    reason: "Disposable fiscal upgrade fixture", idempotencyKey: `fiscal-upgrade-stock-${token}`,
  });
  const result = await finalizeSale(actor, {
    idempotencyKey: `fiscal-upgrade-sale-${token}`,
    paymentMethod: PaymentMethod.CASH,
    items: [{ productId: product.id, quantity: "1" }],
  });
  console.log(`Upgrade fixture sale ${result.sale.id} with total ${result.sale.total.toFixed(2)}.`);
} finally {
  restorePricingMock();
  await prisma.$disconnect();
}
