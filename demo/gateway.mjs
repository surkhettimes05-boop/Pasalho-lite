// Staging only. Bind before the temporary database starts and never queue writes.
import http from "node:http";
import {setTimeout as delay} from "node:timers/promises";
if(process.env.APP_ENV!=="staging"||process.env.PASALHO_DEMO!=="sandbox-only")throw Error("Practice store only");
const port=Number(process.env.PORT||3020);
const upstream=port===3021?3022:3021;
const started=Date.now();
let ready=false;
function pending(request,response){
 const path=request.url.split("?")[0];
 const page=["GET","HEAD"].includes(request.method)&&!path.startsWith("/api/")&&!path.startsWith("/_next/")&&!request.headers.rsc&&(path==="/login"||request.headers.accept?.includes("text/html"));
 const seconds=Math.floor((Date.now()-started)/1000);
 const expired=seconds>210;
 response.writeHead(page&&!expired?200:503,{"Cache-Control":"no-store","Retry-After":"4","Content-Type":page?"text/html; charset=utf-8":"application/json","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});
 response.end(page?`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${expired?"":'<meta http-equiv="refresh" content="4">'}<title>Opening PASALHO Lite</title>
 <style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f2f6f2;color:#103b31;font:16px/1.5 system-ui}main{margin:20px;padding:28px;max-width:380px;background:white;border:1px solid #d7e3dc;border-radius:20px}small{font-weight:700;letter-spacing:.12em}h1{font-size:26px;line-height:1.25}progress{width:100%;accent-color:#12613e}a{color:#12613e}</style>
 <main><small>PASALHO LITE · PRACTICE</small><h1>${expired?"The store is taking longer than usual":"Preparing your practice store"}</h1>
 ${expired?"":'<progress aria-label="Starting store"></progress>'}<p>${expired?"Try opening the store again in a minute.":"The demo is starting and checking its sample data. This page refreshes automatically."}</p><p>${seconds} seconds elapsed</p><a href="/login">Check sign-in</a></main></html>`:JSON.stringify({status:"starting"}));
}
const server=http.createServer((req,res)=>{
 if(!ready && req.method==="POST" && req.url==="/login/session"){
   req.resume();
   res.writeHead(303,{Location:"/login?error=restart","Cache-Control":"no-store"});
   return res.end();
 }
 if(!ready)return pending(req,res);
 const out=http.request({hostname:"127.0.0.1",port:upstream,path:req.url,method:req.method,headers:req.headers},incoming=>{
 res.writeHead(incoming.statusCode,incoming.headers);
 incoming.on("error",()=>res.destroy());
 incoming.pipe(res);
 });
 out.on("error",()=>{
 if(res.headersSent)return res.destroy();
 res.writeHead(503,{"Cache-Control":"no-store","Content-Type":"text/plain"});
 res.end("Practice service unavailable. Check the last receipt before retrying any sale.");
 });
 res.on("close",()=>{if(!res.writableEnded)out.destroy()});
 req.pipe(out);
});
server.listen(port,"0.0.0.0",()=>console.log("Practice startup page listening"));
async function probe(url,expected){
 const response=await fetch(url,{signal:AbortSignal.timeout(6000),redirect:"manual"});
 const body=await response.text();
 return response.status===expected && (!url.endsWith("/login") || body.includes('action="/login/session"'));
}
while(!ready){
 await delay(1500);
 try{
 ready=await probe("http://127.0.0.1:"+upstream+"/api/health",200)&&await probe("http://127.0.0.1:3877/api/internal/lite-creators",404)&&await probe("http://127.0.0.1:"+upstream+"/login",200);
 }catch{ready=false}
}
console.log("Practice login ready after",Date.now()-started,"ms");
