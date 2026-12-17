"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { configureReviewBuyer, configureReviewProfile, recordReviewReprint } from "@/modules/fiscal/fiscal-review-operations";

export async function prepareReviewReprintAction(formData: FormData) {
  const actor = await requireCurrentUser();
  const id = String(formData.get("invoiceId") ?? "");
  const template = String(formData.get("template") ?? "");
  if (!["58mm", "80mm", "a4"].includes(template)) redirect("/fiscal-review?error=INVALID_TEMPLATE");
  await recordReviewReprint(actor, id, template as "58mm" | "80mm" | "a4");
  redirect(`/api/fiscal-review/invoices/${encodeURIComponent(id)}?format=${template}`);
}

export async function configureReviewProfileAction(formData: FormData) {
  const actor = await requireCurrentUser();
  const value = (name: string) => String(formData.get(name) ?? "");
  await configureReviewProfile(actor, { storeLocationId: value("storeLocationId"), sellerName: value("sellerName"),
    sellerPan: value("sellerPan"), sellerVat: value("sellerVat"), branchLabel: value("branchLabel"),
    fiscalYearLabel: value("fiscalYearLabel"), address: value("address"), phone: value("phone") });
  revalidatePath("/fiscal-review");
  redirect("/fiscal-review?profile=saved");
}

export async function configureReviewBuyerAction(formData: FormData) {
  const actor = await requireCurrentUser();
  await configureReviewBuyer(actor, String(formData.get("customerId") ?? ""),
    String(formData.get("pan") ?? ""), String(formData.get("vat") ?? ""));
  revalidatePath("/fiscal-review");
  redirect("/fiscal-review?buyer=saved");
}
