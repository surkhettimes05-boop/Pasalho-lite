import { randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import dotenv from "dotenv";
import { chromium, expect } from "@playwright/test";

dotenv.config({ path: ".env.test", override: true, quiet: true });
const source = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(source.hostname)) {
  throw new Error("Browser E2E requires local .env.test PostgreSQL.");
}

const port = 3115;
const base = `http://127.0.0.1:${port}`;
const check = expect.configure({ timeout: 60_000 });
const adminUrl = new URL(source);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
let database;
let app;
let browser;
let prisma;
let appLog = "";

function run(args, environment) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env: environment });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed.`);
}

async function waitForApp() {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (app.exitCode !== null) throw new Error(`Next exited early: ${appLog}`);
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* Wait for local development server. */ }
    await delay(1000);
  }
  throw new Error(`Next did not become healthy: ${appLog}`);
}

try {
  await admin.connect();
  database = `pasalho_browser_e2e_${randomBytes(5).toString("hex")}`;
  await admin.query(`CREATE DATABASE "${database}"`);
  const target = new URL(source);
  target.pathname = `/${database}`;
  process.env.DATABASE_URL = target.toString();
  process.env.APP_URL = base;
  run(["node_modules/prisma/build/index.js", "migrate", "deploy"], process.env);
  run(["--import", "tsx", "prisma/seed.ts"], process.env);

  const [{ prisma: db }, { createProduct }, { adjustInventory }, { finalizeSale }, { Role, PaymentMethod }] = await Promise.all([
    import("../src/lib/db.ts"),
    import("../src/modules/products/product.service.ts"),
    import("../src/modules/inventory/inventory.service.ts"),
    import("../src/modules/pos/pos.service.ts"),
    import("../src/generated/prisma/client.ts"),
  ]);
  prisma = db;
  const ownerRecord = await db.user.findUniqueOrThrow({ where: { email: process.env.SEED_OWNER_EMAIL.toLowerCase() } });
  const owner = { id: ownerRecord.id, name: ownerRecord.name, email: ownerRecord.email, role: Role.OWNER_ADMIN };
  const store = await db.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } });
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const digits = String(randomBytes(4).readUInt32BE()).padStart(10, "0").slice(-8);
  const creatorCode = `HARI${suffix}`;
  const product = await createProduct(owner, {
    sku: `BROWSER-${suffix}`, barcode: `2998${digits}`, name: "BROWSER TEST ONLY — Member item",
    category: "TEST ONLY", unit: "pcs", costPrice: "700.00", sellingPrice: "1000.00",
    mrp: "1100.00", warehouseMinStock: "0", storeMinStock: "0", active: true,
  });
  await adjustInventory(owner, { productId: product.id, locationId: store.id, direction: "IN", quantity: "2", reason: "Disposable browser test stock", idempotencyKey: `browser-stock-${suffix}` });

  const appEnvironment = { ...process.env, APP_URL: base };
  delete appEnvironment.MODERN_PRICING_API_URL;
  delete appEnvironment.MODERN_PRICING_SERVICE_TOKEN;
  delete appEnvironment.MODERN_PRICING_STORE_REFERENCE;
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", process.env.E2E_BUILT === "1" ? "start" : "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: appEnvironment, stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.on("data", (chunk) => { appLog = (appLog + chunk.toString()).slice(-4000); });
  app.stderr.on("data", (chunk) => { appLog = (appLog + chunk.toString()).slice(-4000); });
  await waitForApp();

  const edgePath = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || edgePath });
  const page = await browser.newPage({ baseURL: base });
  page.setDefaultTimeout(60_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.SEED_OWNER_EMAIL);
  await page.getByLabel("Password").fill(process.env.SEED_OWNER_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await check(page).toHaveURL(base + "/");

  await page.goto("/pos");
  const scan = page.getByLabel("Scan barcode or search products");
  await scan.fill(product.sku);
  await scan.press("Enter");
  await page.getByRole("button", { name: "Hold cart" }).click();
  await check(page.getByText("Cart is empty")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Resume held cart" }).click();
  await check(page.getByText(/Cart restored/)).toBeVisible();
  await page.goto("/daily-close");
  await page.getByLabel("Count cash by denomination").check();
  await page.getByLabel("Rs 500 × pieces").fill("3");
  await check(page.getByText("Counted Rs 1500.00")).toBeVisible();
  await page.goto("/member-pricing");
  await check(page.getByRole("heading", { name: "Lite membership, prices and creators" })).toBeVisible();
  await page.locator('input[name="code"]').fill(creatorCode);
  await page.locator('input[name="name"]').fill("Hari Browser Test");
  await page.locator('input[name="phone"]').fill(`97${digits}`);
  await page.getByRole("button", { name: "Create creator" }).click();
  await check(page).toHaveURL(/success=creator-created/);
  await check(page.getByRole("cell", { name: creatorCode })).toBeVisible();

  await page.goto("/customers");
  await page.locator('input[name="phone"]').fill(`98${digits}`);
  await page.locator('input[name="name"]').fill("Sita Browser Test");
  await page.getByRole("button", { name: "Create customer" }).click();
  await check(page).toHaveURL(/\/customers\/[0-9a-f-]+\?success=created/);
  const customerId = new URL(page.url()).pathname.split("/").at(-1);
  await page.locator('input[name="creatorCode"]').fill(creatorCode);
  await page.locator('input[name="verificationNote"]').fill("Confirmed test mobile in person");
  await page.locator('input[name="phoneVerified"]').check();
  await page.getByRole("button", { name: "Enroll verified customer" }).click();
  await check(page).toHaveURL(/success=member-enrolled/);
  await check(page.getByText(`Creator: Hari Browser Test (${creatorCode})`)).toBeVisible();

  await page.goto("/member-pricing");
  await page.locator('select[name="sku"]').selectOption(product.sku);
  await page.locator('input[name="memberPrice"]').fill("900");
  await page.getByRole("button", { name: "Save member price" }).click();
  await check(page).toHaveURL(/success=price-saved/);
  await check(page.getByRole("row", { name: new RegExp(product.sku) })).toContainText("900.00");

  const sale = await finalizeSale(owner, {
    idempotencyKey: `browser-member-sale-${randomUUID()}`,
    paymentMethod: PaymentMethod.CASH,
    customerId,
    items: [{ productId: product.id, quantity: "1" }],
  });
  if (sale.sale.total.toFixed(2) !== "900.00") throw new Error("Browser enrollment did not produce NPR 900 member total.");
  const commission = await db.creatorCommissionEntry.findUniqueOrThrow({ where: { idempotencyKey: `creator-earn:SALE:${sale.sale.id}` } });
  if (commission.amount.toFixed(2) !== "9.00") throw new Error("Browser enrollment did not produce NPR 9 creator commission.");
  await page.reload();
  await check(page.getByRole("row", { name: new RegExp(creatorCode) })).toContainText("9.00");
  console.log("BROWSER MEMBER E2E PASS: Chromium owner login, creator, verified member, NPR 900 price, sale and NPR 9 commission.");
  const {createSupplier}=await import("../src/modules/receiving/supplier.service.ts");
  const supplier=await createSupplier(owner,{name:"Stock "+suffix,phone:"",notes:""});
  const stock=await createProduct(owner,{sku:"BATCH-"+suffix,barcode:"",name:"Lot test",category:"Test",
    unit:"pcs",costPrice:"10",sellingPrice:"20",mrp:"25",warehouseMinStock:"0",storeMinStock:"0",active:true});
  await page.goto("/stock-control?sku="+stock.sku+"&supplier="+supplier.id);
  await page.getByLabel("Order units from").fill("12");
  await page.getByRole("button",{name:"Create purchase order"}).click();
  await check(page.getByText("Saved and recorded in the audit log.")).toBeVisible();
  await page.goto("/receiving");
  await page.locator('select[name=supplierId]').selectOption(supplier.id);
  await page.locator('input[name=supplierReference]').fill("INV-"+suffix);
  await page.getByPlaceholder("Type or scan SKU / barcode").fill(stock.sku);
  await page.locator('input[name=quantity_0]').fill("10");
  await page.getByText("Order, discounts, bonus units and lots").click();
  await page.locator('select[name=orderId_0]').selectOption({index:1});
  await page.locator('textarea[name=lots_0]').fill("ONE, 2035-01-01, 4\nTWO, 2036-01-01, 6");
  await page.getByRole("button",{name:"Post receipt"}).click();
  await check(page.getByText("Received ONE",{exact:false})).toBeVisible();
  await page.getByText("Supplier returns ·",{exact:false}).click();
  await page.locator('input[name=quantity]').fill("1");
  await page.locator('input[name=reference]').fill("CN-"+suffix);
  await page.getByRole("button",{name:"Post supplier return"}).click();
  await check(page.getByText("Stock removed and supplier credit posted.")).toBeVisible();
  await page.goto("/stock-control?sku="+stock.sku);
  await page.getByText("Catalogue and reorder settings").click();
  await page.getByLabel("Barcode",{exact:true}).fill("BOX"+suffix);
  await page.getByLabel("Pack name").fill("Box");
  await page.getByLabel("Stock units per scan").fill("6");
  await page.getByRole("button",{name:"Add barcode"}).click();
  await check(page.getByText("Saved and recorded in the audit log.")).toBeVisible();
  await page.goto("/pos");
  await page.getByLabel("Scan barcode or search products").fill("BOX"+suffix);
  await page.getByLabel("Scan barcode or search products").press("Enter");
  await check(page.locator('[name=quantity_0]')).toHaveValue("6");
  console.log("Stock control browser rehearsal passed");
  await page.keyboard.press("F9");
  await check(page.locator("#receipt-search")).toBeFocused();
  await page.keyboard.press("F8");
  await check(page.locator("#payment-start")).toBeFocused();
  await page.getByLabel("Split payment").check();
  await page.locator('[name=cashPortion]').fill("50");
  await check(page.getByText("QR remainder Rs 70.00")).toBeVisible();
  await page.locator('[name=tendered]').fill("100");
  await check(page.getByText("Change Rs 50.00")).toBeVisible();
  await page.locator('[name=qrRef]').fill("REF"+suffix);
  await page.getByLabel(/I verified the payment/).check();
  await page.getByRole("button",{name:"Finalize sale"}).click();
  await check(page.getByText(/settlement PENDING/)).toBeVisible();
  await page.goto("/checkout-control");
  await check(page.getByText("QR PENDING · 1 · Rs 70.00")).toBeVisible();
  await page.locator('[name=statement]').fill("event,method,reference,amount,state\nEV"+suffix+",QR,REF"+suffix+",70.00,CONFIRMED");
  await page.getByRole("button",{name:/Import statement/}).click();
  await check(page.getByText(/New confirmations Rs 70.00/)).toBeVisible();
  console.log("Checkout browser rehearsal passed");
  await page.goto("/finance");
  await check(page.getByRole("heading",{name:"Finance and accounting"})).toBeVisible();
  await page.getByRole("button",{name:/Post eligible events/}).click();
  await check(page.getByText(/Request processed/)).toBeVisible();
  await page.getByRole("link",{name:"Sources",exact:true}).click();
  await check(page.getByRole("heading",{name:/Sources · page 1/})).toBeVisible();
  const csv = await page.request.get(await page.getByText("Export accountant CSV").getAttribute("href"));
  if (!csv.ok() || !(await csv.text()).includes("Trial debits")) throw new Error("Finance export failed");
  console.log("Finance browser rehearsal passed");
  await page.goto("/reports");
  await page.getByRole("link",{name:"Store pilot"}).click();
  await check(page.getByRole("heading",{name:/0 of 14 consecutive trading days/})).toBeVisible();
  await check(page.getByText("Missing close")).toBeVisible();
  console.log("Pilot hold browser rehearsal passed");
} finally {
  if (browser) await browser.close();
  if (app) {
    app.kill();
    await Promise.race([new Promise((resolve) => app.once("exit", resolve)), delay(5000)]);
  }
  if (prisma) await prisma.$disconnect();
  if (database) await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await admin.end().catch(() => {});
}
