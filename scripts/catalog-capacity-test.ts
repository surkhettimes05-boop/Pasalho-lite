import "../tests/setup-env";
import { getDashboardReport } from "../src/modules/reports/report.service";
import { File } from "node:buffer";
import { setTimeout as wait } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { PaymentMethod, Role } from "../src/generated/prisma/client";
import type { SessionUser } from "../src/lib/auth/session";
import { prisma } from "../src/lib/db";
import { createPosProductSearchIndex } from "../src/modules/pos/product-search";
import { finalizeSale, getPosCatalog } from "../src/modules/pos/pos.service";
import { quotePosPricing } from "../src/modules/pricing/pricing.service";
import { commitBulkProductImport } from "../src/modules/products/bulk-import.service";
import { createSupplier } from "../src/modules/receiving/supplier.service";
import { postPurchaseReceipt } from "../src/modules/receiving/receipt.service";
import { installModernPricingMock } from "../tests/helpers/modern-pricing-mock";

const prefix = `CAP${Date.now().toString(36).toUpperCase()}`;
const importedCount = 3_000;
const extended = process.env.STORE_STRESS === "1";
const dbUrl = new URL(process.env.DATABASE_URL ?? "");
if (process.env.APP_ENV !== "test" || !["127.0.0.1", "localhost"].includes(dbUrl.hostname) ||
    !/^\/pasalho_isolated_[0-9a-f]{10}$/.test(dbUrl.pathname)) throw new Error("Requires a disposable test database.");
const totalStressCount = extended ? 20_000 : 10_000;
const generatedCount = totalStressCount - importedCount;
const header = "SKU,Barcode,Product Name,Category,Unit,Cost Price,Selling Price,MRP,Warehouse Minimum,Store Minimum,Active";
const actorRecord = await prisma.user.findUniqueOrThrow({
  where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
});
const owner: SessionUser = { ...actorRecord, role: Role.OWNER_ADMIN };
const cashier: SessionUser = { ...owner, role: Role.CASHIER_STORE };
const restorePricingMock = installModernPricingMock();

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function percentile(values: number[], percent: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil((percent / 100) * sorted.length) - 1].toFixed(3));
}

