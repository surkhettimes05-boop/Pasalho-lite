"use server";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { control } from "@/modules/inventory/control";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { BusinessError } from "@/lib/business-error";

export async function submitControl(form:FormData){
  const actor=await requireCurrentUser();
  const data=Object.fromEntries(form);
  const query=new URLSearchParams({sku:String(data.sku??""),supplier:String(data.supplierId??"")});
  const receipt=String(data.receipt??"");
  if(!data.lotId) delete data.lotId;
  try{
    await control(actor,data);
    query.set("saved","1");
  }catch(e){
    query.set("error",e instanceof BusinessError?e.message:"Check quantities, duplicate codes, role and current record status.");
  }
  for(const route of ["/stock-control","/inventory","/receiving","/pos"])revalidatePath(route);
  if(receipt && /^[a-f0-9-]{36}$/.test(receipt)) redirect("/receiving/"+receipt+"?"+query);
  redirect("/stock-control?"+query);
}
