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
  const environment = { ...process.env, DATABASE_URL: target.toString() };
  run(["node_modules/prisma/build/index.js", "migrate", "deploy", "--config", "prisma7.config.ts"], environment);
  run(["--import", "tsx", "prisma/seed.ts"], environment);
  const week = process.argv.includes("--week");
  if (process.argv.includes("--restore")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/canonical-e2e.ts", ...(week ? ["--week"] : [])], environment);
    const pgEnvironment = { ...environment, PGPASSWORD: decodeURIComponent(source.password) };
    const connection = [
      "--host", source.hostname,
      "--port", source.port || "5432",
      "--username", decodeURIComponent(source.username),
    ];
    const backupStart=performance.now();
    runPostgres("pg_dump", [
      ...connection, "--dbname", name, "--format", "custom",
      "--no-owner", "--no-privileges", "--file", dumpPath,
    ], pgEnvironment);
    const recoveryStart=performance.now();
    await admin.query(`CREATE DATABASE "${restoreName}"`);
    restoreCreated = true;
    runPostgres("pg_restore", [
      ...connection, "--dbname", restoreName,
      "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", dumpPath,
    ], pgEnvironment);
    const restored = new URL(source);
    restored.pathname = `/${restoreName}`;
    run(["--import", "tsx", "scripts/verify-restore.ts"], {
      ...environment,
      SOURCE_DATABASE_URL: target.toString(),
      RESTORE_DATABASE_URL: restored.toString(),
    });
    run(["node_modules/prisma/build/index.js", "migrate", "deploy", "--config", "prisma7.config.ts"], {
      ...environment,
      DATABASE_URL: restored.toString(),
    });
    run(["--conditions=react-server","--import","tsx","scripts/restore-smoke.ts"], {...environment,DATABASE_URL:restored.toString()});
    console.log(JSON.stringify({backupMs:Math.ceil(recoveryStart-backupStart),restoreAndVerifyMs:Math.ceil(performance.now()-recoveryStart),writesDuringBackup:0}));
  } else if (week || process.argv.includes("--canonical")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/canonical-e2e.ts", ...(week ? ["--week"] : [])], environment);
  } else if (process.argv.includes("--capacity")) {
    run(["--conditions=react-server", "--import", "tsx", "scripts/catalog-capacity-test.ts"], environment);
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
