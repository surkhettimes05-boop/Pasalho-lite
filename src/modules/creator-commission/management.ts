import "server-only";
import { z } from "zod";
import qr from "qrcode-generator";
import { prisma } from "@/lib/db";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { normalizeCustomerPhone } from "@/modules/customers/customer.service";
import { createCreator } from "@/modules/membership/membership.service";
import { book } from "@/modules/reports/books";
import { getNepalOperatingDateKey } from "@/lib/time";

const code = z.string().regex(/^[A-Z0-9_-]{3,30}$/);
const money = z.string().regex(/^\d+(\.\d{1,2})?$/);
const summary = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/),
  active: z.boolean(),
  visits: z.number(),
  founders: z.number(),
  ready: z.number(),
  legacy: z.number(),
  sales: money,
  pending: money,
  due: money,
  paid: money,
  recent: z.array(z.object({ slot: z.number(), name: z.string() })),
  transfers: z.array(z.object({ ref: z.string(), amount: money })),
});
export class IdentityConflict extends Error {}
function origin(value: string | undefined) {
  const url = new URL(value ?? "");
  if (
    url.protocol !== "https:" &&
    !(
      process.env.APP_ENV === "test" &&
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1"
    )
  )
    throw Error("HTTPS required");
  return url.origin;
}
function customerSite() {
  const site = origin(process.env.CREATOR_SITE_ORIGIN);
  if (site === new URL(process.env.APP_URL || "http://localhost:3000").origin ||
      new URL(site).hostname === "pasalho-founder-practice.onrender.com") {
    throw Error("Configure the public customer website separately from Lite and the practice store");
  }
  return site;
}
export function configured() {
  try {
    origin(process.env.CREATOR_API_ORIGIN);
    customerSite();
    return (process.env.LITE_CREATOR_TOKEN?.length ?? 0) >= 32;
  } catch {
    return false;
  }
}
async function request(payload: object) {
  if (!configured()) throw Error("Not configured");
  const response = await fetch(
    origin(process.env.CREATOR_API_ORIGIN) + "/api/internal/lite-creators",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + process.env.LITE_CREATOR_TOKEN,
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    },
  );
  if (response.status === 409) throw new IdentityConflict();
  if (!response.ok) throw Error("Website unavailable");
  return response.json();
}
export async function registerCreator(actor: SessionUser, input: unknown) {
  assertRole(actor.role, ["OWNER_ADMIN"]);
  const data = z
    .object({
      name: z.string().trim().min(2).max(120),
      phone: z.string().max(25),
      email: z.string().trim().email().max(254),
    })
    .parse(input);
  const phone = z
    .string()
    .regex(/^\+9779[6-9]\d{8}$/)
    .parse(normalizeCustomerPhone(data.phone));
  const existing = await prisma.creator.findUnique({ where: { phone } });
  if (existing && (existing.name !== data.name || existing.status !== "ACTIVE"))
    throw new IdentityConflict();
  const response = await request({
    ...data,
    phone,
    op: "register",
    existing: existing?.code,
    actor: actor.id,
  });
  const linked = code.parse(response.code);
  if (existing && existing.code !== linked) throw new IdentityConflict();
  const local = await prisma.creator.findUnique({ where: { code: linked } });
  if (local) {
    if (
      local.phone !== phone ||
      local.name !== data.name ||
      local.status !== "ACTIVE"
    )
      throw new IdentityConflict();
    return local;
  }
  return createCreator(actor, { code: linked, phone, name: data.name });
}
export async function websiteView(
  actor: SessionUser,
  creator: { code: string; phone: string | null; status: string },
) {
  assertRole(actor.role, ["OWNER_ADMIN"]);
  const data = summary.parse(
    await request({ op: "summary", code: creator.code, phone: creator.phone }),
  );
  if (!data.active || creator.status !== "ACTIVE")
    return { ...data, link: null, src: null };
  const link =
    customerSite() +
    "/r/" +
    data.slug +
    "?next=/founding-1000";
  const image = qr(0, "M");
  image.addData(link);
  image.make();
  return { ...data, link, src: image.createDataURL(7) };
}
export async function manageTransfer(actor: SessionUser, raw: unknown) {
  assertRole(actor.role, ["OWNER_ADMIN"]);
  const { id, op, reference, amount, confirmed } = z
    .object({
      id: z.string().uuid(),
      op: z.enum(["approve", "store", "pay"]),
      reference: z.string().optional(),
      amount: z.string().optional(),
      confirmed: z.string().optional(),
    })
    .parse(raw);
  const c = await prisma.creator.findUniqueOrThrow({ where: { id } });
  if (c.status !== "ACTIVE") throw new IdentityConflict();
  const identity = { actor: actor.id, phone: c.phone, code: c.code };
  if (op === "approve")
    return z
      .object({ ok: z.literal(true) })
      .parse(await request({ ...identity, op }));
  const transfer = z
    .object({
      reference: z.string().trim().min(3).max(120),
      amount: z.string().regex(/^\d{1,12}\.\d{2}$/),
      confirmed: z.literal("yes"),
    })
    .parse({ reference, amount, confirmed });
  if (op === "store") {
    const today = getNepalOperatingDateKey();
    return book(actor, today, today, {
      op: "payout",
      creator: id,
      reference: transfer.reference,
      amount: transfer.amount,
    });
  }
  return z
    .object({ ok: z.literal(true) })
    .parse(
      await request({
        ...identity,
        op,
        reference: transfer.reference,
        amount: transfer.amount,
      }),
    );
}
