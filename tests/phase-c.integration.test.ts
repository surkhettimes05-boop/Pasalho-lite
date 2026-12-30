import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { Role } from "@/generated/prisma/client";
import { changeShift } from "@/modules/daily-close/shifts";
import { closeOperatingDay, getDailyClosePreview } from "@/modules/daily-close/daily-close.service";
import { recordCashMovement } from "@/modules/cash/cash.service";
import { getNepalOperatingDateKey } from "@/lib/time";
import { authorizeExport } from "@/modules/daily-close/export";

it("carries a counted drawer once, enforces approval and reconciles both shifts", async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2025-02-03T06:00:00Z"));
  try {
    const day=getNepalOperatingDateKey();
    const owner=await prisma.user.findUniqueOrThrow({where:{email:process.env.SEED_OWNER_EMAIL}});
    const cashier=await prisma.user.create({data:{name:"Drawer test",email:randomUUID()+"@example.test",
      role:Role.CASHIER_STORE,active:true,passwordHash:owner.passwordHash}});
    const id=randomUUID();
    const start={action:"start",opening:"500",id};
    await expect(changeShift({...cashier,role:Role.WAREHOUSE_STAFF},start)).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
    await expect(authorizeExport(cashier,day)).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
    await changeShift(cashier,start);
    await changeShift(cashier,start);
    await expect(changeShift(owner,{...start,id:randomUUID()})).rejects.toMatchObject({code:"SHIFT_PENDING"});
    const expense={operatingDate:day,type:"EXPENSE" as const,amount:"100",category:"Test",reason:"Delivery",idempotencyKey:randomUUID()};
    await expect(recordCashMovement(owner,expense)).rejects.toMatchObject({code:"SHIFT_REQUIRED"});
    await recordCashMovement(cashier,expense);
    const count={id,action:"count",pieces:[0,0,3,1,0,0,0,0,0],reason:""};
    await expect(changeShift(cashier,count)).rejects.toMatchObject({code:"VARIANCE_NOTE_REQUIRED"});
    const first=await changeShift(cashier,{...count,reason:"Missing 50 under investigation"});
    expect(first.expected?.toNumber()).toBe(400);
    const close={operatingDate:day,actualCash:"350",notes:"Short 50",idempotencyKey:randomUUID()};
    await expect(closeOperatingDay(owner,close)).rejects.toMatchObject({code:"SHIFT_PENDING"});
    await expect(changeShift(cashier,{id,action:"approve"})).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
    await changeShift(owner,{id,action:"approve"});
    const second=randomUUID();
    await expect(changeShift(owner,{...start,id:second})).rejects.toMatchObject({code:"FLOAT_MISMATCH"});
    await changeShift(owner,{...start,id:second,opening:"350"});
    await changeShift(owner,{...count,id:second});
    await changeShift(owner,{id:second,action:"approve"});
    expect((await getDailyClosePreview(day)).snapshot.openingCash.toNumber()).toBe(500);
    expect((await closeOperatingDay(owner,close)).variance.toNumber()).toBe(-50);
    expect((await authorizeExport(owner,day)).length).toBe(2);
    await prisma.user.update({where:{id:cashier.id},data:{active:false}});
    await expect(changeShift(cashier,{...start,id:randomUUID()})).rejects.toMatchObject({code:"ROLE_CHANGED"});
  }finally{vi.useRealTimers();}
});
