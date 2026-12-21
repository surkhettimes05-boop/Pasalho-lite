import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "pg";
import dotenv from "dotenv";

dotenv.config({ path: ".env.test", override: true, quiet: true });
const source = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(source.hostname)) {
  throw new Error("Isolated tests only run against local .env.test PostgreSQL.");
}
const name = `pasalho_isolated_${randomBytes(5).toString("hex")}`;
const restoreName = `pasalho_restore_${randomBytes(5).toString("hex")}`;
const recoveryDir = mkdtempSync(join(tmpdir(), "pasalho-recovery-"));
const adminUrl = new URL(source);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
function run(args, environment) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env: environment });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed with exit ${result.status}.`);
}
function expectFailure(args, environment, label, expectedMessage) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env: environment });
  if (result.status === 0) throw new Error(`${label} unexpectedly succeeded`);
  if (!result.stderr.includes(expectedMessage)) throw new Error(`${label} failed for the wrong reason: ${result.stderr.slice(-500)}`);
  console.log(`${label}: rejected as expected`);
}
let restoreCreated = false;
try {
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(source);
  target.pathname = `/${name}`;
  const environment = { ...process.env, DATABASE_URL: target.toString(), MIGRATION_DATABASE_URL: target.toString() };
  run(["node_modules/prisma/build/index.js", "migrate", "deploy"], environment);
  run(["--import", "tsx", "prisma/seed.ts"], environment);
  if (process.argv.includes("--restore")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/canonical-e2e.ts"], environment);
    run(["node_modules/vitest/vitest.mjs", "run", "tests/fiscal-foundation.integration.test.ts", "-t",
      "captures configurable identities|records reprints|bounds debit notes|persists one export audit|preserves CBMS attempts and reviews"], environment);
    // Canonical E2E closes today's cash day; retain an unresolved, signed offline
    // submission in the restore fixture without attempting to post into that day.
    run(["node_modules/vitest/vitest.mjs", "run", "tests/offline-pos.integration.test.ts", "-t",
      "requires review when the assigned cashier loses permission"], environment);
    const keyPath = join(recoveryDir, "key");
    writeFileSync(keyPath, randomBytes(32), { mode: 0o600 });
    const backupEnv = { ...environment, BACKUP_DIR: recoveryDir, BACKUP_KEY_FILE: keyPath, BACKUP_RETENTION_COUNT: "1" };
    run(["--import", "tsx", "scripts/db-recovery.ts", "backup"], backupEnv);
    run(["--import", "tsx", "scripts/db-recovery.ts", "backup"], backupEnv);
    if (readdirSync(recoveryDir).filter((file) => file.endsWith(".pbackup")).length !== 1) {
      throw new Error("Backup retention did not preserve exactly the latest complete archive");
    }
    const archive = join(recoveryDir, readdirSync(recoveryDir).find((file) => file.endsWith(".pbackup")));
    await admin.query(`CREATE DATABASE "${restoreName}"`);
    restoreCreated = true;
    const restored = new URL(source);
    restored.pathname = `/${restoreName}`;
    const restoreEnv = { ...backupEnv, RESTORE_DATABASE_URL: restored.toString(), RESTORE_ISOLATED_DATABASE_NAME: restoreName };
    expectFailure(["--import", "tsx", "scripts/db-recovery.ts", "restore", join(recoveryDir, "missing.pbackup")],
      restoreEnv, "Missing backup manifest", "ENOENT");
    const missingArchiveDir = join(recoveryDir, "missing-archive");
    mkdirSync(missingArchiveDir);
    const missingArchive = join(missingArchiveDir, basename(archive));
    copyFileSync(`${archive}.json`, `${missingArchive}.json`);
    expectFailure(["--import", "tsx", "scripts/db-recovery.ts", "restore", missingArchive],
      restoreEnv, "Missing backup archive", "ENOENT");
    const badKey = join(recoveryDir, "bad-key");
    writeFileSync(badKey, randomBytes(32), { mode: 0o600 });
    expectFailure(["--import", "tsx", "scripts/db-recovery.ts", "restore", archive], { ...restoreEnv, BACKUP_KEY_FILE: badKey }, "Wrong encryption key", "Incorrect backup key");
    const corruptDir = join(recoveryDir, "corrupt");
    mkdirSync(corruptDir);
    const corrupt = join(corruptDir, basename(archive));
    copyFileSync(archive, corrupt);
    copyFileSync(`${archive}.json`, `${corrupt}.json`);
    const bytes = readFileSync(corrupt);
    bytes[24] ^= 1;
    writeFileSync(corrupt, bytes);
    expectFailure(["--import", "tsx", "scripts/db-recovery.ts", "restore", corrupt], restoreEnv, "Corrupted backup", "Backup checksum mismatch");
    const declaredIncidentAt = Date.now();
    const recoveryStarted = performance.now();
    run(["--import", "tsx", "scripts/db-recovery.ts", "restore", archive], restoreEnv);
    expectFailure(["--import", "tsx", "scripts/db-recovery.ts", "restore", archive], restoreEnv, "Duplicate restore", "empty isolated database");
    run(["--import", "tsx", "scripts/verify-restore.ts"], {
      ...environment,
      SOURCE_DATABASE_URL: target.toString(),
      RESTORE_DATABASE_URL: restored.toString(),
    });
    const interrupted = new Client({ connectionString: restored.toString() });
    await interrupted.connect();
    await interrupted.query("BEGIN");
    await interrupted.query('CREATE TABLE "stage3h_interrupted_migration_probe" (id int PRIMARY KEY)');
    await interrupted.end();
    const probe = new Client({ connectionString: restored.toString() });
    await probe.connect();
    const rolledBack = await probe.query("SELECT to_regclass('public.stage3h_interrupted_migration_probe') AS relation");
    await probe.end();
    if (rolledBack.rows[0].relation !== null) throw new Error("Interrupted transactional DDL was not rolled back");
    console.log("Interrupted transactional DDL: rolled back before migration recheck");
    run(["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      ...environment,
      DATABASE_URL: restored.toString(),
      MIGRATION_DATABASE_URL: restored.toString(),
    });
    run(["--conditions=react-server", "--import", "tsx", "scripts/stage4c-restored-first-sale.ts"], {
      ...environment,
      DATABASE_URL: restored.toString(),
      MIGRATION_DATABASE_URL: restored.toString(),
    });
    const manifest = JSON.parse(readFileSync(`${archive}.json`, "utf8"));
    console.log(JSON.stringify({ status: "measured-isolated-service-recovery",
      archiveAgeAtIncidentMs: declaredIncidentAt - Date.parse(manifest.capturedAt),
      incidentToFirstServiceSaleMs: Math.round(performance.now() - recoveryStarted),
      financialRowsLost: 0 }));
  } else if (process.argv.includes("--canonical")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/canonical-e2e.ts"], environment);
  } else if (process.argv.includes("--stage4a")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/stage4a-operating-day.ts"], environment);
  } else if (process.argv.includes("--capacity")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/catalog-capacity-test.ts"], environment);
  } else if (process.argv.includes("--report-capacity")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/fiscal-report-capacity.ts"], environment);
  } else if (process.argv.includes("--api-auth")) {
    run(["node_modules/vitest/vitest.mjs", "run", "tests/fiscal-foundation.integration.test.ts", "-t", "captures configurable identities"], environment);
    run(["scripts/fiscal-api-auth-e2e.mjs"], environment);
  } else {
    const testArgs = process.argv.slice(2).filter((argument) => argument !== "--" && argument !== "--capacity" && argument !== "--restore");
    run(["node_modules/vitest/vitest.mjs", "run", ...testArgs], environment);
  }
} finally {
  if (restoreCreated) {
    await admin.query(`DROP DATABASE IF EXISTS "${restoreName}" WITH (FORCE)`);
  }
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
  rmSync(recoveryDir, { recursive: true, force: true });
}
