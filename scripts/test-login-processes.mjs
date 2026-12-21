// Uses the same migrated local test database as Vitest. No production targets.
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const db = new URL(process.env.DATABASE_URL);
if (process.env.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(db.hostname) ||
    db.searchParams.has("host") || db.searchParams.has("hostaddr")) {
  throw new Error("Requires local test PostgreSQL.");
}
const exec = promisify(execFile);
const email = randomUUID() + "@test.invalid";
const worker = async (count) => {
  const { stdout } = await exec(process.execPath, [
    "--import", "tsx", "--input-type=module", "-e",
    `import { reserveLoginAttempt, getLoginRateLimitKey } from "./src/lib/auth/login-rate-limit.ts";
     import { prisma } from "./src/lib/db.ts";
     const email = process.env.TEST_THROTTLE_EMAIL;
     try {
       if (${count} === 0) {
         await prisma.loginThrottle.deleteMany({where: {id: getLoginRateLimitKey(email)}});
       } else {
         const checks = await Promise.all(Array.from({ length: ${count} }, () => reserveLoginAttempt(email)));
         console.log(checks.filter(Boolean).length);
       }
     } finally { await prisma.$disconnect(); }`,
  ], { env: { ...process.env, TEST_THROTTLE_EMAIL: email } });
  return Number(stdout.trim());
};
try {
  const results = await Promise.all([worker(10), worker(10)]);
  assert.equal(results[0] + results[1], 5);
  assert.equal(await worker(1), 0);
  console.log("Two processes admitted five of twenty attempts. Fresh process denied.");
} finally {
  await worker(0);
}
