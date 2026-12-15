import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

if (process.env.APP_ENV !== 'test' || !process.env.DATABASE_URL) {
  throw new Error('Run against a migrated test database with APP_ENV=test and DATABASE_URL.');
}
const migrationUrl = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost', '::1'].includes(migrationUrl.hostname)) {
  throw new Error('Fiscal role test requires loopback PostgreSQL.');
}
const role = `fiscal_runtime_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('hex');
const runtimeUrl = new URL(migrationUrl);
runtimeUrl.username = role;
runtimeUrl.password = password;
const admin = new pg.Client({ connectionString: migrationUrl.toString() });
let created = false;
await admin.connect();
try {
  await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`);
  created = true;
  const result = spawnSync(process.execPath, ['scripts/configure-fiscal-runtime-role.mjs'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: migrationUrl.toString(),
      DATABASE_URL: runtimeUrl.toString(),
    },
  });
  if (result.status !== 0) throw new Error('Fiscal runtime grant configuration failed.');

  const runtime = new pg.Client({ connectionString: runtimeUrl.toString() });
  await runtime.connect();
  try {
    const { rows: [permissions] } = await runtime.query(`
      SELECT has_table_privilege(current_user, '"FiscalInvoice"', 'INSERT') AS invoice_insert,
             has_table_privilege(current_user, '"FiscalInvoice"', 'UPDATE') AS invoice_update,
             has_table_privilege(current_user, '"FiscalInvoiceItem"', 'DELETE') AS item_delete,
             has_table_privilege(current_user, '"FiscalSeries"', 'UPDATE') AS series_update,
             has_table_privilege(current_user, '"_prisma_migrations"', 'INSERT') AS migration_insert,
             has_table_privilege(current_user, '"TaxRateVersion"', 'UPDATE') AS rate_update,
             has_table_privilege(current_user, '"FiscalTaxReturnAdjustment"', 'DELETE') AS adjustment_delete,
             has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create
    `);
    if (!permissions.invoice_insert || permissions.invoice_update || permissions.item_delete ||
        permissions.series_update || permissions.rate_update || permissions.adjustment_delete ||
        permissions.migration_insert || permissions.schema_create) {
      throw new Error('Fiscal runtime role permissions do not match the restricted grant plan.');
    }
    for (const [sql, state] of [
      ['UPDATE "FiscalSeries" SET "lastNumber" = 99', '42501'],
      ['DELETE FROM "FiscalInvoice"', '42501'],
      ['CREATE TABLE fiscal_runtime_forbidden(id int)', '42501'],
    ]) {
      try {
        await runtime.query(sql);
        throw new Error(`Unexpectedly permitted: ${sql}`);
      } catch (error) {
        if (error.code !== state) throw error;
      }
    }
    console.log('Fiscal runtime role denied counter edits, invoice deletion, migrations and schema creation.');
    const integration = spawnSync(process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', 'tests/fiscal-foundation.integration.test.ts'], {
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: runtimeUrl.toString(),
          MIGRATION_DATABASE_URL: migrationUrl.toString(),
        },
      });
    if (integration.status !== 0) throw new Error('Fiscal POS integration under the restricted runtime role failed.');
  } finally {
    await runtime.end();
  }
} finally {
  if (created) {
    await admin.query(`DROP OWNED BY "${role}"`);
    await admin.query(`DROP ROLE "${role}"`);
  }
  await admin.end();
}
