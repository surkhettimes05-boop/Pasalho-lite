// Run on an independent host. The scheduler should alert on nonzero exit.
const base = new URL(process.env.LITE_URL);
if (base.protocol !== "https:" && !["localhost","127.0.0.1"].includes(base.hostname)) throw new Error("Use HTTPS");
for (const path of ["/api/health","/api/ready"]) {
  try {
    const response = await fetch(new URL(path,base),{redirect:"error",signal:AbortSignal.timeout(8000)});
    const data = await response.json();
    if (!response.ok || (path.endsWith("ready") && data.status !== "ready")) throw new Error();
    console.log(path, "OK");
  } catch {
    console.error(path,"unavailable");
    process.exitCode=1;
  }
}
