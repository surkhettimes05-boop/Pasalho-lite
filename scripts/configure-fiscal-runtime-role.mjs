import pg from 'pg';

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const runtimeUrl = process.env.DATABASE_URL;
if (!migrationUrl || !runtimeUrl) {
  throw new Error('MIGRATION_DATABASE_URL and DATABASE_URL are required.');
}
const migrationTarget = new URL(migrationUrl);
const runtimeTarget = new URL(runtimeUrl);
if (migrationTarget.hostname !== runtimeTarget.hostname ||
    migrationTarget.port !== runtimeTarget.port ||
    migrationTarget.pathname !== runtimeTarget.pathname ||
    migrationTarget.username === runtimeTarget.username) {
  throw new Error('Migration and runtime URLs must target one database with distinct logins.');
}
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const admin = new pg.Client({ connectionString: migrationUrl });
await admin.connect();
try {
  const { rows: [identity] } = await admin.query('SELECT current_user AS migration_role, current_database() AS database_name');
  const runtimeRole = decodeURIComponent(runtimeTarget.username);
  if (runtimeRole === identity.migration_role) throw new Error('Runtime login cannot own migrations.');
  const { rows: [role] } = await admin.query(
    `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
            pg_has_role($1, current_user, 'member') AS owns_migration_role
       FROM pg_roles WHERE rolname = $1`, [runtimeRole],
  );
  if (!role || !role.rolcanlogin || role.rolsuper || role.rolcreatedb ||
      role.rolcreaterole || role.rolreplication || role.owns_migration_role) {
    throw new Error('Runtime role must be a separate unprivileged login, pre-created by the database administrator.');
  }
  const r = quote(runtimeRole);
  await admin.query('BEGIN');
  try {
    await admin.query(`GRANT CONNECT ON DATABASE ${quote(identity.database_name)} TO ${r}`);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${r}`);
    await admin.query(`REVOKE CREATE ON SCHEMA public FROM ${r}`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${r}`);
    await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r}`);
    await admin.query(`REVOKE ALL ON TABLE "_prisma_migrations", "FiscalSeries", "FiscalInvoice", "FiscalInvoiceItem", "TaxRateVersion", "FiscalTaxReturnAdjustment", "FiscalReviewProfile", "FiscalReviewDocument", "FiscalReviewPrintEvent", "FiscalReviewNote", "CbmsReviewOutbox", "CbmsReviewAttempt", "CbmsReviewEvent", "AuditLog", "CashMovement", "InventoryMovement" FROM ${r}`);
    await admin.query(`GRANT SELECT ON TABLE "FiscalSeries" TO ${r}`);
    await admin.query(`GRANT SELECT, INSERT ON TABLE "FiscalInvoice", "FiscalInvoiceItem", "TaxRateVersion", "FiscalTaxReturnAdjustment" TO ${r}`);
    await admin.query(`GRANT SELECT, INSERT ON TABLE "FiscalReviewProfile", "FiscalReviewDocument", "FiscalReviewPrintEvent", "FiscalReviewNote" TO ${r}`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE ON TABLE "CbmsReviewOutbox" TO ${r}`);
    await admin.query(`GRANT SELECT, INSERT ON TABLE "CbmsReviewAttempt", "CbmsReviewEvent" TO ${r}`);
    await admin.query(`GRANT SELECT, INSERT ON TABLE "AuditLog", "CashMovement", "InventoryMovement" TO ${r}`);
    await admin.query(`REVOKE ALL ON TABLE "LoginThrottle" FROM ${r}`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "LoginThrottle" TO ${r}`);
    const { rows: [rights] } = await admin.query(`
      SELECT has_table_privilege($1, '"LoginThrottle"', 'TRUNCATE') AS throttle_truncate,
             has_schema_privilege($1, 'public', 'CREATE') AS schema_create,
             has_database_privilege($1, current_database(), 'CREATE') AS database_create,
             has_table_privilege($1, '"FiscalSeries"', 'UPDATE') AS series_update,
             has_table_privilege($1, '"FiscalInvoice"', 'UPDATE') AS invoice_update,
             has_table_privilege($1, '"FiscalInvoice"', 'DELETE') AS invoice_delete,
             has_table_privilege($1, '"FiscalInvoiceItem"', 'UPDATE') AS item_update,
             has_table_privilege($1, '"FiscalInvoiceItem"', 'DELETE') AS item_delete,
             has_table_privilege($1, '"TaxRateVersion"', 'UPDATE') AS rate_update,
             has_table_privilege($1, '"FiscalTaxReturnAdjustment"', 'DELETE') AS adjustment_delete,
             has_table_privilege($1, '"FiscalReviewDocument"', 'UPDATE') AS document_update,
             has_table_privilege($1, '"FiscalReviewNote"', 'DELETE') AS note_delete,
             has_table_privilege($1, '"CbmsReviewOutbox"', 'INSERT') AS cbms_outbox_insert,
             has_table_privilege($1, '"CbmsReviewOutbox"', 'DELETE') AS cbms_outbox_delete,
             has_table_privilege($1, '"CbmsReviewAttempt"', 'INSERT') AS cbms_attempt_insert,
             has_table_privilege($1, '"CbmsReviewAttempt"', 'UPDATE') AS cbms_attempt_update,
             has_table_privilege($1, '"CbmsReviewEvent"', 'INSERT') AS cbms_event_insert,
             has_table_privilege($1, '"CbmsReviewEvent"', 'DELETE') AS cbms_event_delete,
             has_table_privilege($1, '"AuditLog"', 'UPDATE') AS audit_update,
             has_table_privilege($1, '"CashMovement"', 'DELETE') AS cash_delete,
             has_table_privilege($1, '"InventoryMovement"', 'DELETE') AS movement_delete,
             has_table_privilege($1, '"_prisma_migrations"', 'INSERT') AS migration_insert,
             has_table_privilege($1, '"FiscalInvoice"', 'INSERT') AS invoice_insert
    `, [runtimeRole]);
    if (rights.throttle_truncate || rights.schema_create || rights.database_create || rights.series_update ||
        rights.invoice_update || rights.invoice_delete || rights.item_update ||
        rights.item_delete || rights.rate_update || rights.adjustment_delete || rights.document_update || rights.note_delete ||
        !rights.cbms_outbox_insert || rights.cbms_outbox_delete || !rights.cbms_attempt_insert ||
        rights.cbms_attempt_update || !rights.cbms_event_insert || rights.cbms_event_delete ||
        rights.audit_update || rights.cash_delete || rights.movement_delete ||
        rights.migration_insert || !rights.invoice_insert) {
      throw new Error('Runtime role still has migration or fiscal mutation privileges.');
    }
    await admin.query('COMMIT');
  } catch (error) {
    await admin.query('ROLLBACK');
    throw error;
  }
  console.log(`Configured restricted runtime DML for ${runtimeRole} on ${identity.database_name}.`);
} finally {
  await admin.end();
}
