import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import dotenv from "dotenv";

dotenv.config({ path: ".env.test", quiet: true });
const url = new URL(process.env.DATABASE_URL || "");
if (process.env.APP_ENV !== "test" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
    ["/template0", "/template1"].includes(url.pathname)) {
  throw new Error("The independent SQL proof requires local test PostgreSQL");
}
const name = `pasalho_stage4_sql_${randomBytes(5).toString("hex")}`;
const adminUrl = new URL(url);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = `/${name}`;
const client = new pg.Client({ connectionString: url.toString() });
try {
  await client.connect();
  for (const file of ["bill-series.sql", "bill-series.test.sql", "fiscal-ledger.sql", "fiscal-ledger.test.sql"]) {
    await client.query(await readFile(new URL(`../docs/ird-billing/${file}`, import.meta.url), "utf8"));
    console.log(`${file}: PASS`);
  }
  const concurrency = spawnSync(process.execPath,
    ["--test", "docs/ird-billing/bill-series.concurrency.test.mjs"],
    { stdio: "inherit", env: { ...process.env, FISCAL_TEST_DATABASE_URL: url.toString() } });
  if (concurrency.status !== 0) throw new Error("Shared PostgreSQL numbering proof failed");
} finally {
  await client.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
}
