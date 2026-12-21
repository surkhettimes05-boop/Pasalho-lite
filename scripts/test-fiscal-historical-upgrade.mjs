import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

if (process.env.APP_ENV !== 'test' || !process.env.DATABASE_URL) {
  throw new Error('Set APP_ENV=test and DATABASE_URL for disposable upgrade testing.');
}
const source = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost', '::1'].includes(source.hostname)) {
  throw new Error('Fiscal historical upgrade test requires loopback PostgreSQL.');
}
const databaseName = `fiscal_upgrade_${randomBytes(5).toString('hex')}`;
const adminUrl = new URL(source);
adminUrl.pathname = '/postgres';
const targetUrl = new URL(source);
targetUrl.pathname = `/${databaseName}`;
const admin = new pg.Client({ connectionString: adminUrl.toString() });
const target = new pg.Client({ connectionString: targetUrl.toString() });
const migrationDirectory = 'prisma/migrations';
const stage3aMigration = '20261216010000_fiscal_review_foundation';
const newMigration = '20261217010000_fiscal_tax_review';
const stage3cMigration = '20261218010000_fiscal_review_documents';
const stage3dMigration = '20261219010000_security_audit_review';
const stage3fMigration = '20261220010000_cbms_review_outbox';
const historyTables = [
  'Sale', 'SaleItem', 'Payment', 'InventoryMovement', 'StockBalance',
  'LoyaltyTransaction', 'CustomerOrder', 'Return', 'DailyClose',
  'Product', 'Supplier', 'PurchaseReceipt', 'PurchaseReceiptItem',
  'FiscalSeries', 'FiscalInvoice', 'FiscalInvoiceItem', 'CashMovement', 'AuditLog',
];
const addedColumns = {
  Customer: ['reviewPan', 'reviewVat'],
  AuditLog: ['reviewSignalCode'],
  Product: ['taxClassification', 'taxClassificationEvidence'],
  Supplier: ['taxRegistrationNumber'],
  PurchaseReceipt: ['inputVatEligibility', 'supplierTaxInvoiceDate', 'supplierTaxInvoiceNumber', 'supplierTaxRegistrationSnapshot'],
  PurchaseReceiptItem: ['inputVatEligibility'],
  FiscalInvoice: ['taxAmount', 'taxBase'],
  FiscalInvoiceItem: ['taxAmount', 'taxBase', 'taxClassification', 'taxRatePercent', 'taxRateVersionId'],
};

function run(args, env) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env });
  if (result.status !== 0) throw new Error(`Fixture command failed: ${args.join(' ')}`);
}

async function snapshot(client, tables) {
  const result = {};
  for (const table of tables) {
    const { rows } = await client.query(`SELECT to_jsonb(t) AS data FROM "${table}" t ORDER BY t.id`);
    result[table] = rows.map(({ data }) => {
      for (const field of addedColumns[table] ?? []) delete data[field];
      return data;
    });
  }
  return result;
}

