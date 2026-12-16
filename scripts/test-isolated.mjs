import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import dotenv from "dotenv";

dotenv.config({ path: ".env.test", override: true, quiet: true });
const source = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(source.hostname)) {
  throw new Error("Isolated tests only run against local .env.test PostgreSQL.");
}
const name = `pasalho_isolated_${randomBytes(5).toString("hex")}`;
const restoreName = `pasalho_restore_${randomBytes(5).toString("hex")}`;
const dumpPath = join(tmpdir(), `${name}.dump`);
const adminUrl = new URL(source);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
function run(args, environment) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env: environment });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed with exit ${result.status}.`);
}
function runPostgres(program, args, environment) {
  const result = spawnSync(program, args, { stdio: "inherit", env: environment });
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed with exit ${result.status}: ${result.error?.message ?? "unknown error"}.`);
  }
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
    const pgEnvironment = { ...environment, PGPASSWORD: decodeURIComponent(source.password) };
    const connection = [
      "--host", source.hostname,
      "--port", source.port || "5432",
      "--username", decodeURIComponent(source.username),
    ];
    runPostgres("pg_dump", [
      ...connection, "--dbname", name, "--format", "custom",
      "--no-owner", "--no-privileges", "--file", dumpPath,
    ], pgEnvironment);
    await admin.query(`CREATE DATABASE "${restoreName}"`);
    restoreCreated = true;
    runPostgres("pg_restore", [
      ...connection, "--dbname", restoreName,
      "--no-owner", "--no-privileges", dumpPath,
    ], pgEnvironment);
    const restored = new URL(source);
    restored.pathname = `/${restoreName}`;
    run(["--import", "tsx", "scripts/verify-restore.ts"], {
      ...environment,
      SOURCE_DATABASE_URL: target.toString(),
      RESTORE_DATABASE_URL: restored.toString(),
    });
    run(["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      ...environment,
      DATABASE_URL: restored.toString(),
      MIGRATION_DATABASE_URL: restored.toString(),
    });
  } else if (process.argv.includes("--canonical")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/canonical-e2e.ts"], environment);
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
  if (existsSync(dumpPath)) unlinkSync(dumpPath);
}
