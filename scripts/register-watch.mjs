// Run once each trading minute from an independent scheduler. Keep one state file per store.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
const root = new URL(process.env.LITE_URL);
if (root.protocol !== "https:" && !["localhost","127.0.0.1"].includes(root.hostname)) throw new Error("Use HTTPS");
const failed=[];
for (const path of ["/api/health","/api/ready"]) {
  try {
    const response = await fetch(new URL(path,root),{redirect:"error",signal:AbortSignal.timeout(8000)});
    const data = await response.json();
    if (!response.ok || data.status !== (path.endsWith("ready")?"ready":"ok") || data.database!=="ok") throw new Error();
  } catch {
    failed.push(path);
  }
}
const file=process.env.LITE_WATCH_FILE;
const minute=Math.floor(Date.now()/60000);
let samples=[];
if(file){
  try{
    const prior=JSON.parse(readFileSync(file,"utf8"));
    if(prior.origin!==root.origin||!Array.isArray(prior.samples)) throw new Error("Probe history mismatch");
    samples=prior.samples.filter(([t])=>t>minute-43200 && t<=minute);
  } catch(err){if(err.code!=="ENOENT")throw err;}
  // Manual retries in the same minute never inflate uptime or erase a recorded failure.
  if(samples.at(-1)?.[0]===minute) samples.at(-1)[1] ||= failed.length>0;
  else samples.push([minute,failed.length>0]);
  const temp=file+"."+process.pid+".tmp";
  writeFileSync(temp,JSON.stringify({origin:root.origin,samples}),{mode:0o600,flag:"wx"});
  renameSync(temp,file);
}
const last=samples.at(-1);
const consecutive=last?.[1] && samples.at(-2)?.[0]===minute-1 && samples.at(-2)[1];
const missed=samples.filter(([,bad])=>bad).length;
const alert=file?Boolean(consecutive):failed.length>0;
console.log(JSON.stringify({minute,failed,alert,observedMinutes:samples.length,failedMinutes:missed,
  observedAvailabilityPct:samples.length?Number((100*(1-missed/samples.length)).toFixed(4)):null}));
if(alert)process.exitCode=1;
