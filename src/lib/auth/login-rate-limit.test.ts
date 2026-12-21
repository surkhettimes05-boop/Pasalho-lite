import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  reserveLoginAttempt,
} from "@/lib/auth/login-rate-limit";

const touched = new Set<string>();
function identifier() {
  const email = randomUUID() + "@test.invalid";
  touched.add(getLoginRateLimitKey(email));
  return email;
}

describe("shared login budget", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.loginThrottle.deleteMany({ where: { id: { in: [...touched] } } });
    touched.clear();
  });

  it("uses opaque normalized identifiers independent of IP headers", () => {
    const email = identifier();
    const id = getLoginRateLimitKey(email);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(getLoginRateLimitKey(" " + email.toUpperCase() + " ")).toBe(id);
    expect(getLoginRateLimitKey(identifier())).not.toBe(id);
  });

  it("admits at most five concurrent checks, with no extension on denial", async () => {
    const email = identifier();
    const results = await Promise.all(Array.from({ length: 16 }, () => reserveLoginAttempt(email)));
    expect(results.filter(Boolean)).toHaveLength(5);
    const where = { id: getLoginRateLimitKey(email) };
    const row = await prisma.loginThrottle.findUniqueOrThrow({ where });
    expect(row.attempts).toBe(5);
    expect(await reserveLoginAttempt(email.toUpperCase())).toBeNull();
    expect(await prisma.loginThrottle.findUnique({ where })).toEqual(row);
    expect(await reserveLoginAttempt(identifier())).not.toBeNull();
  });

  it("resets on success without erasing newer reservations", async () => {
    const email = identifier();
    const first = await reserveLoginAttempt(email);
    const second = await reserveLoginAttempt(email);
    if (!first || !second) throw new Error("Expected reservations");
    await clearLoginFailures(first);
    const where = { id: first.id };
    expect((await prisma.loginThrottle.findUniqueOrThrow({ where })).attempts).toBe(2);
    await clearLoginFailures(second);
    expect(await prisma.loginThrottle.findUnique({ where })).toBeNull();
  });

  it("expires on database time and cleans stale rows", async () => {
    const email = identifier();
    const other = identifier();
    for (let i = 0; i < 5; i++) await reserveLoginAttempt(email);
    await reserveLoginAttempt(other);
    await prisma.loginThrottle.updateMany({
      where: { id: { in: [...touched] } },
      data: { expiresAt: new Date(0) },
    });
    const fresh = await reserveLoginAttempt(email);
    if (!fresh) throw new Error("Expected a new window");
    expect((await prisma.loginThrottle.findUniqueOrThrow({ where: { id: fresh.id } })).attempts).toBe(1);
    expect(await prisma.loginThrottle.findUnique({ where: { id: getLoginRateLimitKey(other) } })).toBeNull();
  });

  it("does not issue a reservation when storage fails", async () => {
    vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("offline"));
    await expect(reserveLoginAttempt(identifier())).rejects.toThrow("offline");
  });
});
