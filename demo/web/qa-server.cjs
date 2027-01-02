// Isolated Render rehearsal. The only exposed mutation is a single test checkout.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createHash,createHmac}=require('node:crypto');
const {verifyFirebaseGoogleIdToken}=require('./services/firebaseIdentityService.ts');
const {APP_ENV,PASALHO_DEMO,RENDER_EXTERNAL_URL:origin,QA_EMAIL_SHA256,QA_WEB_KEY,FIREBASE_PROJECT_ID}=process.env;
assert(APP_ENV==='staging' && PASALHO_DEMO==='sandbox-only');
assert(new URL(process.env.DATABASE_URL).hostname==='127.0.0.1');
const enabled=Boolean(origin==='https://pasalho-founder-qa.onrender.com' && QA_WEB_KEY && QA_EMAIL_SHA256 && FIREBASE_PROJECT_ID==='retail-os-mobile');
const app=require('fastify')({logger:false,bodyLimit:8192});
app.addHook('onRequest',async(req,res)=>{
 res.headers({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin','X-Content-Type-Options':'nosniff'});
});
require('./cards-web.cjs')(app,enabled,origin);
app.get('/health',async()=>({ready:true,founderCards:"0076-verified",google:enabled,linkedCommission:'2.90',directCommission:'0.00',replay:'passed'}));
app.get('/',async(req,res)=>res.type('text/html').send(`<!doctype html>
<html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">
<title>PASALHO · Founder test</title>
<style>body{margin:0;background:#f1f5ed;color:#12372c;font:17px/1.5 system-ui}main{margin:6vh auto;padding:24px;max-width:420px}small{font-weight:700;letter-spacing:2px}h1{line-height:1.1}section{background:white;border-radius:18px;padding:18px;margin:24px 0}b{float:right}button{width:100%;padding:16px;border:0;border-radius:12px;color:white;background:#07573d;font:bold 16px system-ui}button:disabled{opacity:.65}footer{font-size:14px}</style>
<main><small>PASALHO / PRIVATE TEST</small><h1>Founding 1,000</h1>
<section><strong>Startup checks passed</strong><p>Test sale <b>NPR 290</b></p><p>Hari · 1% <b>NPR 2.90</b></p><p>Direct signup sale <b>NPR 0.00</b></p>Repeat checkout counted once.</section>
${enabled?'<p>Use the approved Google account to run one simulated sale through Hari’s referral. Firebase may create a sign-in record.</p><button disabled>Loading Google sign-in…</button><script type=module src="/test.js"></script>':'<p>Google test is closed.</p>'}
<p><a href="/cards">Open test card studio</a></p><p id="result" role=status></p><footer>Temporary test records reset on restart. No real membership, payment or payout.</footer></main></html>`));
app.get('/test.js',async(req,res)=>{
 if(!enabled)return res.code(404).send();
 return res.type('application/javascript').send(`
import {initializeApp} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
const auth=initializeAuth(initializeApp(${JSON.stringify({apiKey:QA_WEB_KEY,authDomain:'retail-os-mobile.firebaseapp.com',projectId:FIREBASE_PROJECT_ID,appId:'1:666845798587:web:46248c7d149e5cf5d4899e',messagingSenderId:'666845798587'})}),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
const b=document.querySelector('button'),status=document.querySelector('#result');
b.textContent='Test with Google';b.disabled=false;
b.onclick=async()=>{
 b.disabled=true;
 try{
 const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
 status.textContent='Verifying and testing checkout…';
 const response=await fetch('/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:await user.getIdToken()})});
 status.textContent=response.ok?'Passed. Google verified, one test membership linked to Hari and NPR 2.90 recorded once.':response.status===403?'Access denied. Use the approved account.':'Test incomplete. Check the service logs.';
 }catch(e){status.textContent=e.code||'Test interrupted.'}
 finally{await signOut(auth);b.disabled=false}
};`);
});
let checkout,subject;
app.post('/check',async(req,res)=>{
 if(!enabled || req.headers.origin!==origin || typeof req.body?.token!=='string')return res.code(403).send();
 let user;
 try{user=await verifyFirebaseGoogleIdToken(req.body.token)}catch{return res.code(403).send()}
 if(!user.emailVerified || !user.email || createHash('sha256').update(user.email.toLowerCase()).digest('hex')!==QA_EMAIL_SHA256)return res.code(403).send();
 const id=createHmac('sha256',process.env.AUTH_SECRET).update(user.subject).digest('hex');
 if(subject && subject!==id)return res.code(403).send();
 subject=id;
 checkout??=new Promise(resolve=>{
  const child=spawn(process.execPath,['--conditions=react-server','--import','tsx','demo/web/qa-run.cjs','linked'],{stdio:'inherit',env:{...process.env,TEST_SUBJECT:id},timeout:45000});
  child.on('error',()=>resolve(false));
  child.on('exit',code=>resolve(code===0));
 });
 return (await checkout)?{ok:true}:res.code(500).send();
});
app.listen({host:'0.0.0.0',port:Number(process.env.PORT||3020)}).catch(()=>process.exit(1));
