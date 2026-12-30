"use server";
import {assertRole} from "@/lib/auth/authorization";
import {changeShift,units} from "@/modules/daily-close/shifts";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { BusinessError } from "@/lib/business-error";
import {
  closeOperatingDay,
  reopenDailyClose,
} from "@/modules/daily-close/daily-close.service";

function value(formData: FormData, key: string) {
  return String(formData.get(key) ?? "");
}

function errorCode(error: unknown) {
  if (error instanceof BusinessError) return error.code;
  if (error instanceof ZodError) return "INVALID_DAILY_CLOSE";
  return "DAILY_CLOSE_FAILED";
}

export async function closeOperatingDayAction(formData: FormData) {
  const user = await requireCurrentUser();
  const operatingDate = value(formData, "operatingDate");
  let closeId: string;

  try {
    const close = await closeOperatingDay(user, {
      operatingDate,
      actualCash: value(formData, "actualCash"),
      terminalChecks: formData.getAll("checkedTerminal").map(String),
      pieces: value(formData, "counting") === "yes"
        ? [1000,500,100,50,20,10,5,2,1].map(unit=>Number(value(formData, "pieces_" + unit)))
        : undefined,
      notes: value(formData, "notes"),
      idempotencyKey: value(formData, "idempotencyKey"),
    });
    closeId = close.id;
  } catch (error) {
    redirect(
      `/daily-close?date=${operatingDate}&error=${encodeURIComponent(errorCode(error))}`,
    );
  }

  revalidatePath("/daily-close");
  revalidatePath("/cash");
  redirect(`/daily-close/${closeId}?success=closed`);
}

export async function reopenDailyCloseAction(formData: FormData) {
  const user = await requireCurrentUser();
  assertRole(user.role,["OWNER_ADMIN"]);
  const closeId = value(formData, "closeId");

  try {
    await reopenDailyClose(user, {
      closeId,
      reason: value(formData, "reason"),
      idempotencyKey: value(formData, "idempotencyKey"),
    });
  } catch (error) {
    redirect(
      `/daily-close/${closeId}?error=${encodeURIComponent(errorCode(error))}`,
    );
  }

  revalidatePath("/daily-close");
  revalidatePath("/cash");
  redirect(`/daily-close/${closeId}?success=reopened`);
}

export async function shiftAction(data:FormData) {
  const actor=await requireCurrentUser();
  const action=value(data,"action");
  const day=value(data,"day");
  try {
    await changeShift(actor,{action,day,id:value(data,"id"),opening:value(data,"opening"),
      reason:value(data,"reason"),pieces:units.map(unit=>Number(value(data,"pieces_"+unit)))});
  } catch(error) {
    redirect("/daily-close?date="+encodeURIComponent(day)+"&error="+encodeURIComponent(errorCode(error)));
  }
  revalidatePath("/daily-close");
  redirect("/daily-close?date="+encodeURIComponent(day));
}
