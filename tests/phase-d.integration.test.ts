import {it,expect,beforeAll} from "vitest";
import { randomUUID as uuid } from "node:crypto";
import { prisma } from "@/lib/db";
import type {SessionUser} from "@/lib/auth/session";
import { createProduct } from "@/modules/products/product.service";
import { createSupplier } from "@/modules/receiving/supplier.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { settleReceipt } from "@/modules/receiving/payable";
import { control } from "@/modules/inventory/control";
import { reorder,statement,traceLots } from "@/modules/inventory/planning";
import { finalizeSale,getPosCatalog } from "@/modules/pos/pos.service";
import { createPosProductSearchIndex } from "@/modules/pos/product-search";
let owner:SessionUser, supplierId:string,productId:string,other:string;
const sku="D-"+uuid().slice(0,8).toUpperCase();
const orderId=uuid();
const lots=[{code:"A",expiresOn:"2035-01-01",quantity:"6"},{code:"B",expiresOn:"2034-01-01",quantity:"4"}];
const receiptKey=uuid();
const invoice=()=>({supplierId,notes:"",supplierReference:sku,idempotencyKey:receiptKey,useTerms:true,
  freight:"10",items:[{productId,quantity:"9",freeQuantity:"1",unitCost:"10",discount:"10",orderId,lots},
  {productId:other,quantity:"2",unitCost:"10"}]});
beforeAll(async()=>{
  owner=await prisma.user.findUniqueOrThrow({where:{email:process.env.SEED_OWNER_EMAIL}});
  supplierId=(await createSupplier(owner,{name:sku,phone:"",notes:""})).id;
  const item={sku,name:sku,unit:"pcs",barcode:"",category:"Test",sellingPrice:"20",costPrice:"10",mrp:"30",active:true,warehouseMinStock:"0",storeMinStock:"20"};
  productId=(await createProduct(owner,item)).id;
  other=(await createProduct(owner,{...item,sku:sku+"B"})).id;
});
it("links partial orders, rejects excess, spreads freight and enforces invoice uniqueness",async()=>{
  await control(owner,{op:"terms",supplierId,termDays:30});
  await control(owner,{op:"order",id:orderId,productId,supplierId,quantity:"15",unitCost:"10"});
  const r=await postPurchaseReceipt(owner,invoice());
  expect((await postPurchaseReceipt(owner,invoice())).id).toBe(r.id);
  expect(r.items.find(i=>i.productId===productId)?.lineTotal.toString()).toBe("88");
  expect(r.items.find(i=>i.productId===other)?.lineTotal.toString()).toBe("22");
  expect(r.dueOn).toBeTruthy();
  const [plan]=await reorder(owner.role,sku);
  expect([plan.available.toNumber(),plan.pending.toNumber(),plan.buy.toNumber()]).toEqual([10,6,4]);
  await expect(postPurchaseReceipt(owner,{...invoice(),idempotencyKey:uuid(),supplierReference:sku.toLowerCase()})).rejects.toMatchObject({code:"DUPLICATE_INVOICE"});
  await expect(postPurchaseReceipt(owner,{...invoice(),idempotencyKey:uuid(),supplierReference:uuid()})).rejects.toMatchObject({code:"PO_MISMATCH"});
  expect((await prisma.purchaseOrder.findUniqueOrThrow({where:{id:orderId}})).received.toNumber()).toBe(9);
});
it("uses the first eligible lot, preserves concurrent sales and requires recount and approval",async()=>{
  const lot=await prisma.stockLot.findFirstOrThrow({where:{productId,code:"B"}});
  const id=uuid();
  await control(owner,{op:"start",id,productId,lotId:lot.id,threshold:"0"});
  await finalizeSale(owner,{items:[{productId,quantity:"1"}],paymentMethod:"CASH",idempotencyKey:uuid()});
  const current=async()=> (await prisma.stockLot.findUniqueOrThrow({where:{id:lot.id}})).remaining.toNumber();
  expect(await current()).toBe(3);
  await control(owner,{op:"count",id,quantity:"3"});
  const approval={op:"approve",id,reason:"DAMAGE"};
  await expect(control(owner,approval)).rejects.toThrow(/recount/);
  await control(owner,{op:"recount",id,quantity:"3"});
  await expect(control({...owner,role:"WAREHOUSE_STAFF"},approval)).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
  await control(owner,approval);
  expect(await current()).toBe(2);
  const trace=await traceLots(owner.role,productId);
  expect(trace.find(r=>r.kind==="SALE")?.code).toBe("B");
  expect(trace.find(r=>r.kind==="SALE")?.original?.toNumber()).toBe(4);
  await expect(control(owner,approval)).rejects.toThrow(/already posted/);
});
it("credits the selected receipt lot once, excludes freight and limits settlement",async()=>{
  const r=await postPurchaseReceipt(owner,invoice());
  const lot=await prisma.stockLot.findFirstOrThrow({where:{productId,code:"A"}});
  const credit={op:"return",id:uuid(),reference:"CN-"+sku,quantity:"2",lotId:lot.id,itemId:r.items.find(i=>i.productId===productId)!.id};
  await control(owner,credit);
  await control(owner,credit);
  expect((await prisma.stockLot.findUniqueOrThrow({where:{id:lot.id}})).remaining.toNumber()).toBe(4);
  const [bill]=await statement(owner.role,supplierId);
  expect(bill.credit.toNumber()).toBe(16);
  expect(bill.balance.toNumber()).toBe(94);
  const cmd={receiptId:r.id,reference:"BANK-"+sku,idempotencyKey:uuid(),method:"BANK"};
  await expect(settleReceipt(owner,{...cmd,amount:"95"})).rejects.toMatchObject({code:"OVERPAYMENT"});
  await settleReceipt(owner,{...cmd,amount:"94"});
  expect((await statement(owner.role,supplierId))[0].balance.toNumber()).toBe(0);
});
it("maps alternate pack barcodes to the stock SKU and prevents collisions",async()=>{
  const pack={op:"pack",productId,code:"PACK"+sku,units:"6",label:"box"};
  await control(owner,pack);
  const scan=createPosProductSearchIndex(await getPosCatalog()).findExact(pack.code);
  expect(scan?.id).toBe(productId);
  expect(scan?.packs[0].units).toBe("6");
  await expect(control(owner,{...pack,code:sku})).rejects.toThrow(/already/);
});
it("rejects incomplete lot allocations, then closes the order on the final delivery",async()=>{
  const next={supplierId,notes:"",supplierReference:uuid(),verifiedInvoice:true,idempotencyKey:uuid(),
    items:[{productId,quantity:"6",unitCost:"10",orderId,lots:[lots[1]]}]};
  await expect(postPurchaseReceipt(owner,next)).rejects.toMatchObject({code:"LOT_REQUIRED"});
  const done=await postPurchaseReceipt(owner,{...next,items:[{...next.items[0],lots:[lots[0]]}]});
  expect((await prisma.purchaseOrder.findUniqueOrThrow({where:{id:orderId}})).closed).toBe(true);
  expect(done.items[0].quantity.toNumber()).toBe(6);
});
