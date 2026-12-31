"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Role } from "@/generated/prisma/client";
import { requirePageRole } from "@/lib/auth/require-role";
import { BusinessError } from "@/lib/business-error";
import { book } from "@/modules/reports/books";
export async function record(data: FormData) {
  const actor = await requirePageRole([Role.OWNER_ADMIN]);
  const { from, to, tab, ...input } = Object.fromEntries(
    data.entries(),
  ) as Record<string, string>;
  const q = new URLSearchParams({ from, to, tab });
  try {
    await book(actor, from, to, input);
    q.set("saved", "1");
  } catch (e) {
    q.set(
      "error",
      e instanceof BusinessError
        ? e.message
        : "Check required fields, dates, amounts and duplicate references. Refresh before retrying.",
    );
  }
  revalidatePath("/finance");
  redirect("/finance?" + q);
}
