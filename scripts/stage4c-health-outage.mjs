import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";

const fixture = { ...process.env, ...(existsSync(".env.test") ? parse(readFileSync(".env.test")) : {}) };
const source = new URL(fixture.DATABASE_URL || "");
if (fixture.APP_ENV !== "test" || !["localhost", "127.0.0.1"].includes(source.hostname)) {
  throw new Error("Health outage drill requires local .env.test");
}
const port = 3199;
source.port = "55432";
source.pathname = "/pasalho_outage";
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
  env: { ...process.env, ...fixture, DATABASE_URL: source.toString(), APP_URL: `http://127.0.0.1:${port}` },
  stdio: "ignore",
});
try {
  let response;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (child.exitCode !== null) throw new Error(`App exited before health probe: ${child.exitCode}`);
    try {
      response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (!response) throw new Error("App did not start for outage drill");
  const body = await response.json();
  if (response.status !== 503 || body.status !== "degraded" || body.database !== "unavailable") {
    throw new Error(`Database outage health response was ${response.status}: ${JSON.stringify(body)}`);
  }
  const ready = await fetch(`http://127.0.0.1:${port}/api/ready`, { signal: AbortSignal.timeout(2000) });
  const readyBody = await ready.json();
  if (ready.status !== 503 || readyBody.status !== "not_ready" || readyBody.database !== "unavailable") {
    throw new Error(`Database outage readiness response was ${ready.status}: ${JSON.stringify(readyBody)}`);
  }
  console.log(JSON.stringify({ status: "verified-database-outage-health", healthStatus: response.status,
    readinessStatus: ready.status, health: body, readiness: readyBody }));
} finally {
  child.kill();
}
