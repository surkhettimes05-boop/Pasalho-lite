import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

if (process.env.APP_ENV !== 'test' || !process.env.DATABASE_URL) {
  throw new Error('Run with APP_ENV=test and a local migration-capable DATABASE_URL.');
}
const sourceUrl = new URL(process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost', '::1'].includes(sourceUrl.hostname)) {
  throw new Error('Fiscal role test requires loopback PostgreSQL.');
}
const databaseName = `fiscal_role_${randomBytes(5).toString('hex')}`;
const migrationUrl = new URL(sourceUrl);
migrationUrl.pathname = `/${databaseName}`;
const controllerUrl = new URL(sourceUrl);
controllerUrl.pathname = '/postgres';
const role = `fiscal_runtime_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('hex');
const runtimeUrl = new URL(migrationUrl);
runtimeUrl.username = role;
runtimeUrl.password = password;
const controller = new pg.Client({ connectionString: controllerUrl.toString() });
const admin = new pg.Client({ connectionString: migrationUrl.toString() });
let databaseCreated = false;
let roleCreated = false;
let adminConnected = false;
await controller.connect();
try {
  await controller.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  const fixtureEnv = {
    ...process.env,
    DATABASE_URL: migrationUrl.toString(),
    MIGRATION_DATABASE_URL: migrationUrl.toString(),
  };
  for (const args of [
    ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
    ['--import', 'tsx', 'prisma/seed.ts'],
  ]) {
    const fixture = spawnSync(process.execPath, args, { stdio: 'inherit', env: fixtureEnv });
    if (fixture.status !== 0) throw new Error(`Fiscal role fixture failed: ${args.join(' ')}`);
  }
  await admin.connect();
  adminConnected = true;
  await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`);
  roleCreated = true;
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
             has_table_privilege(current_user, '"FiscalReviewDocument"', 'INSERT') AS document_insert,
             has_table_privilege(current_user, '"FiscalReviewDocument"', 'UPDATE') AS document_update,
             has_table_privilege(current_user, '"FiscalReviewProfile"', 'INSERT') AS profile_insert,
             has_table_privilege(current_user, '"FiscalReviewProfile"', 'DELETE') AS profile_delete,
             has_table_privilege(current_user, '"FiscalReviewPrintEvent"', 'INSERT') AS print_insert,
             has_table_privilege(current_user, '"FiscalReviewPrintEvent"', 'UPDATE') AS print_update,
             has_table_privilege(current_user, '"FiscalReviewNote"', 'INSERT') AS note_insert,
             has_table_privilege(current_user, '"FiscalReviewNote"', 'DELETE') AS note_delete,
             has_table_privilege(current_user, '"CbmsReviewOutbox"', 'INSERT') AS cbms_outbox_insert,
             has_table_privilege(current_user, '"CbmsReviewOutbox"', 'DELETE') AS cbms_outbox_delete,
             has_table_privilege(current_user, '"CbmsReviewAttempt"', 'INSERT') AS cbms_attempt_insert,
             has_table_privilege(current_user, '"CbmsReviewAttempt"', 'UPDATE') AS cbms_attempt_update,
             has_table_privilege(current_user, '"CbmsReviewEvent"', 'INSERT') AS cbms_event_insert,
             has_table_privilege(current_user, '"CbmsReviewEvent"', 'DELETE') AS cbms_event_delete,
             has_table_privilege(current_user, '"AuditLog"', 'INSERT') AS audit_insert,
             has_table_privilege(current_user, '"AuditLog"', 'UPDATE') AS audit_update,
             has_table_privilege(current_user, '"CashMovement"', 'DELETE') AS cash_delete,
             has_table_privilege(current_user, '"InventoryMovement"', 'DELETE') AS movement_delete,
             has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create
    `);
    if (!permissions.invoice_insert || permissions.invoice_update || permissions.item_delete ||
        permissions.series_update || permissions.rate_update || permissions.adjustment_delete ||
        !permissions.document_insert || permissions.document_update || !permissions.profile_insert ||
        permissions.profile_delete || !permissions.print_insert || permissions.print_update ||
        !permissions.note_insert || permissions.note_delete || !permissions.audit_insert ||
        !permissions.cbms_outbox_insert || permissions.cbms_outbox_delete || !permissions.cbms_attempt_insert ||
        permissions.cbms_attempt_update || !permissions.cbms_event_insert || permissions.cbms_event_delete ||
        permissions.audit_update || permissions.cash_delete || permissions.movement_delete ||
        permissions.migration_insert || permissions.schema_create) {
      throw new Error('Fiscal runtime role permissions do not match the restricted grant plan.');
    }
    for (const [sql, state] of [
      ['UPDATE "FiscalSeries" SET "lastNumber" = 99', '42501'],
      ['DELETE FROM "FiscalInvoice"', '42501'],
      ['UPDATE "FiscalReviewDocument" SET "sha256" = repeat(\'a\', 64)', '42501'],
      ['DELETE FROM "AuditLog"', '42501'],
      ['DELETE FROM "CbmsReviewOutbox"', '42501'],
      ['UPDATE "CbmsReviewAttempt" SET "outcome" = \'FORGED\'', '42501'],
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
  if (roleCreated) {
    await admin.query(`DROP OWNED BY "${role}"`);
    await admin.query(`DROP ROLE "${role}"`);
  }
  if (adminConnected) await admin.end();
  if (databaseCreated) await controller.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  await controller.end();
}
