const {createHash}=require('node:crypto');
const cards=require('./cards.cjs');
const fs=require('node:fs');
const {authenticateCredentials}=require('../../src/lib/auth/service.ts');
const {verifyFirebaseGoogleIdToken}=require('./services/firebaseIdentityService.ts');
module.exports=function(app,enabled,origin){
 const body=fs.readFileSync(__dirname+'/cards.html','utf8');
 app.get('/cards',async(req,res)=>{
  if(!enabled)return res.code(403).send({error:'QA sign-in is disabled'});
  return res.type('text/html').send(body.replace('"FIREBASE_SETTINGS"',JSON.stringify({apiKey:process.env.QA_WEB_KEY,authDomain:'retail-os-mobile.firebaseapp.com',projectId:'retail-os-mobile',appId:'1:666845798587:web:46248c7d149e5cf5d4899e',messagingSenderId:'666845798587'})));
 });
 app.post('/cards/:action',async(req,res)=>{
  if(!enabled||req.headers.origin!==origin||typeof req.body?.auth!=='string')return res.code(403).send();
  try{
   const u=await verifyFirebaseGoogleIdToken(req.body.auth);
   if(!u.emailVerified||!u.email||createHash('sha256').update(u.email.toLowerCase()).digest('hex')!==process.env.QA_EMAIL_SHA256)return res.code(403).send();
  }catch{return res.code(403).send()}
  const {number,name,phone,token}=req.body;
  try{
   switch(req.params.action){
    case 'login':return {ok:true};
    case 'issue':{
     const m=await cards.issue(number,name,phone);
     const qr=require('qrcode-generator')(0,'Q');qr.addData(m.token);qr.make();
     const n=qr.getModuleCount();
     return {...m,grid:Array.from({length:n},(_,y)=>Array.from({length:n},(_,x)=>qr.isDark(y,x)?1:0).join(''))};
    }
    case 'scan':{
     const owner=await authenticateCredentials('owner@pasalho.test',process.env.DEMO_LOGIN_CHECK);
     if(owner?.role!=='OWNER_ADMIN')return res.code(403).send();
     return await cards.quote(token,owner);
    }
    case 'revoke':return {revoked:await cards.revoke(number)};
    default:return res.code(404).send();
   }
  }catch{return res.code(409).send({error:'Check the assignment, existing card or QR status.'})}
 });
};
