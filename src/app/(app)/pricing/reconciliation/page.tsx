import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { redirect } from "next/navigation";

export default async function PricingReconciliationPage() {
  await requirePageRole([Role.OWNER_ADMIN]);
  redirect("/member-pricing");
}
