"use server";

import { revalidatePath } from "next/cache";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { addCbmsManualReview } from "@/modules/cbms/cbms-review.service";

export async function recordCbmsReviewAction(formData: FormData) {
  const actor = await requireCurrentUser();
  await addCbmsManualReview(actor, String(formData.get("outboxId") ?? ""), String(formData.get("reason") ?? ""));
  revalidatePath("/fiscal-review/cbms");
}
