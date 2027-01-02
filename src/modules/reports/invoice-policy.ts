// External billing reconciliation only. A link is not proof of IRD acceptance.
export function requiresInvoiceLinks(setting: string | undefined) {
  if (setting === undefined || setting === "false") return false;
  if (setting === "true") return true;
  throw new Error("REQUIRE_INVOICE_LINKS must be true or false.");
}

export function sameInvoiceLink(
  prior: { source: string; external: string },
  source: string,
  external: string,
) {
  return prior.source === source && prior.external === external;
}
