import { z } from "zod";
import { Prisma, Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { BusinessError } from "@/lib/business-error";
import { getNepalOperatingDateKey, parseOperatingDate } from "@/lib/time";
import { assertOperatingDayOpen } from "@/modules/cash/cash.service";
import { calculateSnapshot } from "./daily-close.service";

export const units = [1000,500,100,50,20,10,5,2,1];
const id = z.string().uuid();
const command = z.discriminatedUnion("action", [
  z.object({action:z.literal("start"), id, day:z.string().optional(), opening:z.string().regex(/^\d{1,10}(\.\d{1,2})?$/)}),
  z.object({action:z.literal("count"), id, pieces:z.array(z.number().int().min(0).max(999999)).length(9), reason:z.string().trim().max(500)}),
  z.object({action:z.literal("approve"), id}),
]);

export async function changeShift(actor:SessionUser, input:unknown) {
  const c = command.parse(input);
  assertRole(actor.role,c.action==="approve" ? [Role.OWNER_ADMIN] : [Role.OWNER_ADMIN,Role.CASHIER_STORE]);
  return prisma.$transaction(async tx=>{
    const user=await tx.user.findUniqueOrThrow({where:{id:actor.id}});
    if(!user.active || user.role!==actor.role) throw new BusinessError("ROLE_CHANGED","Sign in again.");
    const store=await tx.location.findFirstOrThrow({where:{code:"STORE_MAIN",active:true}});
    const storeId=store.id;
    const existing=await tx.cashierShift.findUnique({where:{id:c.id}});
    const key=getNepalOperatingDateKey();
    const now=new Date();
    let row;
    if(c.action==="start"){
      const opening=new Prisma.Decimal(c.opening);
      if(existing){
        if(existing.cashierId===actor.id && existing.opening.eq(opening)) return existing;
        throw new BusinessError("IDEMPOTENCY_CONFLICT","Shift details changed.");
      }
      const target=c.day ?? key;
      if(target>key || (target!==key && actor.role!==Role.OWNER_ADMIN))
        throw new BusinessError("SHIFT_REQUIRED","Only the owner can reconcile a past day.");
      const day=parseOperatingDate(target);
      await assertOperatingDayOpen(tx,storeId,day);
      if(await tx.cashierShift.findFirst({where:{storeId,approvedAt:null}}))
        throw new BusinessError("SHIFT_PENDING","Count and approve the last shift first.");
      const last=await tx.cashierShift.findFirst({where:{storeId,day},orderBy:{startedAt:"desc"}});
      const snapshot=await calculateSnapshot(tx,target,storeId);
      let baseline=snapshot.expectedCash;
      if(last){
        if(!last.counted?.eq(opening)) throw new BusinessError("FLOAT_MISMATCH","Match the previous handover.");
        baseline=last.baseline.add(last.expected!).sub(last.opening);
      }else{
        const movement=await tx.cashMovement.findFirst({where:{storeLocationId:storeId,operatingDate:day,type:"OPENING_CASH"}});
        if(!movement && opening.gt(0) && baseline.isZero()){
          await tx.cashMovement.create({data:{storeLocationId:storeId,operatingDate:day,type:"OPENING_CASH",
            effect:"IN",amount:opening,category:"Opening float",reason:"Register 01",userId:actor.id,
            idempotencyKey:"shift-float:"+c.id}});
          baseline=baseline.add(opening);
        }
        if(!baseline.eq(opening)) throw new BusinessError("FLOAT_MISMATCH","Reconcile existing drawer activity before starting.");
      }
      row=await tx.cashierShift.create({data:{id:c.id,storeId,register:"01",day,cashierId:actor.id,opening,baseline}});
    }else{
      if(!existing || existing.storeId!==storeId) throw new BusinessError("SHIFT_UNKNOWN","Unknown shift.");
      await assertOperatingDayOpen(tx,storeId,existing.day);
      if(c.action==="count"){
        if(existing.cashierId!==actor.id && actor.role!==Role.OWNER_ADMIN)
          throw new BusinessError("WRONG_CASHIER","Only the assigned cashier or supervisor may count.");
        if(existing.endedAt) throw new BusinessError("SHIFT_COUNTED","Already counted.");
        const counted=new Prisma.Decimal(c.pieces.reduce((sum,n,i)=>sum+n*units[i],0));
        const dayKey=existing.day.toISOString().slice(0,10);
        const snapshot=await calculateSnapshot(tx,dayKey,storeId);
        const expected=existing.opening.add(snapshot.expectedCash).sub(existing.baseline);
        if((!counted.eq(expected)||actor.id!==existing.cashierId) && c.reason.length<3)
          throw new BusinessError("VARIANCE_NOTE_REQUIRED","Explain the difference or supervisor count.");
        row=await tx.cashierShift.update({where:{id:c.id},data:{counted,expected,endedAt:now,pieces:c.pieces,reason:c.reason||null}});
      }else{
        if(!existing.endedAt || existing.approvedAt) throw new BusinessError("SHIFT_PENDING","Select an unapproved count.");
        row=await tx.cashierShift.update({where:{id:c.id},data:{approvedAt:now,approvedBy:actor.id}});
      }
    }
    await tx.auditLog.create({data:{actorUserId:actor.id,action:"SHIFT_"+c.action.toUpperCase(),
      entityType:"CashierShift",entityId:row.id,afterData:JSON.parse(JSON.stringify(row))}});
    return row;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
