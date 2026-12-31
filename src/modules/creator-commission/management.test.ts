import { afterEach, expect, it, vi } from "vitest";
import {
  configured,
  registerCreator,
  manageTransfer,
  websiteView,
  IdentityConflict,
} from "./management";
const owner = {
  id: "73d0ea26-a0bc-4563-8c0b-cdab454aa120",
  role: "OWNER_ADMIN" as const,
  name: "Owner",
  email: "owner@example.test",
};
const c = { code: "PAS-QA", phone: "+9779800000123", status: "ACTIVE" };
const report = {
  slug: "pas-qa",
  active: true,
  visits: 1,
  founders: 1,
  ready: 0,
  legacy: 0,
  sales: "290.00",
  pending: "2.90",
  paid: "0",
  due: "0.00",
  recent: [],
  transfers: [],
};
function setup() {
  vi.stubEnv("LITE_CREATOR_TOKEN", "x".repeat(40));
  vi.stubEnv("CREATOR_API_ORIGIN", "https://backend.example.test");
  vi.stubEnv("CREATOR_SITE_ORIGIN", "https://shop.example.test");
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  return send;
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("blocks cashier access before reading or calling either service", async () => {
  const send = setup();
  const cashier = { ...owner, role: "CASHIER_STORE" as const };
  for (const op of [
    registerCreator(cashier, {}),
    websiteView(cashier, c),
    manageTransfer(cashier, {}),
  ])
    await expect(op).rejects.toMatchObject({ code: "UNAUTHORIZED_ACTION" });
  expect(send).not.toHaveBeenCalled();
});
it("refuses unsecured traffic and undersized service credentials", () => {
  setup();
  vi.stubEnv("CREATOR_API_ORIGIN", "http://backend.example.test");
  expect(configured()).toBe(false);
  vi.stubEnv("CREATOR_API_ORIGIN", "https://backend.example.test");
  vi.stubEnv("LITE_CREATOR_TOKEN", "short");
  expect(configured()).toBe(false);
});
it("creates local QR data and only shares the public founder URL", async () => {
  const send = setup().mockResolvedValueOnce(Response.json(report));
  const view = await websiteView(owner, c);
  expect(view.link).toBe(
    "https://shop.example.test/r/pas-qa?next=/founding-1000",
  );
  expect(view.src).toMatch(/^data:image\/gif;base64,/);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toMatchObject({
    cache: "no-store",
    redirect: "error",
  });
});
it("suppresses inactive links and rejects mismatched accounts", async () => {
  setup()
    .mockResolvedValueOnce(Response.json({ ...report, active: false }))
    .mockResolvedValueOnce(new Response("", { status: 409 }));
  expect((await websiteView(owner, c)).link).toBeNull();
  await expect(websiteView(owner, c)).rejects.toBeInstanceOf(IdentityConflict);
});
