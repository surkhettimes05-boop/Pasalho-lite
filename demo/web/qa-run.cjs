// Isolated QA checkout. Website founding and verifier modules from review 83d71e4.
// Fastify inject exercises routes in process. No public test authentication endpoint.
const fs=require("node:fs"),assert=require("node:assert/strict");
const target=new URL(process.env.DATABASE_URL);
assert(process.env.APP_ENV==='staging' && process.env.PASALHO_DEMO==='sandbox-only' &&
 target.hostname==='127.0.0.1' && target.port==='55435' && target.pathname==='/pasalho_sandbox');
const db=require('./database/connection.ts').getPool(),q=(sql,args)=>db.query(sql,args);
const {findOrCreateFirebaseGoogleCustomer}=require('./services/firebaseCustomerIdentityService.ts');
const fastify=require("fastify")();
async function initialize(){
await q(`create table customers(id uuid primary key default gen_random_uuid(),preferred_name text, enrollment_source text,enrollment_channel text,enrolled_by text,status text default 'ACTIVE',verification_status text,email text,deleted_at timestamptz);
create table customer_external_identities(customer_id uuid, provider text, provider_subject text,email text,email_verified boolean, display_name text,avatar_url text,last_login_at timestamptz);
create table customer_audit_log(customer_id uuid,entity_type text,entity_id uuid,action text,new_values jsonb,performed_by text);
create table web_orders(id uuid primary key,status text,payment_status text);`);
for(let f of fs.readdirSync(__dirname+'/database').filter(f=>f.endsWith('.sql')).sort())await q(fs.readFileSync(__dirname+'/database/'+f,'utf8'));
await q("insert into creators(creator_code,display_name,referral_slug,created_by,contact_phone,contact_email) values('PAS-HARI','Hari','hari','qa','+9779812345678','hari@example.test')");
 await q(`INSERT INTO "Creator"(id,code,name,phone,"updatedAt") VALUES(gen_random_uuid(),'PAS-HARI','Hari','+9779812345678',now())`);
}
async function signup(mode){
 const linked=mode!=='direct';
 const phone={direct:'9800000202',linked:'9800000201',initialize:'9800000203'}[mode];
 assert(phone);
 await fastify.register(require('@fastify/cookie'));
 for(const fn of [require("./routes/founding.ts").publicFoundingRoutes,require('./routes/founding.ts').foundingRoutes, require('./routes/creatorAttribution.ts').creatorAttributionRoutes])
   await fastify.register(fn,{prefix:'/api'});
 if(mode==='initialize'){
   const {rows}=await q("select slot from founder_public_slots('FOUNDING_1000',1000) order by slot");
   const expected=Array.from({length:926},(_,i)=>75+i).filter(n=>n!==555&&n!==777);
   assert.deepEqual(rows.map(r=>r.slot),expected);
   const status=(await fastify.inject({method:'GET',url:'/api/founders/status'})).json();
   assert.equal(status.joined,0);
   assert.equal(status.remaining,924);
   console.log('PASS 924 public numbers from 0075 through 1000, skipping 0555 and 0777');
 }
 let token;
 if(linked){
   const visit=await fastify.inject({method:'GET',url:'/api/public/creators/hari/visit?next=/founding-1000'});
   token=visit.cookies.find(c=>c.name==='pasalho_creator_referral')?.value;
   assert(token);
 }
 const {customerId}=await findOrCreateFirebaseGoogleCustomer({emailVerified:true,email:mode+'@pasalho.test',subject:mode==="linked"?process.env.TEST_SUBJECT:mode},token);
 const response=await fastify.inject({method:'POST',url:'/api/founders/join',cookies:{fixture:customerId},headers:{'x-csrf-token':'test'},payload:{mobile:phone,display_name:mode,ward:'3'}});
 assert([200,201].includes(response.statusCode));
 const {pass,founder_number}=response.json().member;
 const sequence={initialize:1,direct:2,linked:3}[mode];
 assert.equal(founder_number,74+sequence);
 const status=(await fastify.inject({method:'GET',url:'/api/founders/status'})).json();
 assert.equal(status.joined,sequence);
 assert.equal(status.remaining,924-sequence);
 const retry=await fastify.inject({method:'POST',url:'/api/founders/join',cookies:{fixture:customerId},headers:{'x-csrf-token':'test'},payload:{mobile:phone,display_name:mode,ward:'3'}});
 assert.equal(retry.json().member?.pass,pass);
 assert.equal((await q('select count(*) from founding_members where customer_id=$1',[customerId])).rows[0].count,'1');
 const {readFounderPass}=require('../../src/modules/membership/founder.ts');
 assert.equal(readFounderPass(pass,'+977'+phone).code,linked?'PAS-HARI':null);
 return {pass,phone};
}
async function main(){
 const mode=process.argv[2];
 assert(['initialize','direct','linked'].includes(mode));
 if(mode==='initialize')await initialize();
 const result=await signup(mode);
 
 // Verify the stored password hash via the application's normal verification code.
 const {authenticateCredentials}=require('../../src/lib/auth/service.ts');
 const {prisma}=require('../../src/lib/db.ts');
 const owner=await authenticateCredentials('owner@pasalho.test',process.env.DEMO_LOGIN_CHECK);
 assert(owner?.role==='OWNER_ADMIN');
 const {createCustomer}=require('../../src/modules/customers/customer.service.ts');
 const {enrollLiteMember}=require('../../src/modules/membership/membership.service.ts');
 const {finalizeSale}=require('../../src/modules/pos/pos.service.ts');
 const customer=await createCustomer(owner,{name:'QA '+mode,phone:result.phone,notes:''});
 await enrollLiteMember(owner,{customerId:customer.id,tier:'FOUNDING_1000',creatorCode:null,founderPass:result.pass,phoneVerified:true,verificationMethod:'IN_PERSON',verificationNote:'Synthetic startup check'});
 if(mode==='direct'){
   const cards=require('./cards.cjs');
   await cards.init();
   const issue=()=>cards.issue('0076','QA direct','+977'+result.phone);
   await assert.rejects(cards.issue('0001','QA direct','+977'+result.phone));
   await assert.rejects(cards.issue('0076','Wrong name','+977'+result.phone));
   const issued=await issue();
   await assert.rejects(issue());
   const quote=await cards.quote(issued.token,owner);
   assert.equal(quote.number,'0076');
   assert.equal(quote.name,'QA direct');
   assert.equal(quote.sku,'D0002');
   assert.equal(await cards.revoke('0076'),true);
   await assert.rejects(cards.resolve(issued.token));
   console.log('PASS 0076 founder QR, reserved slot, identity match, duplicate, Lite POS pricing, revocation');
 }
 const product=await prisma.product.findUniqueOrThrow({where:{sku:'D0002'}});
 const input={customerId:customer.id,idempotencyKey:'staging-sale-check-'+mode,paymentMethod:'CASH',items:[{productId:product.id,quantity:'1'}]};
 const {sale}=await finalizeSale(owner,input);
 assert.equal((await finalizeSale(owner,input)).sale.id,sale.id);
 const rows=await prisma.creatorCommissionEntry.findMany({where:{sourceId:sale.id}});
 assert.equal(rows.length,mode==='direct'?0:1);
 if(mode==='direct'){console.log('PASS direct sale and replay with zero commission'); await prisma.$disconnect(); return;}
 assert.equal(rows[0].amount.toFixed(2),'2.90');
 console.log('PASS owner authentication, website referral, Lite enrollment, NPR 290 sale, replay and NPR 2.90 commission');
 await prisma.$disconnect();
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e.name,e.code,e.message?.slice(0,320));process.exit(1)});
