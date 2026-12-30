"use server";
import {assertRole} from "@/lib/auth/authorization";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/db";
import { createCreator, saveMemberPriceRule } from "@/modules/membership/membership.service";
import { BusinessError } from "@/lib/business-error";
import { Prisma } from "@/generated/prisma/client";

const value = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
const errorCode = (error: unknown) => error instanceof BusinessError ? error.code : "INVALID_INPUT";

export async function createCreatorAction(data: FormData) {
  const actor = await requireCurrentUser();
  assertRole(actor.role,["OWNER_ADMIN"]);
  try {
    await createCreator(actor, { code: value(data, "code"), name: value(data, "name"), phone: value(data, "phone") });
  } catch (error) {
    redirect(`/member-pricing?error=${encodeURIComponent(errorCode(error))}`);
  }
  revalidatePath("/member-pricing");
  redirect("/member-pricing?success=creator-created");
}

export async function saveMemberPriceRuleAction(data: FormData) {
  const actor = await requireCurrentUser();
  assertRole(actor.role,["OWNER_ADMIN"]);
  try {
    const product = await prisma.product.findUnique({ where: { sku: value(data, "sku") } });
    if (!product) throw new BusinessError("PRODUCT_NOT_AVAILABLE", "SKU not found.");
    await saveMemberPriceRule(actor, {
      productId: product.id,
      tier: value(data, "tier"),
      channel: value(data, "channel"),
      memberPrice: new Prisma.Decimal(value(data, "memberPrice")).toFixed(2),
      startsAt: `${value(data, "startsAt")}:00+05:45`,
      endsAt: `${value(data, "endsAt")}:00+05:45`,
      active: data.get("active") === "on",
    });
  } catch (error) {
    redirect(`/member-pricing?error=${encodeURIComponent(errorCode(error))}`);
  }
  revalidatePath("/member-pricing");
  redirect("/member-pricing?success=price-saved");
}
