import { Prisma } from "@/generated/prisma/client";

// The pg adapter can surface COMMIT failures directly instead of wrapping them in P2034.
// Never infer rollback from a disconnect, timeout or a message string.
export function rolledBackForContention(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  )
    return true;
  if (
    !(error instanceof Error) ||
    !error.cause ||
    typeof error.cause !== "object"
  )
    return false;
  const cause = error.cause as { kind?: string; originalCode?: string };
  return (
    cause.kind === "TransactionWriteConflict" &&
    (cause.originalCode === "40001" || cause.originalCode === "40P01")
  );
}

export async function contentionDelay(attempt: number) {
  const base = 10 * 2 ** attempt;
  await new Promise((resolve) =>
    setTimeout(resolve, base + Math.random() * base),
  );
}
