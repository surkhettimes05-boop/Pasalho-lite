import "server-only";
import { notFound } from "next/navigation";
import { requirePageRole } from "@/lib/auth/require-role";
export async function owner() {
  if (
    process.env.APP_ENV !== "staging" ||
    process.env.PASALHO_DEMO !== "sandbox-only" ||
    !process.env.LITE_CREATOR_TOKEN
  )
    notFound();
  return requirePageRole(["OWNER_ADMIN"]);
}
export async function practiceRequest(
  slug: string,
  op: "view" | "join",
  key?: string,
) {
  await owner();
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(slug)) notFound();
  const result = await fetch("http://127.0.0.1:3877/practice", {
    method: "POST",
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + process.env.LITE_CREATOR_TOKEN,
    },
    body: JSON.stringify({ slug, op, key }),
    signal: AbortSignal.timeout(15000),
  });
  if (result.status === 404) notFound();
  if (!result.ok) throw Error("Practice request unavailable");
  return result.json();
}
