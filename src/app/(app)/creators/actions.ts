"use server";
import { requirePageRole } from "@/lib/auth/require-role";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  IdentityConflict,
  registerCreator,
  manageTransfer,
} from "@/modules/creator-commission/management";
import { BusinessError } from "@/lib/business-error";
import { ZodError } from "zod";

export async function saveCreator(data: FormData) {
  const actor = await requirePageRole(["OWNER_ADMIN"]);
  const q = new URLSearchParams();
  const adding = data.get("op") === "register";
  try {
    if (adding) {
      const creator = await registerCreator(actor, {
        name: data.get("name"),
        phone: data.get("phone"),
        email: data.get("email"),
      });
      q.set("id", creator.id);
    } else {
      q.set("id", String(data.get("id")));
      await manageTransfer(actor, Object.fromEntries(data.entries()));
    }
    q.set("saved", adding ? "creator" : "ledger");
  } catch (e) {
    q.set(
      "issue",
      e instanceof IdentityConflict
        ? "conflict"
        : e instanceof ZodError
          ? "invalid"
          : e instanceof BusinessError
            ? "balance"
            : adding
              ? "sync"
              : "transfer",
    );
  }
  revalidatePath("/creators");
  revalidatePath("/finance");
  redirect("/creators?" + q);
}
