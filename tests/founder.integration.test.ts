import { expect, it } from "vitest";
import { randomUUID, randomInt } from "node:crypto";
import { prisma } from "@/lib/db";
import { Prisma, Role } from "@/generated/prisma/client";
import { enrollLiteMember } from "@/modules/membership/membership.service";
import {
  recordCreatorEarn,
  recordCreatorReversal,
} from "@/modules/creator-commission/commission.service";
import { anniversary } from "@/modules/membership/founder";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { adjustInventory } from "@/modules/inventory/inventory.service";
import { founderPass } from "./helpers/founder";

it("checks signed identity, registration bounds, refunds after expiry and manual links", async () => {
  const owner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL! },
  });
  const actor = { ...owner, role: Role.OWNER_ADMIN };
  const creator = await prisma.creator.create({
    data: { code: "FC" + randomUUID().slice(0, 8).toUpperCase(), name: "Test" },
  });
  const make = () =>
    prisma.customer.create({
      data: {
        phoneNormalized: "+97798" + randomInt(10000000, 99999999),
        phoneDisplay: "test",
      },
    });
  const member = await make(),
    other = await make();
  const start = new Date(Date.now() - 5000);
  const pass = await founderPass(member.id, creator.code, start.getTime());
  const input = {
    customerId: member.id,
    tier: "FOUNDING_1000",
    creatorCode: null,
    phoneVerified: true,
    verificationMethod: "IN_PERSON",
    verificationNote: "test",
    founderPass: pass,
  };
  await expect(
    enrollLiteMember(actor, { ...input, customerId: other.id }),
  ).rejects.toMatchObject({ code: "INVALID_FOUNDER_PASS" });
  await expect(
    enrollLiteMember(actor, {
      ...input,
      founderPass: pass.replace(creator.code, "OTHER"),
    }),
  ).rejects.toMatchObject({ code: "INVALID_FOUNDER_PASS" });
  await expect(
    enrollLiteMember(actor, { ...input, tier: "REGISTERED_MEMBER" }),
  ).rejects.toMatchObject({ code: "FOUNDER_PASS_ONLY" });
  await enrollLiteMember(actor, input);
  await expect(enrollLiteMember(actor, input)).rejects.toMatchObject({
    code: "MEMBERSHIP_ALREADY_EXISTS",
  });
  const end = anniversary(start);
  const sale = {
    customerId: member.id,
    sourceType: "SALE" as const,
    sourceId: randomUUID(),
    eligibleSpend: new Prisma.Decimal("500.50"),
  };
  await prisma.$transaction(async (tx) => {
    const earn = (occurredAt: Date) =>
      recordCreatorEarn(tx, { ...sale, occurredAt });
    expect(await earn(new Date(+start - 1))).toBeNull();
    expect(await earn(end)).toBeNull();
    expect((await earn(start))?.amount.toFixed(2)).toBe("5.01");
    const refund = await recordCreatorReversal(tx, {
      originalSourceType: "SALE",
      originalSourceId: sale.sourceId,
      returnId: randomUUID(),
      refundedMerchandise: sale.eligibleSpend,
      occurredAt: new Date(+end + 1),
    });
    expect(refund?.amount.toFixed(2)).toBe("-5.01");
  });
});

it("credits only the referred founder on repeated cashier checkouts", async () => {
  const owner = await prisma.user.findUniqueOrThrow({where:{email:process.env.SEED_OWNER_EMAIL!}});
  const cashier = { ...owner, role: Role.CASHIER_STORE };
  const key = randomUUID().slice(0, 8);
  const creator = await prisma.creator.create({data:{code:"AUTO"+key.toUpperCase(),name:"Checkout test"}});
  const store = await prisma.location.findUniqueOrThrow({where:{code:"STORE_MAIN"}});
  const product = await createProduct(owner, {
    sku:"REF-"+key, barcode:"67"+randomInt(1000000000,9999999999),
    name:"Test rice", category:"Test", unit:"pcs", costPrice:"200.00",
    sellingPrice:"290.00", mrp:"300.00", warehouseMinStock:"0",storeMinStock:"0",active:true,
  });
  await adjustInventory(owner,{productId:product.id,locationId:store.id,direction:"IN",
    quantity:"4",reason:"Test founder signup and checkout",idempotencyKey:"stock-ref-"+key});
  for (const code of [creator.code, ""]) {
    const customer = await prisma.customer.create({data:{
      phoneNormalized:"+97798"+randomInt(10000000,99999999),phoneDisplay:"test",
    }});
    await enrollLiteMember(owner,{customerId:customer.id,tier:"FOUNDING_1000",creatorCode:null,
      founderPass:await founderPass(customer.id,code),phoneVerified:true,
      verificationMethod:"IN_PERSON",verificationNote:"Verified test customer"});
    const ledger = () => prisma.creatorCommissionEntry.findMany({where:{customerId:customer.id}});
    expect(await ledger()).toHaveLength(0);
    for(let n=1;n<=2;n++){
      const input={customerId:customer.id,idempotencyKey:"founder-"+customer.id+"-"+n,
        paymentMethod:"CASH" as const,items:[{productId:product.id,quantity:"1"}]};
      const {sale}=await finalizeSale(cashier,input);
      expect((await finalizeSale(cashier,input)).sale.id).toBe(sale.id);
      const entries=await ledger();
      expect(entries).toHaveLength(code ? n : 0);
      if(code) expect(entries.every(row=>row.creatorId===creator.id && row.amount.toFixed(2)==="2.90")).toBe(true);
    }
  }
});
