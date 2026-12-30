import { getCurrentUser } from "@/lib/auth/current-user";
import { authorizeExport } from "@/modules/daily-close/export";
import { parseOperatingDate } from "@/lib/time";

export async function GET(req:Request) {
  const user=await getCurrentUser();
  if(user?.role!=="OWNER_ADMIN") return new Response(null,{status:403});
  const day=new URL(req.url).searchParams.get("day") ?? "";
  try {parseOperatingDate(day);} catch {return new Response(null,{status:400});}
  const rows=await authorizeExport(user,day);
  const body=rows.map(r=>[r.register,r.startedAt.toISOString(),r.endedAt?.toISOString(),
    r.opening.toFixed(2),r.expected?.toFixed(2),r.counted?.toFixed(2),r.approvedAt?.toISOString()].join(","));
  return new Response(["register,start_utc,end_utc,opening,expected,counted,approved_utc",...body].join("\r\n"),
    {headers:{"Content-Type":"text/csv","Cache-Control":"private, no-store","Content-Disposition":'attachment; filename="drawer-'+day+'.csv"'}});
}
