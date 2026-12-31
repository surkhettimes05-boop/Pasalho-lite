import assert from "node:assert/strict";
import {prisma} from "../src/lib/db.ts";
import {getDashboardReport} from "../src/modules/reports/report.service.ts";
const target=new URL(process.env.DATABASE_URL);
assert(process.env.APP_ENV==="staging" && process.env.PASALHO_DEMO==="sandbox-only" &&
 target.hostname==="127.0.0.1" && target.pathname==="/pasalho_sandbox");
try {
 const start=performance.now();
 const views=await Promise.all(["OWNER_ADMIN","CASHIER_STORE","CASHIER_STORE"].map(role=>getDashboardReport(role)));
 for (const view of views) {
   assert(view.storeStockValue.gt(0));
   assert(view.posSalesValue.eq(view.cashCollected));
   assert(view.expectedCash.eq(view.cashCollected));
   assert(view.storeStockValue.eq(views[0].storeStockValue));
 }
 console.log("PASS concurrent dashboard reads: owner and two cashiers in",Math.ceil(performance.now()-start),"ms");
} finally {await prisma.$disconnect()}
