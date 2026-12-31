"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Role } from "@/generated/prisma/client";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { assertRole } from "@/lib/auth/authorization";
import { BusinessError } from "@/lib/business-error";
import { createOffer, stopOffer, reconcile } from "@/modules/pos/checkout";

export async function manageCheckout(data: FormData) {
  const actor = await requireCurrentUser();
  assertRole(actor.role, [Role.OWNER_ADMIN]);
  const field = (name: string) => String(data.get(name) ?? "").trim();
  const query = new URLSearchParams();
  try {
    switch (field("action")) {
      case "stop":
        await stopOffer(actor, field("id"));
        query.set("notice", "Offer stopped.");
        break;
      case "create":
        await createOffer(actor, {
          id: field("id"),
          name: field("name"),
          sku: field("sku"),
          companion: field("companion"),
          supplierId: field("supplierId") || undefined,
          minQty: field("minQty"),
          discount: field("discount"),
          startsAt: field("startsAt") + ":00+05:45",
          endsAt: field("endsAt") + ":00+05:45",
        });
        query.set("notice", "Offer saved.");
        break;
      case "statement": {
        const file = data.get("file");
        if (file instanceof File && file.size > 150000)
          throw new BusinessError("IMPORT", "Use a statement up to 150 KB.");
        const result = await reconcile(
          actor,
          field("day"),
          file instanceof File && file.size
            ? await file.text()
            : field("statement"),
        );
        query.set("day", field("day"));
        query.set(
          "notice",
          "Statement processed. Exceptions " +
            result.exceptions +
            " · duplicates " +
            result.duplicates,
        );
        break;
      }
      default:
        throw new Error("Unknown operation");
    }
  } catch (e) {
    query.set(
      "error",
      e instanceof BusinessError
        ? e.message
        : "Could not save. Check identifiers, dates and amounts, then refresh and retry.",
    );
  }
  revalidatePath("/checkout-control");
  redirect("/checkout-control?" + query);
}
