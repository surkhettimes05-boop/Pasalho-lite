import {expect,it,vi} from "vitest";
import {requireCurrentUser,getCurrentUser} from "@/lib/auth/current-user";
import {adjustInventoryAction} from "@/app/(app)/inventory/actions";
import {saveMemberPriceRuleAction} from "@/app/(app)/member-pricing/actions";
import {reopenDailyCloseAction,shiftAction} from "@/app/(app)/daily-close/actions";
import {processReturnAction} from "@/app/(app)/returns/actions";
import {GET} from "@/app/(app)/daily-close/export/route";

vi.mock("@/lib/auth/current-user",()=>({requireCurrentUser:vi.fn(),getCurrentUser:vi.fn()}));
vi.mock("next/navigation",()=>({redirect:(url:string)=>{throw new Error(url);}}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));

for(const role of ["WAREHOUSE_STAFF","CASHIER_STORE","OWNER_ADMIN"] as const){
  it("checks register actions before processing input for "+role,async()=>{
    const actor={role,id:"test",name:"Staff",email:"test@example.test"};
    vi.mocked(requireCurrentUser).mockResolvedValue(actor);
    vi.mocked(getCurrentUser).mockResolvedValue(actor);
    const denied={code:"UNAUTHORIZED_ACTION"};
    const form=new FormData();
    for(const action of [adjustInventoryAction,reopenDailyCloseAction,saveMemberPriceRuleAction]){
      if(role!=="OWNER_ADMIN") await expect(action(form)).rejects.toMatchObject(denied);
    }
    if(role==="WAREHOUSE_STAFF") await expect(processReturnAction(form)).rejects.toMatchObject(denied);
    else await expect(processReturnAction(form)).rejects.toThrow("INVALID_RETURN_INPUT");
    const response=await GET(new Request("http://localhost/daily-close/export?day=invalid"));
    expect(response.status).toBe(role==="OWNER_ADMIN"?400:403);
    if(role!=="OWNER_ADMIN"){
      form.set("action","approve");
      form.set("id","64ef1111-1111-4111-8111-111111111111");
      await expect(shiftAction(form)).rejects.toThrow("DAILY_CLOSE_FAILED");
    }
  });
}
