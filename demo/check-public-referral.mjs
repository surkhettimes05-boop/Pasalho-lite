import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
const base = "http://127.0.0.1:3020";
const path = "/r/hari?next=/founding-1000";
const get = (path, cookie="") => fetch(base+path, {headers:{cookie},redirect:"manual"});
for(let i=0;i<100;i++){
  if ((await get("/api/health").catch(()=>null))?.ok) break;
  await sleep(700);
}
for(const page of ["/creator","/practice/referral/hari","/creators"]){
  const r=await get(page);
  assert.match(r.headers.get("location") || "",/\/login/);
}
assert.equal((await get("/r/missing-person")).status,404);
const html=await (await get(path)).text();
assert.match(html,/Try free signup/);
assert.ok(html.includes("Hari") && !html.includes("Try signup and sale"));
const form=html.match(/<form[^>]*>(.*?)<\/form>/s)[1];
const fields=[...form.matchAll(/<input[^>]+>/g)].map(([tag])=>["name","value"].map(attr=>
  (tag.match(new RegExp(attr+'="([^"]*)"'))?.[1]||"").replaceAll("&quot;",'"').replaceAll("&amp;","&")));
assert.ok(fields.length);
function join(){
  const body=new FormData();
  for(const [name,value] of fields) body.append(name,value);
  return fetch(base+path,{method:"POST",body,headers:{origin:base},redirect:"manual"});
}
const pair=await Promise.all([join(),join()]);
for(const r of pair){
  assert.equal(r.status,303);
  assert.equal(r.headers.get("location"),path);
}
const cookies=pair.map(r=>r.headers.get("set-cookie").split(";")[0]);
assert.equal(cookies[0],cookies[1]);
const result=await (await get(path,cookies[0])).text();
assert.ok(result.includes("Practice member #") && result.includes("Hari") && result.includes("Signup earns no commission"));
assert.ok(!result.includes("@example.test")&&!result.includes("Try free signup"));
console.log("PASS signed-out Hari signup, duplicate submission, confirmation, invalid slug and protected owner pages");
