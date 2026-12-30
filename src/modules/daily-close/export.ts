import type { SessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/authorization";
import { Role } from "@/generated/prisma/client";
import { parseOperatingDate } from "@/lib/time";
import { prisma } from "@/lib/db";

export async function authorizeExport(actor:SessionUser,day:string) {
  assertRole(actor.role,[Role.OWNER_ADMIN]);
  return prisma.$transaction(async tx=>{
    const store=await tx.location.findUniqueOrThrow({where:{code:"STORE_MAIN"}});
    const rows=await tx.cashierShift.findMany({where:{storeId:store.id,day:parseOperatingDate(day)},
      orderBy:{startedAt:"asc"},select:{register:true,startedAt:true,endedAt:true,opening:true,expected:true,counted:true,approvedAt:true}});
    await tx.auditLog.create({data:{actorUserId:actor.id,action:"SHIFT_EXPORT",entityType:"Location",entityId:store.id,
      metadata:{day,count:rows.length}}});
    return rows;
  });
}
