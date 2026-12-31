"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { BusinessError } from "@/lib/business-error";
import { createCustomer } from "@/modules/customers/customer.service";
import { changeLiteMemberStatus, enrollLiteMember } from "@/modules/membership/membership.service";

function value(formData: FormData, key: string) {
  return String(formData.get(key) ?? "");
}

function errorCode(error: unknown) {
  if (error instanceof BusinessError) {
    return error.code;
  }

  if (error instanceof ZodError) {
    return "INVALID_CUSTOMER";
  }

  return "CUSTOMER_OPERATION_FAILED";
}

export async function createCustomerAction(formData: FormData) {
  const user = await requireCurrentUser();
  let customerId: string;

  try {
    const customer = await createCustomer(user, {
      phone: value(formData, "phone"),
      name: value(formData, "name"),
      notes: value(formData, "notes"),
    });

    customerId = customer.id;
  } catch (error) {
    redirect(
      `/customers?error=${encodeURIComponent(errorCode(error))}`,
    );
  }

  revalidatePath("/customers");
  redirect(`/customers/${customerId}?success=created`);
}

export async function enrollLiteMemberAction(
  formData: FormData,
) {
  const user = await requireCurrentUser();
  const customerId = value(formData, "customerId");

  try {
    await enrollLiteMember(user, {
      customerId,
      tier: value(formData, "tier"),
      creatorCode: null,
      founderPass: value(formData, "founderPass"),
      phoneVerified: formData.get("phoneVerified") === "on",
      verificationMethod: value(formData, "verificationMethod"),
      verificationNote: value(formData, "verificationNote"),
    });
  } catch (error) {
    redirect(
      `/customers/${encodeURIComponent(customerId)}?error=${encodeURIComponent(errorCode(error))}`,
    );
  }

  revalidatePath("/customers");
  revalidatePath(`/customers/${customerId}`);
  redirect(`/customers/${customerId}?success=member-enrolled`);
}

export async function changeLiteMemberStatusAction(formData: FormData) {
  const user = await requireCurrentUser();
  const customerId = value(formData, "customerId");
  try {
    await changeLiteMemberStatus(user, { customerId, status: value(formData, "status"), reason: value(formData, "reason") });
  } catch (error) {
    redirect(`/customers/${encodeURIComponent(customerId)}?error=${encodeURIComponent(errorCode(error))}`);
  }
  revalidatePath(`/customers/${customerId}`);
  redirect(`/customers/${customerId}?success=member-status-updated`);
}
