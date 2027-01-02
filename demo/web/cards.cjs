// Founder QA only. Never enroll, allocate, release holds or change a customer.
const {createHash,randomBytes,createHmac}=require('node:crypto');
const assert=require('node:assert/strict');
const target=new URL(process.env.DATABASE_URL);
assert(process.env.PASALHO_DEMO==='sandbox-only' && process.env.APP_ENV==='staging' &&
 target.hostname==='127.0.0.1' && target.port==='55435' && target.pathname==='/pasalho_sandbox');
const pool=require('./database/connection.ts').getPool();
const hash=v=>createHash('sha256').update(v).digest('hex');
const columns=`SELECT f.founder_number AS slot, c.id, c.name,c."membershipNumber" AS member,
 c."phoneNormalized" AS phone, f.mobile_digest AS digest
 FROM founding_members f JOIN customers w ON w.id=f.customer_id
 JOIN "FounderLink" l ON l.slot=f.founder_number
 JOIN "Customer" c ON c.id::text=l.customer::text
 WHERE f.campaign_key='FOUNDING_1000' AND NOT founder_number_held(f.founder_number)
 AND w.status='ACTIVE' AND w.verification_status='VERIFIED' AND w.deleted_at IS NULL
 AND c.active AND c."phoneVerifiedAt" IS NOT NULL AND c."membershipTier"='FOUNDING_1000'
 AND c."membershipStatus"='ACTIVE' AND c."membershipNumber" IS NOT NULL`;
async function init(){
 await pool.query('CREATE TABLE IF NOT EXISTS qa_card_keys(slot integer PRIMARY KEY CHECK(slot BETWEEN 1 AND 1000),customer text UNIQUE NOT NULL, digest text UNIQUE NOT NULL)');
}
function check(rows){
 const m=rows[0];
 if(rows.length!==1||!m.name||!m.phone||m.digest!==createHmac('sha256',process.env.FOUNDER_PASS_SECRET).update('mobile:'+m.phone).digest('hex'))throw Error('Unavailable');
 return m;
}
async function issue(n,name,phone){
 if(!/^\d{4}$/.test(n)||+n<1||+n>1000)throw Error('Invalid');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const m=check((await db.query(columns+' AND f.founder_number=$1 FOR UPDATE OF c,f,l,w',[Number(n)])).rows);
  if(name!==m.name||phone!==m.phone)throw Error('Mismatch');
  const token='PQA_'+randomBytes(32).toString('base64url');
  await db.query('INSERT INTO qa_card_keys VALUES($1,$2,$3)',[m.slot,m.id,hash(token)]);
  await db.query('COMMIT');
  return {token,name:m.name,number:n};
 }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
async function resolve(token){
 if(typeof token!=='string'||!/^PQA_[a-zA-Z0-9_-]{43}$/.test(token))throw Error('Invalid QR');
 return check((await pool.query(columns+' AND EXISTS(SELECT 1 FROM qa_card_keys k WHERE k.slot=f.founder_number AND k.customer=c.id::text AND k.digest=$1)',[hash(token)])).rows);
}
async function quote(token,actor){
 const m=await resolve(token);
 const pricing=require('../../src/modules/pricing/pricing.service.ts');
 const {prisma}=require('../../src/lib/db.ts');
 const snapshot=await pricing.getPosMembershipSnapshot(actor,m.id);
 if(snapshot.membershipNumber!==m.member||snapshot.membershipTier!=='FOUNDING_1000'||snapshot.membershipStatus!=='ACTIVE')throw Error('Identity mismatch');
 const item=await prisma.product.findUniqueOrThrow({where:{sku:'D0002'}});
 const result=await pricing.quotePosPricing(actor,{customerId:m.id,items:[{productId:item.id,quantity:'1'}]});
 if(result.customerReference!==m.id||result.membershipStatus!=='ACTIVE'||result.membershipTier!=='FOUNDING_1000')throw Error('Quote rejected');
 return {number:String(m.slot).padStart(4,'0'),name:m.name,sku:item.sku,discount:result.discountTotal,total:result.finalTotal};
}
async function revoke(slot){
 if(!/^\d{4}$/.test(slot))throw Error('Invalid number');
 return (await pool.query('DELETE FROM qa_card_keys WHERE slot=$1',[Number(slot)])).rowCount===1;
}
module.exports={init,issue,resolve,quote,revoke};
