import assert from "node:assert/strict";
import { prisma } from "../src/lib/db";
import { Role, PaymentMethod } from "../src/generated/prisma/client";
import { getDashboardReport } from "../src/modules/reports/report.service";
import { getNepalOperatingDateKey } from "../src/lib/time";
import { finalizeSale } from "../src/modules/pos/pos.service";

const target = new URL(process.env.DATABASE_URL!);
assert(process.env.APP_ENV === "test" && ["127.0.0.1","localhost"].includes(target.hostname)
  && /^\/pasalho_restore_[a-f0-9]{10}$/.test(target.pathname), "Use a disposable restored database");
try {
  const owner = await prisma.user.findUniqueOrThrow({where:{email:process.env.SEED_OWNER_EMAIL}});
  const original = await prisma.sale.findFirstOrThrow({
    where:{idempotencyKey:{startsWith:"e2e-pos-"},NOT:{idempotencyKey:{startsWith:"e2e-pos-qr-"}}}, orderBy:{finalizedAt:"desc"}, include:{items:true},
  });
  const view = await getDashboardReport(Role.OWNER_ADMIN, getNepalOperatingDateKey(original.finalizedAt));
  assert(view.activeDailyClose);
  assert(view.expectedCash.eq(1900));
  const count = await prisma.sale.count();
  const receipt = await finalizeSale(owner,{
    idempotencyKey:original.idempotencyKey, customerId:original.customerId,
    paymentMethod:PaymentMethod.CASH,
    items:original.items.map(item=>({productId:item.productId,quantity:item.quantity.toString()})),
  });
  assert.equal(receipt.sale.id,original.id);
  assert.equal(await prisma.sale.count(),count);
  console.log("Restored dashboard, close and receipt replay verified");
} finally {
  await prisma.$disconnect();
}
