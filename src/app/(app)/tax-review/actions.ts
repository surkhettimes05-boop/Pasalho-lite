"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { TaxClassification } from "@/generated/prisma/client";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { createTaxRateVersion } from "@/modules/tax/tax-config.service";

export async function createReviewTaxRateAction(formData: FormData) {
  const user = await requireCurrentUser();
  const localDateTime = String(formData.get("effectiveAt") ?? "");
  const ratePercent = String(formData.get("ratePercent") ?? "");
  const evidence = String(formData.get("evidence") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localDateTime)) {
    redirect("/tax-review?error=INVALID_EFFECTIVE_DATE");
  }
  const effectiveFrom = new Date(`${localDateTime}:00+05:45`);
  if (!Number.isFinite(effectiveFrom.getTime()) ||
      new Date(effectiveFrom.getTime() + 345 * 60_000).toISOString().slice(0, 16) !== localDateTime) {
    redirect("/tax-review?error=INVALID_EFFECTIVE_DATE");
  }
  try {
    await createTaxRateVersion(user, {
      classification: TaxClassification.TAXABLE,
      effectiveFrom,
      ratePercent,
      evidence,
    });
  } catch {
    redirect("/tax-review?error=RATE_NOT_SAVED");
  }
  revalidatePath("/tax-review");
  redirect("/tax-review?success=rate-added");
}
