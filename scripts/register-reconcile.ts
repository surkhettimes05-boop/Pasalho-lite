import { Role } from "../src/generated/prisma/client";
import { prisma } from "../src/lib/db";
import { getNepalOperatingDateKey } from "../src/lib/time";
import { ownerReview } from "../src/modules/reports/owner-review";

// Run only as a trusted database job. Emit counts, never receipt details.
try {
  const day=getNepalOperatingDateKey();
  const report=await ownerReview(Role.OWNER_ADMIN,day,day);
  const stale=await prisma.cashierShift.count({where:{approvedAt:null,day:{lt:new Date(day+"T00:00:00Z")}}});
  const alerts={...report.issues,unapprovedPriorShifts:stale,missingCosts:report.summary.missing};
  console.log(JSON.stringify({day,alerts}));
  if(Object.values(alerts).some(n=>n>0)) process.exitCode=1;
} catch {
  console.error("Register reconciliation unavailable");
  process.exitCode=2;
} finally {
  await prisma.$disconnect();
}
