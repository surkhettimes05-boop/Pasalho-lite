import { randomBytes } from 'node:crypto';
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
const newMigration = '20261216010000_fiscal_review_foundation';
const historyTables = [
  'Sale', 'SaleItem', 'Payment', 'InventoryMovement', 'StockBalance',
  'LoyaltyTransaction', 'CustomerOrder', 'Return', 'DailyClose',
];

function run(args, env) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env });
  if (result.status !== 0) throw new Error(`Fixture command failed: ${args.join(' ')}`);
}

async function snapshot(client, tables) {
  const result = {};
  for (const table of tables) {
    const { rows: [{ contents }] } = await client.query(
      `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb)::text AS contents FROM "${table}" t`,
    );
    result[table] = contents;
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
    .filter((entry) => entry.isDirectory() && entry.name !== newMigration)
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
  const before = await snapshot(target, historyTables);
  if (JSON.parse(before.Sale).length !== 1) throw new Error('Historical fixture sale missing.');

  await target.query(await readFile(join(migrationDirectory, newMigration, 'migration.sql'), 'utf8'));
  const after = await snapshot(target, historyTables);
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    throw new Error('Fiscal migration changed historical transaction or balance rows.');
  }
  const { rows: [{ invoices }] } = await target.query('SELECT count(*)::int AS invoices FROM "FiscalInvoice"');
  if (invoices !== 0) throw new Error('Fiscal migration backfilled a historical sale.');
  console.log(`Historical fiscal upgrade preserved ${historyTables.length} business tables and did not backfill the sale.`);
} finally {
  if (created) {
    await target.end().catch(() => {});
    await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await admin.end();
}