try {
  const importedRows = Array.from({ length: importedCount }, (_, index) => {
    const sequence = String(index + 1).padStart(5, "0");
    const price = 25 + (index % 975);
    return `${prefix}-IMP-${sequence},${prefix}${sequence},Grocery Shelf Product ${sequence},Grocery,each,${(price * 0.7).toFixed(2)},${price.toFixed(2)},${(price * 1.1).toFixed(2)},0,0,true`;
  });
  const csv = new File([[header, ...importedRows].join("\n")], `${prefix.toLowerCase()}-catalog.csv`, { type: "text/csv" }) as unknown as globalThis.File;
  const importStarted = performance.now();
  const imported = await commitBulkProductImport(owner, {
    file: csv,
    idempotencyKey: `${prefix}-IMPORT-3000`,
  });
  const importMs = performance.now() - importStarted;
  assert(imported.createdCount === importedCount, `Expected ${importedCount} imported products, received ${imported.createdCount}.`);

  for (let start = 0; start < generatedCount; start += 1_000) {
    const batch = Array.from({ length: Math.min(1_000, generatedCount - start) }, (_, offset) => {
      const index = importedCount + start + offset + 1;
      const sequence = String(index).padStart(5, "0");
      const price = 25 + (index % 975);
      return {
        sku: `${prefix}-GEN-${sequence}`,
        barcode: `${prefix}${sequence}`,
        name: `Grocery Shelf Product ${sequence}`,
        category: "Grocery",
        unit: "each",
        costPrice: (price * 0.7).toFixed(2),
        sellingPrice: price.toFixed(2),
        mrp: (price * 1.1).toFixed(2),
        warehouseMinStock: "0",
        storeMinStock: "0",
        active: true,
      };
    });
    await prisma.product.createMany({ data: batch });
  }

  if (extended) {
    // Synthetic historical volume. Real checkout and movement logic is exercised below.
    const location = await prisma.location.findUniqueOrThrow({ where: {code:"STORE_MAIN"} });
    const historical = await prisma.product.findUniqueOrThrow({where:{sku:prefix+"-IMP-00005"}});
    await prisma.$executeRaw`
      INSERT INTO "Sale" (id,"receiptNumber","storeLocationId",subtotal,total,"finalizedAt","finalizedByUserId","idempotencyKey","updatedAt")
      SELECT 'history-'||i, 'BENCH-'||i, ${location.id},30,30,now()-interval '100 days'+i*interval '1 minute',
        ${owner.id},'history-'||i,now() FROM generate_series(1,100000) i`;
    await prisma.$executeRaw`
      INSERT INTO "SaleItem" (id,"saleId","productId","skuSnapshot","productNameSnapshot",quantity,"unitPrice","lineTotal")
      SELECT id,id,${historical.id},${historical.sku},${historical.name},1,30,30 FROM "Sale"`;
    await prisma.$executeRaw`
      INSERT INTO "Payment" (id,"sourceType","sourceId",method,status,amount,"collectedAt","idempotencyKey","recordedByUserId","updatedAt")
      SELECT id,'SALE',id,'CASH','PAID',30,"finalizedAt",id,${owner.id},now() FROM "Sale"`;
    assert(await prisma.sale.count() === 100000,"Historical load failed.");
  }
  const catalogStarted = performance.now();
  const catalog = await getPosCatalog();
  const catalogLoadMs = performance.now() - catalogStarted;
  const stressProducts = catalog.filter((product) => product.sku.startsWith(`${prefix}-`));
  assert(stressProducts.length === totalStressCount, `Expected ${totalStressCount} products in the POS catalog, got ${stressProducts.length}.`);

  const indexStarted = performance.now();
  const searchIndex = createPosProductSearchIndex(stressProducts);
  const indexBuildMs = performance.now() - indexStarted;
  const barcodeQuery = `${prefix}03000`;
  const skuQuery = `${prefix}-IMP-03000`;
  const exactSamples: number[] = [];
  const textSamples: number[] = [];
  for (let i = 0; i < 100; i += 1) {
    let started = performance.now();
    const byBarcode = searchIndex.findExact(barcodeQuery);
    exactSamples.push(performance.now() - started);
    assert(byBarcode?.sku === skuQuery, "Exact barcode lookup returned the wrong SKU.");

    started = performance.now();
    const byText = searchIndex.search("grocery shelf product 03");
    textSamples.push(performance.now() - started);
    assert(byText.length > 0, "Product-name search returned no matches.");
  }

  const checkoutProduct = await prisma.product.findUniqueOrThrow({ where: { sku: `${prefix}-IMP-00001` } });
  const supplier = await createSupplier(owner, { name: `${prefix} test supplier`, phone: "", notes: "Disposable catalog stress fixture" });
  await postPurchaseReceipt(owner, {
    supplierId: supplier.id,
    supplierReference: `${prefix}-RECEIPT`,
    notes: "Disposable catalog stress checkout fixture",
    idempotencyKey: `${prefix}-RECEIPT-IDEMPOTENCY`,
    items: [{ productId: checkoutProduct.id, quantity: "3", unitCost: checkoutProduct.costPrice.toFixed(2) }],
  });
  const quote = await quotePosPricing(cashier, { customerId: null, items: [{ productId: checkoutProduct.id, quantity: "1" }] });
  const sale = await finalizeSale(cashier, {
    idempotencyKey: `${prefix}-CASH-SALE`,
    paymentMethod: PaymentMethod.CASH,
    customerId: null,
    signedQuoteToken: quote.signedQuoteToken,
    items: [{ productId: checkoutProduct.id, quantity: "1" }],
  });
  assert(sale.sale.items[0]?.skuSnapshot === checkoutProduct.sku, "Stress catalog checkout returned the wrong SKU.");

  const dashboardSamples: number[] = [];
  const samples: number[] = [];
  const stages: {rate:number; sales:number; elapsedMs:number; p95Ms:number}[]=[];
  if (extended) {
    // Rate is per lane. Zero minutes is a short CI burst, never a sustained-load pass.
    const minutes=Number(process.env.STORE_MINUTES??0);
    const peak=Number(process.env.STORE_PEAK_PER_MIN??6);
    assert(Number.isInteger(minutes)&&minutes>=0&&minutes<=120&&Number.isInteger(peak)&&peak>=1&&peak<=60,"Invalid duration or lane rate.");
    const rounds=minutes?minutes*peak*3:20;
    const products = await prisma.product.findMany({where:{sku:{in:["00002","00003","00004"].map(n=>prefix+"-IMP-"+n)}}});
    assert(products.length===3,"Need three counter fixtures.");
    await postPurchaseReceipt(owner,{supplierId:supplier.id,supplierReference:prefix+"-3",notes:"Parallel lanes",
      idempotencyKey:prefix+"-lanes",items:products.map(p=>({productId:p.id,quantity:String(rounds+1),unitCost:"10.00"}))});
    const lanes=await Promise.all(products.map((_,i)=>prisma.user.create({data:{
      name:"Load cashier "+i, email:prefix+i+"@example.invalid",role:Role.CASHIER_STORE,passwordHash:"disabled"
    }})));
    let round=0;
    for(const rate of minutes?[peak,peak*2]:[0]){
      const start=performance.now(), offset=samples.length;
      const count=minutes?minutes*rate:20;
      for(let i=0;i<count;i++,round++) {
      if(rate) await wait(Math.max(0,start+i*60000/rate-performance.now()));

      const dashboards = lanes.map(async lane => {
        const begin = performance.now();
        const view = await getDashboardReport(lane.role);
        dashboardSamples.push(performance.now()-begin);
        assert(view.lowStock.length===20 && view.lowStockCount>=totalStressCount-4, "Stock exceptions truncated");
        assert(view.posSalesValue.eq(view.cashCollected), "Inconsistent snapshot during checkout");
      });
      await Promise.all([...dashboards,...products.map(async(product,lane)=>{
        const started=performance.now();
        const input={idempotencyKey:prefix+"-lane-"+lane+"-"+round,paymentMethod:PaymentMethod.CASH,
          items:[{productId:product.id,quantity:"1"}]};
        const scan=performance.now();
        assert(searchIndex.findExact(product.barcode!)?.sku===product.sku,"Lane scan mismatch");
        exactSamples.push(performance.now()-scan);
        const receipt=await finalizeSale(lanes[lane],input);
        samples.push(performance.now()-started);
        assert((await finalizeSale(lanes[lane],input)).sale.id===receipt.sale.id,"Duplicate payment on retry");
      })]);
    }
      const elapsedMs=Math.ceil(performance.now()-start);
      const p95Ms=percentile(samples.slice(offset),95);
      stages.push({rate,sales:samples.length-offset,elapsedMs,p95Ms});
      assert(p95Ms<=2000,"Stage checkout p95 exceeded two seconds.");
      if(rate) {
        assert(elapsedMs<=minutes*60000,"Failed to sustain target rate.");
        await wait(minutes*60000-elapsedMs);
      }
    }
    const remaining=await prisma.stockBalance.findMany({where:{productId:{in:products.map(p=>p.id)}}});
    assert(remaining.length===3 && remaining.every(r=>r.onHand.eq(1)), "Parallel stock mismatch.");
    assert(await prisma.payment.count()===100001+samples.length,"Parallel payment count mismatch.");
    assert(await prisma.inventoryMovement.count({where:{type:"POS_SALE",productId:{in:products.map(p=>p.id)}}})===samples.length,"Stock movement count mismatch.");
    assert(await prisma.paymentAllocation.count()===100001+samples.length,"Tender count mismatch.");
    assert(percentile(samples,95)<2000 && percentile(exactSamples,95)<250,"Target latency exceeded.");
  }

  console.log(JSON.stringify({
    history:extended?100000:0,
    dashboards:dashboardSamples.length,dashboardP95Ms:dashboardSamples.length?percentile(dashboardSamples,95):null,
    stages,parallelSales:samples.length,
    serviceCheckoutP95Ms:samples.length ? percentile(samples,95):null,
    fixture: "synthetic-test-data-only",
    bulkImportProducts: imported.createdCount,
    stressCatalogProducts: stressProducts.length,
    bulkImportMs: Number(importMs.toFixed(3)),
    posCatalogLoadMs: Number(catalogLoadMs.toFixed(3)),
    searchIndexBuildMs: Number(indexBuildMs.toFixed(3)),
    exactBarcodeLookupMs: { p50: percentile(exactSamples, 50), p95: percentile(exactSamples, 95) },
    productNameSearchMs: { p50: percentile(textSamples, 50), p95: percentile(textSamples, 95) },
    checkout: { saleId: sale.sale.id, receiptNumber: sale.sale.receiptNumber, payment: sale.payment.status },
  }));
} finally {
  restorePricingMock();
  await prisma.$disconnect();
}