await admin.connect();
let created = false;
try {
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  await target.connect();
  const migrations = (await readdir(migrationDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name < stage3aMigration)
    .map((entry) => entry.name).sort();
  for (const name of migrations) {
    const sql = await readFile(join(migrationDirectory, name, 'migration.sql'), 'utf8');
    await target.query(sql);
  }
  const fixtureEnv = {
    ...process.env,
    DATABASE_URL: targetUrl.toString(),
    MIGRATION_DATABASE_URL: targetUrl.toString(),
    FISCAL_FOUNDATION_ENABLED: 'false',
  };
  run(['--import', 'tsx', 'prisma/seed.ts'], fixtureEnv);
  run(['--conditions=react-server', '--import', 'tsx', 'scripts/fiscal-upgrade-fixture.ts'], fixtureEnv);
  const beforeStage3a = await snapshot(target, historyTables.slice(0, 13));
  if (beforeStage3a.Sale.length !== 1) throw new Error('Historical fixture sale missing.');
  await target.query(await readFile(join(migrationDirectory, stage3aMigration, 'migration.sql'), 'utf8'));
  const afterStage3a = await snapshot(target, historyTables.slice(0, 13));
  if (JSON.stringify(afterStage3a) !== JSON.stringify(beforeStage3a)) {
    throw new Error('Stage 3A migration changed historical transaction or balance rows.');
  }
  const { rows: [{ invoices }] } = await target.query('SELECT count(*)::int AS invoices FROM "FiscalInvoice"');
  if (invoices !== 0) throw new Error('Fiscal migration backfilled a historical sale.');

  const { rows: [sale] } = await target.query('SELECT * FROM "Sale" LIMIT 1');
  const { rows: [payment] } = await target.query('SELECT * FROM "Payment" WHERE "sourceType" = \'SALE\' AND "sourceId" = $1', [sale.id]);
  const { rows: [line] } = await target.query('SELECT * FROM "SaleItem" WHERE "saleId" = $1', [sale.id]);
  const seriesId = randomUUID();
  const invoiceId = randomUUID();
  await target.query('BEGIN');
  try {
    await target.query('INSERT INTO "FiscalSeries"("id", "seriesKey", "storeLocationId") VALUES ($1, $2, $3)', [seriesId, `legacy-${databaseName}`, sale.storeLocationId]);
    await target.query(`INSERT INTO "FiscalInvoice"("id", "saleId", "seriesId", "internalNumber", "currency",
      "subtotal", "discountTotal", "total", "paymentMethod", "saleFinalizedAt", "capturedByUserId")
      VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9, $10)`,
      [invoiceId, sale.id, seriesId, sale.currency, sale.subtotal, sale.discountTotal,
        sale.total, payment.method, sale.finalizedAt, sale.finalizedByUserId]);
    await target.query(`INSERT INTO "FiscalInvoiceItem"("id", "invoiceId", "saleItemId", "skuSnapshot",
      "productNameSnapshot", "quantity", "regularUnitPrice", "appliedUnitPrice", "discountAmount", "lineTotal")
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [randomUUID(), invoiceId, line.id, line.skuSnapshot, line.productNameSnapshot, line.quantity,
        line.regularUnitPrice ?? line.unitPrice, line.appliedUnitPrice ?? line.unitPrice,
        line.discountAmount, Number(line.lineTotal) - Number(line.discountAmount)]);
    await target.query('COMMIT');
  } catch (error) {
    await target.query('ROLLBACK');
    throw error;
  }
  const before = await snapshot(target, historyTables);
  await target.query(await readFile(join(migrationDirectory, newMigration, 'migration.sql'), 'utf8'));
  const after = await snapshot(target, historyTables);
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    throw new Error('Stage 3B migration changed historical business or review rows.');
  }
  const { rows: [classification] } = await target.query('SELECT "taxClassification" FROM "Product" WHERE "id" = $1', [line.productId]);
  const { rows: [legacyInvoice] } = await target.query('SELECT "taxBase", "taxAmount" FROM "FiscalInvoice" WHERE "id" = $1', [invoiceId]);
  if (classification.taxClassification !== 'UNCLASSIFIED' || legacyInvoice.taxBase !== null || legacyInvoice.taxAmount !== null) {
    throw new Error('Historical product or review invoice was silently classified or taxed.');
  }
  const beforeStage3c = await snapshot(target, historyTables);
  await target.query(await readFile(join(migrationDirectory, stage3cMigration, 'migration.sql'), 'utf8'));
  const afterStage3c = await snapshot(target, historyTables);
  if (JSON.stringify(afterStage3c) !== JSON.stringify(beforeStage3c)) {
    throw new Error('Stage 3C migration changed historical business or review rows.');
  }
  const { rows: [documentCount] } = await target.query('SELECT count(*)::int AS count FROM "FiscalReviewDocument"');
  if (documentCount.count !== 0) throw new Error('Stage 3C migration backfilled a historical review document.');
  const beforeStage3d = await snapshot(target, historyTables);
  await target.query(await readFile(join(migrationDirectory, stage3dMigration, 'migration.sql'), 'utf8'));
  const afterStage3d = await snapshot(target, historyTables);
  if (JSON.stringify(afterStage3d) !== JSON.stringify(beforeStage3d)) {
    throw new Error('Stage 3D migration changed historical business, audit or review rows.');
  }
  const beforeStage3f = await snapshot(target, historyTables);
  await target.query(await readFile(join(migrationDirectory, stage3fMigration, 'migration.sql'), 'utf8'));
  const afterStage3f = await snapshot(target, historyTables);
  if (JSON.stringify(afterStage3f) !== JSON.stringify(beforeStage3f)) {
    throw new Error('Stage 3F migration changed historical business or fiscal rows.');
  }
  const { rows: [{ outboxes }] } = await target.query('SELECT count(*)::int AS outboxes FROM "CbmsReviewOutbox"');
  if (outboxes !== 0) throw new Error('Stage 3F migration backfilled a historical invoice.');
  console.log(`Historical fiscal upgrades preserved ${historyTables.length} tables through Stage 3F, left the SKU UNCLASSIFIED, and did not backfill tax, documents or transmissions.`);
} finally {
  if (created) {
    await target.end().catch(() => {});
    await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await admin.end();
}
