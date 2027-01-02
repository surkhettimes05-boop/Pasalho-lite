import { env } from "@/lib/env";
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { Role } from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { normalizeCustomerPhone } from "@/modules/customers/customer.service";
import { z } from "zod";

const digest = (s:string) => createHash("sha256").update(s).digest("hex");
const form = z.object({
  story:z.boolean().default(false),action:z.enum(["issue","revoke"]),
  name:z.string().trim().min(2).max(95),
  phone:z.string().trim().regex(/^(?:\+977)?9[6-9][0-9]{8}$/),
  number:z.string().regex(/^\d{4}$/).transform(Number).pipe(z.number().int().min(1).max(1000))
}).strict();
export async function manageCard(actor:SessionUser, raw:unknown) {
  assertRole(actor.role,[Role.OWNER_ADMIN]);
  const data=form.parse(raw);
  const phone=normalizeCustomerPhone(data.phone);
  return prisma.$transaction(async tx=>{
    const rows=await tx.$queryRaw<Array<{id:string,name:string}>>`
      SELECT id,name FROM "Customer" WHERE "foundingSlot"=${data.number}::integer
        AND active AND "membershipTier"='FOUNDING_1000' AND "membershipStatus"='ACTIVE'
        AND "membershipNumber" IS NOT NULL AND "phoneVerifiedAt" IS NOT NULL
        AND "phoneNormalized"=${phone} AND name=${data.name}
        FOR UPDATE`;
    if(rows.length!==1) throw Error("Unverified assignment");
    const customer=rows[0];
    let token="";
    if(data.action==="issue"){
      token=(data.story?"PS1_":"PH1_")+randomBytes(32).toString("base64url");
      const count=await tx.$executeRaw`INSERT INTO "FounderCardKey" ("customerId","tokenHash")
        VALUES (${customer.id},${digest(token)}) ON CONFLICT DO NOTHING`;
      if(count!==1)throw Error("Duplicate");
    }else{
      const count=await tx.$executeRaw`DELETE FROM "FounderCardKey" WHERE "customerId"=${customer.id}`;
      if(count!==1)throw Error("No key");
    }
    await tx.auditLog.create({data:{actorUserId:actor.id,entityId:customer.id,entityType:"Customer",
      action:data.action==="issue"?"FOUNDER_CARD_ISSUED":"FOUNDER_CARD_REVOKED",afterData:{slot:data.number,storyConsent:data.story && data.action==="issue"}}});
    return {name:customer.name,number:String(data.number).padStart(4,"0"),story:data.story,token:data.story && token ? new URL("/founder-story/"+token,env.APP_URL).href : token};
  });
}
export async function scanCard(actor:SessionUser,code:string){
  assertRole(actor.role,[Role.OWNER_ADMIN,Role.CASHIER_STORE]);
  if(!/^PH1_[A-Za-z0-9_-]{43}$/.test(code))return null;
  const rows=await prisma.$queryRaw<Array<{id:string}>>`
    SELECT c.id FROM "FounderCardKey" k JOIN "Customer" c ON c.id=k."customerId"
    WHERE k."tokenHash"=${digest(code)} AND c."foundingSlot" IS NOT NULL AND c.active
    AND c."phoneVerifiedAt" IS NOT NULL AND c."membershipNumber" IS NOT NULL
    AND c."membershipTier"='FOUNDING_1000' AND c."membershipStatus"='ACTIVE'`;
  if(rows.length!==1)return null;
  return prisma.customer.findUnique({where:{id:rows[0].id},include:{loyaltyAccount:true}});
}

export async function lookupStory(code:string){
  if(!/^PS1_[A-Za-z0-9_-]{43}$/.test(code))return null;
  const rows=await prisma.$queryRaw<Array<{name:string,slot:number}>>`
    SELECT c.name,c."foundingSlot" AS slot FROM "FounderCardKey" k JOIN "Customer" c ON c.id=k."customerId"
    WHERE k."tokenHash"=${digest(code)} AND c."foundingSlot" IS NOT NULL AND c.active
    AND c."phoneVerifiedAt" IS NOT NULL AND c."membershipNumber" IS NOT NULL
    AND c."membershipTier"='FOUNDING_1000' AND c."membershipStatus"='ACTIVE'`;
  if(rows.length!==1)return null;
  return {name:rows[0].name.trim().split(/\s+/)[0],number:String(rows[0].slot).padStart(4,"0")};
}
