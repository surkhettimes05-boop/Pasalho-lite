import { contentionDelay, rolledBackForContention } from "@/lib/write-conflict";
import "server-only";
import { z } from "zod";
import { Prisma, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessError } from "@/lib/business-error";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { getNepalOperatingDateKey, parseOperatingDate } from "@/lib/time";
import { assertOperatingDayOpen } from "@/modules/cash/cash.service";

const settlement = z.object({
  receiptId:z.string().uuid(), reference:z.string().trim().min(3).max(100).toUpperCase(),
  amount:z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/),
  method:z.enum(["CASH","BANK"]), idempotencyKey:z.string().uuid(),
});

export async function settleReceipt(actor: SessionUser, input: unknown) {
  assertRole(actor.role,[Role.OWNER_ADMIN]);
  const command=settlement.parse(input);
  const amount=new Prisma.Decimal(command.amount);
  if (!amount.isPositive() || amount.isZero()) throw new BusinessError("PAYMENT_INVALID","Positive amount required.");
  for(let attempt=0;;attempt++) {
    try {
      return await prisma.$transaction(async tx=>{
        const existing=await tx.supplierSettlement.findUnique({where:{idempotencyKey:command.idempotencyKey}});
        if(existing) {
          if(existing.receiptId!==command.receiptId || existing.reference!==command.reference ||
             !existing.amount.eq(amount) || existing.method!==command.method || existing.actorId!==actor.id) {
            throw new BusinessError("IDEMPOTENCY_CONFLICT","Payment request changed.");
          }
          return existing;
        }
        const receipt=await tx.purchaseReceipt.findUniqueOrThrow({
          where:{id:command.receiptId},include:{items:true},
        });
        if(!receipt.dueOn || !receipt.supplierId || receipt.status!=="POSTED") {
          throw new BusinessError("NOT_CREDIT","Payment requires a posted credit receipt.");
        }
        const total=receipt.items.reduce((sum,i)=>sum.add(i.lineTotal),new Prisma.Decimal(0));
        const paid=await tx.supplierSettlement.aggregate({where:{receiptId:receipt.id},_sum:{amount:true}});
        const credits=await tx.supplierCredit.aggregate({where:{receiptId:receipt.id},_sum:{amount:true}});
        if(amount.add(paid._sum.amount ?? 0).add(credits._sum.amount??0).gt(total)) {
          throw new BusinessError("OVERPAYMENT","Amount exceeds remaining payable.");
        }
        const store=await tx.location.findUniqueOrThrow({where:{code:"STORE_MAIN"}});
        const now=new Date();
        const operatingDate=parseOperatingDate(getNepalOperatingDateKey(now));
        await assertOperatingDayOpen(tx,store.id,operatingDate);
        if(command.method==="CASH") {
          const drawer=await tx.cashierShift.findFirst({where:{storeId:store.id,day:operatingDate,endedAt:null}});
          if(!drawer && (process.env.APP_ENV==="production" || process.env.REQUIRE_CASHIER_SHIFT==="true" ||
            await tx.cashierShift.findFirst({where:{storeId:store.id,day:operatingDate}})))
            throw new BusinessError("SHIFT_REQUIRED","Open the drawer before a cash payout.");
        }
        const entry=await tx.supplierSettlement.create({data:{...command,amount,actorId:actor.id,createdAt:now}});
        if(command.method==="CASH") {
          await tx.cashMovement.create({data:{storeLocationId:store.id,operatingDate,type:"CASH_PAYOUT",effect:"OUT",
            amount,category:"Supplier settlement",reason:"Supplier payment "+receipt.receiptNumber,
            referenceType:"SUPPLIER_SETTLEMENT",referenceId:entry.id,userId:actor.id,idempotencyKey:"supplier:"+entry.id}});
        }
        await tx.auditLog.create({data:{actorUserId:actor.id,action:"SUPPLIER_PAYMENT_RECORDED",
          entityType:"SupplierSettlement",entityId:entry.id,afterData:{...command,amount:amount.toFixed(2)}}});
        return entry;
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    } catch(error) {
      if (attempt < 4 && rolledBackForContention(error)) {
        await contentionDelay(attempt);
        continue;
      }
      if (attempt < 2 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      throw error;
    }
  }
}

export async function outstanding(role:Role) {
  assertRole(role,[Role.OWNER_ADMIN]);
  return prisma.$queryRaw<{id:string; name:string; invoice:string; due:string; balance:Prisma.Decimal}[]>`
    WITH accounts AS (
      SELECT r.id, s.name, r."supplierReference" AS invoice, r."dueOn" AS due,
        (SELECT sum(i."lineTotal") FROM "PurchaseReceiptItem" i WHERE i."purchaseReceiptId"=r.id)
        - coalesce((SELECT sum(c.amount) FROM "SupplierCredit" c WHERE c."receiptId"=r.id),0)
        - coalesce((SELECT sum(p.amount) FROM "SupplierSettlement" p WHERE p."receiptId"=r.id),0) AS balance
      FROM "PurchaseReceipt" r JOIN "Supplier" s ON r."supplierId"=s.id
      WHERE r."dueOn" IS NOT NULL AND r.status='POSTED'
    ) SELECT id,name,invoice,due::text,balance FROM accounts WHERE balance>0 ORDER BY due,id`;
}
