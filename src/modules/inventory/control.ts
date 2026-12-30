import "server-only";
import { z } from "zod";
import { Prisma,Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessError } from "@/lib/business-error";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { assertOperatingDayOpen } from "@/modules/cash/cash.service";
import { parseOperatingDate,getNepalOperatingDateKey } from "@/lib/time";
import { recordPhysicalInventoryMovement } from "./inventory.service";

const id=z.string().uuid();
const qty=z.string().regex(/^\d{1,10}(\.\d{1,3})?$/);
const positive=qty.refine(v=>Number(v)>0);
const days=z.coerce.number().int().min(0).max(365);
const text=z.string().trim().max(80);
const stock={productId:id,lotId:id.optional()};
const cmd=z.discriminatedUnion("op",[
  z.object({op:z.literal("profile"),productId:id,brand:text,parentCategory:text,variantGroup:text,shelf:text,taxClass:text,reorderQty:qty,leadDays:days}),
  z.object({op:z.literal("pack"),productId:id,code:text.min(1).toUpperCase(),label:text.min(1),units:positive}),
  z.object({op:z.literal("terms"),supplierId:id,termDays:days}),
  z.object({op:z.literal("order"),id,productId:id,supplierId:id,quantity:positive,unitCost:z.string().regex(/^\d{1,10}(\.\d{1,2})?$/)}),
  z.object({op:z.literal("closeOrder"),id}),
  z.object({op:z.literal("return"),id,itemId:id,lotId:id.optional(),quantity:positive,reference:text.min(1).toUpperCase()}),
  z.object({op:z.literal("start"),id,...stock,threshold:qty}),
  z.object({op:z.literal("count"),id,quantity:qty}),
  z.object({op:z.literal("recount"),id,quantity:qty}),
  z.object({op:z.literal("approve"),id,reason:z.enum(["COUNT","THEFT","DAMAGE","EXPIRY","FOUND"])}),
]);
function fail(message:string):never {throw new BusinessError("CONTROL_ERROR",message);}
const D=Prisma.Decimal;
export async function control(actor:SessionUser,input:unknown){
  const c=cmd.parse(input);
  assertRole(actor.role,c.op==="count"||c.op==="recount"?[Role.WAREHOUSE_STAFF,Role.OWNER_ADMIN]:[Role.OWNER_ADMIN]);
  return prisma.$transaction(async tx=>{
    const store=await tx.location.findUniqueOrThrow({where:{code:"STORE_MAIN",active:true}});
    const locationId=store.id;
    const day=parseOperatingDate(getNepalOperatingDateKey());
    const log=async(entityId:string,extra:Record<string,string>={})=>{
      await tx.auditLog.create({data:{action:"STOCK_"+c.op.toUpperCase(),entityType:"StockControl",entityId,
        actorUserId:actor.id,afterData:{...c,...extra}}});
      return entityId;
    };
    if(c.op==="profile"){
      await tx.product.update({where:{id:c.productId},data:{brand:c.brand,parentCategory:c.parentCategory,variantGroup:c.variantGroup,
        shelf:c.shelf,taxClass:c.taxClass,reorderQty:c.reorderQty,leadDays:c.leadDays}});
      return log(c.productId);
    }
    if(c.op==="pack"){
      const taken=await tx.product.findFirst({where:{OR:[{sku:{equals:c.code,mode:"insensitive"}},{barcode:{equals:c.code,mode:"insensitive"}}]}});
      if(taken) fail("Barcode already belongs to a product.");
      await tx.packCode.create({data:{productId:c.productId,code:c.code,label:c.label,units:c.units}});
      return log(c.productId);
    }
    if(c.op==="terms"){
      await tx.supplier.update({where:{id:c.supplierId},data:{termDays:c.termDays}});
      return log(c.supplierId);
    }
    if(c.op==="order"){
      await tx.supplier.findUniqueOrThrow({where:{id:c.supplierId,active:true}});
      await tx.product.findUniqueOrThrow({where:{id:c.productId,active:true}});
      await tx.purchaseOrder.create({data:{id:c.id,supplierId:c.supplierId,productId:c.productId,quantity:c.quantity,unitCost:c.unitCost}});
      return log(c.id);
    }
    if(c.op==="closeOrder"){
      await tx.purchaseOrder.update({where:{id:c.id,closed:false},data:{closed:true}});
      return log(c.id);
    }
    if(c.op==="return"){
      const prior=await tx.supplierCredit.findUnique({where:{id:c.id}});
      if(prior){
        if(prior.itemId!==c.itemId || prior.actorId!==actor.id || prior.reference!==c.reference ||
          !prior.quantity.eq(c.quantity) || prior.lotId!==(c.lotId??null)) fail("Return request changed.");
        return prior.id;
      }
      await assertOperatingDayOpen(tx,locationId,day);
      const item=await tx.purchaseReceiptItem.findUniqueOrThrow({where:{id:c.itemId},include:{purchaseReceipt:true,product:true}});
      const receiptId=item.purchaseReceiptId;
      if(item.purchaseReceipt.status!=="POSTED" || !item.purchaseReceipt.supplierId) fail("A posted supplier receipt is required.");
      if(item.product.trackLots!==!!c.lotId) fail("Select the original receipt lot.");
      if(c.lotId){
        const lot=await tx.stockLot.findUniqueOrThrow({where:{id:c.lotId}});
        const origin=await tx.inventoryMovement.findUniqueOrThrow({where:{id:lot.movementId}});
        if(origin.referenceId!==receiptId || origin.type!=="PURCHASE_RECEIPT") fail("Lot not received on this invoice.");
      }
      const credits=await tx.supplierCredit.aggregate({where:{itemId:item.id},_sum:{quantity:true,amount:true}});
      const total=item.quantity.add(item.freeQuantity);
      const returned=new D(c.quantity).add(credits._sum.quantity??0);
      if(returned.gt(total)) fail("Return exceeds delivered units.");
      const amount=item.lineTotal.sub(item.freightShare).mul(returned).div(total).toDecimalPlaces(2).sub(credits._sum.amount??0);
      await tx.supplierCredit.create({data:{id:c.id,itemId:item.id,receiptId,actorId:actor.id,lotId:c.lotId,
        quantity:c.quantity,reference:c.reference,amount}});
      await recordPhysicalInventoryMovement(tx,{productId:item.productId,locationId,type:"ADJUSTMENT_OUT",quantityDelta:new D(c.quantity).neg(),
        selectedLot:c.lotId,referenceType:"SUPPLIER_RETURN",referenceId:c.id,idempotencyKey:"supplier-return:"+c.id,
        reason:"Supplier return "+c.reference,actorUserId:actor.id});
      return log(c.id,{credit:amount.toFixed(2)});
    }
    if(c.op==="start"){
      const product=await tx.product.findUniqueOrThrow({where:{id:c.productId,active:true}});
      if(product.trackLots!==!!c.lotId) fail("Select a lot for tracked items only.");
      const key={locationId,productId:product.id};
      const baseline=c.lotId?(await tx.stockLot.findFirstOrThrow({where:{...key,id:c.lotId}})).remaining:
        (await tx.stockBalance.findUnique({where:{productId_locationId:key}}))?.onHand??new D(0);
      await tx.stockCount.create({data:{...key,id:c.id,lotId:c.lotId,threshold:c.threshold,baseline}});
      return log(c.id);
    }
    const row=await tx.stockCount.findUniqueOrThrow({where:{id:c.id,locationId}});
    if(row.approvedAt) fail("Count already posted.");
    const needRecount=row.counted && row.counted.sub(row.baseline).abs().gt(row.threshold);
    if(c.op==="count" || c.op==="recount"){
      if(c.op==="count"?row.counted!==null:!needRecount||row.recount!==null) fail("Check the counting stage.");
      await tx.stockCount.update({where:{id:c.id},data:c.op==="count"?{counted:c.quantity,countedBy:actor.id}:{recount:c.quantity}});
      return log(c.id);
    }
    if(!row.counted || (needRecount && !row.recount)) fail("Complete the count and required recount first.");
    await assertOperatingDayOpen(tx,locationId,day);
    const delta=(row.recount??row.counted).sub(row.baseline);
    const productId=row.productId;
    const balance=await tx.stockBalance.findUnique({where:{productId_locationId:{locationId,productId}}});
    const product=await tx.product.findUniqueOrThrow({where:{id:productId}});
    if(product.trackLots!==!!row.lotId) fail("Tracking changed since cutoff.");
    const current=row.lotId?(await tx.stockLot.findUniqueOrThrow({where:{id:row.lotId}})).remaining:balance?.onHand??new D(0);
    if(delta.gte(0) && ["DAMAGE","THEFT","EXPIRY"].includes(c.reason) || delta.lt(0) && c.reason==="FOUND") fail("Reason does not match variance.");
    if(!delta.isZero()) await recordPhysicalInventoryMovement(tx,{productId,locationId,type:delta.lt(0)?"ADJUSTMENT_OUT":"ADJUSTMENT_IN",
      selectedLot:row.lotId,incomingUnitCost:balance?.averageUnitCost,quantityDelta:delta,referenceType:"STOCK_COUNT",
      referenceId:row.id,idempotencyKey:"count:"+row.id,reason:c.reason,actorUserId:actor.id});
    await tx.stockCount.update({where:{id:c.id},data:{approvedBy:actor.id,approvedAt:new Date(),reason:c.reason}});
    return log(c.id,{delta:delta.toString(),movementSinceCutoff:current.sub(row.baseline).toString(),closing:current.add(delta).toString()});
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
