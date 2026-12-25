// Manual import only. The cashier resolves the customer and store SKUs.
// Prices, stock, discount and payment state never come from this message.
export const requestPattern = /^WA-\d{6}-[A-F0-9]{16}$/;

export function parseBasket(text: string) {
  const rows = text.trim().replace(/\r\n?/g, "\n").split("\n");
  const reference = rows[0].replace(/^New order request #/i, "").toUpperCase();
  const start = rows.indexOf("Items:");
  const stop = rows.indexOf("", start + 1);
  if (text.length > 16000 || !requestPattern.test(reference) || start < 1 ||
      stop <= start + 1 || stop - start > 101 ||
      !rows[stop + 1]?.startsWith("Current subtotal:") ||
      rows.filter(row => row.startsWith("New order request #")).length !== 1) {
    throw new Error("Paste one complete PASALHO request with its WA reference, item list and subtotal.");
  }
  const items = rows.slice(start + 1, stop).map(row => {
    const match = /^(\d{1,3}) x (.+) \[SKU:([A-Za-z0-9_.-]{1,80}|\?)\]$/.exec(row);
    if (!match || Number(match[1]) < 1) throw new Error("An item is incomplete. Check the original message before proceeding.");
    return { quantity: match[1], label: match[2], sku: match[3] };
  });
  const field = (prefix: string) => rows.find(r => r.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
  return { reference, items, phone: field("Phone:"), name: field("Name:"), address: field("Address:") };
}

export function orderKey(reference: string, fallback: string) {
  if (!reference.trim()) return fallback;
  const value = reference.trim().toUpperCase();
  if (!requestPattern.test(value)) throw new Error("Invalid WhatsApp reference");
  return "whatsapp:" + value;
}
