import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {randomUUID} from "node:crypto";
import {redirect,notFound} from "next/navigation";
import {Role} from "@/generated/prisma/client";
import {prisma} from "@/lib/db";
import {requirePageRole} from "@/lib/auth/require-role";
import {createCustomer} from "@/modules/customers/customer.service";
import {enrollLiteMember} from "@/modules/membership/membership.service";
import {finalizeSale} from "@/modules/pos/pos.service";
import {Submit} from "./submit";
import styles from "./practice.module.css";

export const dynamic="force-dynamic";
const modes=["linked","direct"] as const;
const phone={linked:"9800000201",direct:"9800000202"};
const names={linked:"Maya",direct:"Ravi"};
async function guard(){
 if(process.env.APP_ENV!=="staging"||process.env.PASALHO_DEMO!=="sandbox-only"||!process.env.FOUNDER_PASS_SECRET)notFound();
 return requirePageRole([Role.OWNER_ADMIN]);
}
async function practice(data:FormData){
 "use server";
 const actor=await guard();
 const mode=data.get("mode");
 if(mode!=="direct"&&mode!=="linked")notFound();
 const op=data.get("op");
 try {
 let customer=await prisma.customer.findUnique({where:{phoneNormalized:"+977"+phone[mode]}});
 if(op==="join"&&!customer?.membershipNumber){
  const {stdout}=await promisify(execFile)(process.execPath,["--conditions=react-server","--import","tsx","demo/web/run.cjs",mode],{timeout:30000});
  const proof=JSON.parse(stdout);
  if(proof.phone!==phone[mode])throw Error("Wrong shopper");
  customer??=await createCustomer(actor,{name:names[mode]+" Practice",phone:proof.phone,notes:"Synthetic signup"});
  await enrollLiteMember(actor,{customerId:customer.id,tier:"FOUNDING_1000",creatorCode:null,founderPass:proof.pass,phoneVerified:true,verificationMethod:"IN_PERSON",verificationNote:"Simulated staging identity"});
 }else if(op==="buy"&&customer?.membershipNumber){
  const key=String(data.get("key"));
  if(!/^[0-9a-f-]{36}$/.test(key))notFound();
  const product=await prisma.product.findUniqueOrThrow({where:{sku:"D0001"}});
  await finalizeSale(actor,{customerId:customer.id,idempotencyKey:"practice-"+mode+"-"+key,paymentMethod:"CASH",items:[{productId:product.id,quantity:"1"}]});
 }
 }catch(err){
 console.error("Practice step failed",mode,op,err instanceof Error?err.name:"unknown");
 redirect("/practice?error=1");
 }
 redirect("/practice?done="+mode);
}
export default async function Practice({searchParams}:{searchParams:Promise<{error?:string,done?:string}>}){
 await guard();
 const params=await searchParams;
 const cards=await Promise.all(modes.map(async mode=>{
 const c=await prisma.customer.findUnique({where:{phoneNormalized:"+977"+phone[mode]},include:{creator:true}});
 const sales=c?await prisma.sale.findMany({where:{customerId:c.id,idempotencyKey:{startsWith:"practice-"+mode+"-"}},orderBy:{finalizedAt:"desc"}}):[];
 const earned=sales.length?await prisma.creatorCommissionEntry.aggregate({where:{sourceType:"SALE",customerId:c?.id,OR:[{sourceId:{in:sales.map(s=>s.id)}},{originSourceId:{in:sales.map(s=>s.id)}}]},_sum:{amount:true}}):null;
 return <section key={mode} className={styles.card}>
 <small>{mode==="linked"?"01   /   HARI’S REFERRAL LINK":"02   /   DIRECT SIGNUP"}</small>
 <h2>{names[mode]} {c?.membershipNumber&&<span>Member #{c.membershipNumber}</span>}</h2>
 <p>{c?.membershipNumber?("Creator · "+(c.creator?.name??"None")):mode==="linked"?"Join through Hari’s link to earn him 1% on eligible purchases for 12 months.":"Join without a creator to compare the same purchase."}</p>
 <div className={styles.row}><div>Practice sales<strong>{sales.length}</strong></div><div>Commission<strong>Rs {earned?._sum.amount?.toFixed(2)??"0.00"}</strong></div></div>
 <form action={practice}>
 <input type="hidden" name="mode" value={mode}/><input type="hidden" name="key" value={randomUUID()}/>
 <input type="hidden" name="op" value={c?.membershipNumber?"buy":"join"}/>
 <Submit label={c?.membershipNumber?"Sell rice · Rs 150":mode==="linked"?"Join through Hari’s link":"Join directly"}/>
 </form>
 {sales[0]&&<a href={"/pos/"+sales[0].id}>Last receipt · {sales[0].receiptNumber}</a>}
 {params.done===mode&&<p role="status">{sales.length?"Sale recorded. Check the commission above.":"Website pass verified in Lite. Try a sale."}</p>}
 </section>
 }));
 return <main className={styles.main}><small>PASALHO LITE　 /　 PRACTICE STORE</small><h1>Founding 1,000</h1>
 <p><a href="/creators">Creator management →</a> · <a href="/creator">View Hari’s dashboard →</a></p>
 <p>Compare two shoppers buying the same 1 kg bag of rice. Each tap records one practice sale after signup.</p>
 {params.error&&<p role="alert">Could not finish. Check the sale count before trying again.</p>}
 {cards}
 <a href="/">Open store dashboard →</a>
 <p>Fictional shoppers. Google sign-in and phone checks are simulated. Only sales made here count above. Data resets when the server restarts.</p></main>;
}
