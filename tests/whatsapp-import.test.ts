import { expect, it } from "vitest";
import { orderKey, parseBasket } from "@/modules/orders/whatsapp";

const message = "New order request #WA-261225-0123456789ABCDEF\n\nName: QA\nPhone: 9800000000\n\nItems:\n1 x Soybean (1 kg pack) - Rs. 60 [SKU:PUL-015]\n\nCurrent subtotal: Rs. 60\nAddress: Test road";
it("reads contact and stock identifiers but never accepts a customer price", () => {
  const result = parseBasket(message.replace("Rs. 60", "Rs. 0"));
  expect(result.phone).toBe("9800000000");
  expect(result.items[0]).toMatchObject({ sku: "PUL-015", quantity: "1" });
  expect(result.items[0]).not.toHaveProperty("unitPrice");
  expect(orderKey(result.reference, "a")).toBe(orderKey(result.reference, "b"));
  expect(orderKey("", "local")).toBe("local");
});
it("requires the full message and rejects invalid lines", () => {
  expect(() => parseBasket(message.split("Current subtotal")[0])).toThrow();
  expect(() => parseBasket(message.replace("1 x", "0 x"))).toThrow();
  expect(() => parseBasket(message + "\n" + message)).toThrow();
  expect(() => orderKey("bad", "local")).toThrow();
});
