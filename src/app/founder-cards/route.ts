import { requireCurrentUser } from "@/lib/auth/current-user";
import { Role } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { manageCard } from "@/modules/membership/cards";
import { studio } from "./studio";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private,no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff"};
export async function GET(){
  const actor=await requireCurrentUser();
  if(actor.role!==Role.OWNER_ADMIN)return new Response(null,{status:403,headers});
  return new Response(studio.replace("__MODE__",env.APP_ENV==="production"?"PRODUCTION":"TEST ONLY"),{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
export async function POST(request:Request){
  const actor=await requireCurrentUser();
  if(actor.role!==Role.OWNER_ADMIN || request.headers.get("origin")!==new URL(env.APP_URL).origin || request.headers.get("content-type")!=="application/json")return new Response(null,{status:403,headers});
  try{return Response.json(await manageCard(actor,await request.json()),{headers})}
  catch{return Response.json({error:"Check verified details, assignment and active card status."},{status:409,headers})}
}
