import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { pricingQuotePayloadSchema, type PricingQuotePayload } from "./pricing.schemas";

type QuoteInput = {
  channel: "POS" | "COD";
  storeReference: string;
  customerReference: string | null;
  customerPhoneReference: string | null;
  items: Array<{ sku: string; quantity: string }>;
};

function sign(encoded: string) {
  return createHmac("sha256", env.AUTH_SECRET).update(encoded).digest("hex");
}

function money(value: Prisma.Decimal) {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
}

async function currentMembership(customerId: string | null) {
  if (!customerId) return { number: null, tier: null, status: "NOT_MEMBER" as const };
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer?.active) throw new BusinessError("CUSTOMER_NOT_AVAILABLE", "Customer is unavailable.");
  return {
    number: customer.membershipNumber,
    tier: customer.membershipTier as "REGISTERED_MEMBER" | "FOUNDING_1000" | null,
    status: (customer.membershipStatus ?? "NOT_MEMBER") as PricingQuotePayload["membershipStatus"],
  };
}

async function calculate(input: QuoteInput): Promise<PricingQuotePayload> {
  const store = await prisma.location.findUnique({ where: { id: input.storeReference } });
  if (!store || store.code !== "STORE_MAIN" || !store.active) throw new BusinessError("STORE_NOT_FOUND", "The V1 store is unavailable.");
  const membership = await currentMembership(input.customerReference);
  const products = await prisma.product.findMany({ include:{stockBalances:{where:{locationId:store.id}}},where: { sku: { in: input.items.map((item) => item.sku) } } });
  if (products.length !== input.items.length || products.some((product) => !product.active)) throw new BusinessError("PRODUCT_NOT_AVAILABLE", "A cart product is unavailable.");
  const now = new Date();
  const rules = membership.status === "ACTIVE" && membership.tier
    ? await prisma.memberPriceRule.findMany({ where: { productId: { in: products.map((product) => product.id) }, tier: membership.tier, channel: input.channel, active: true, startsAt: { lte: now }, endsAt: { gt: now } } })
    : [];
  const ids=products.map(p=>p.id);
  const offers=input.channel==="POS"?await prisma.offer.findMany({
    where:{active:true,productId:{in:ids},startsAt:{lte:now},endsAt:{gt:now}},
    orderBy:[{discount:"desc"},{id:"asc"}],
  }):[];
  const productsBySku = new Map(products.map((product) => [product.sku, product]));
  const rulesByProduct = new Map(rules.map((rule) => [rule.productId, rule]));
  let subtotal = new Prisma.Decimal(0);
  let discountTotal = new Prisma.Decimal(0);
  const items = input.items.map((command) => {
    const product = productsBySku.get(command.sku)!;
    const quantity = new Prisma.Decimal(command.quantity);
    const rule = rulesByProduct.get(product.id);
    const eligible = rule && rule.memberPrice.lessThanOrEqualTo(product.sellingPrice) && rule.memberPrice.greaterThanOrEqualTo(product.costPrice);
    const member = eligible ? rule.memberPrice : product.sellingPrice;
    const floor=Prisma.Decimal.max(product.costPrice,product.stockBalances[0]?.averageUnitCost??0);
    const offer=offers.find(o=>o.productId===product.id && quantity.gte(o.minQty) &&
      (!o.companionId || ids.includes(o.companionId)) && product.sellingPrice.sub(o.discount).gte(floor)
      && product.sellingPrice.gt(o.discount) && product.sellingPrice.sub(o.discount).lt(member));
    const applied=offer?product.sellingPrice.sub(offer.discount):member;
    const regularLine = product.sellingPrice.mul(quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const lineTotal = applied.mul(quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const lineDiscount = regularLine.sub(lineTotal);
    subtotal = subtotal.add(regularLine);
    discountTotal = discountTotal.add(lineDiscount);
    return {
      sku: command.sku,
      quantity: quantity.toString(),
      regularUnitPrice: money(product.sellingPrice),
      appliedUnitPrice: money(applied),
      lineDiscount: money(lineDiscount),
      lineTotal: money(lineTotal),
      promotionReference: offer?offer.id:eligible ? rule.id : null,
      promotionSnapshot: offer?{id:offer.id,name:offer.name,version:1}:eligible ? { id: rule.id, name: `Lite member price: ${product.sku}`, version: rule.version } : null,
    };
  });
  return pricingQuotePayloadSchema.parse({
    quoteId: randomUUID(),
    channel: input.channel,
    storeReference: input.storeReference,
    customerReference: input.customerReference,
    membershipNumber: membership.number,
    membershipTier: membership.tier,
    membershipStatus: membership.status,
    customerStatus: input.customerReference ? "ACTIVE" : null,
    items,
    subtotal: money(subtotal),
    discountTotal: money(discountTotal),
    finalTotal: money(subtotal.sub(discountTotal)),
    campaignPromotion: null,
    currency: "NPR",
    pricingRuleVersion: 1,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  });
}

export class LocalPricingClient {
  async createQuote(input: QuoteInput) {
    const payload = await calculate(input);
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    await prisma.localPricingQuote.create({ data: { id: payload.quoteId, payload, expiresAt: new Date(payload.expiresAt) } });
    return { ...payload, signedQuoteToken: `${encoded}.${sign(encoded)}` };
  }

  async validateQuote(input: QuoteInput & { saleReference: string; signedQuoteToken: string }) {
    const [encoded, signature] = input.signedQuoteToken.split(".");
    if (!encoded || !signature || !/^[a-f0-9]{64}$/.test(signature)) throw new BusinessError("QUOTE_SIGNATURE_INVALID", "Invalid pricing quote.");
    const expected = sign(encoded);
    if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) throw new BusinessError("QUOTE_SIGNATURE_INVALID", "Invalid pricing quote.");
    let quote: PricingQuotePayload;
    try { quote = pricingQuotePayloadSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))); }
    catch { throw new BusinessError("QUOTE_SIGNATURE_INVALID", "Invalid pricing quote."); }
    if (new Date(quote.expiresAt) <= new Date()) throw new BusinessError("QUOTE_EXPIRED", "Pricing quote expired.");
    if (quote.channel !== input.channel || quote.storeReference !== input.storeReference || quote.customerReference !== input.customerReference ||
      JSON.stringify(quote.items.map((item) => [item.sku, item.quantity]).sort()) !== JSON.stringify(input.items.map((item) => [item.sku, new Prisma.Decimal(item.quantity).toString()]).sort()))
      throw new BusinessError("QUOTE_MISMATCH", "Quote does not match the cart or customer.");
    const fresh = await calculate(input);
    const comparable = (value: PricingQuotePayload) => JSON.stringify({ membershipNumber: value.membershipNumber, membershipTier: value.membershipTier, membershipStatus: value.membershipStatus, items: value.items, subtotal: value.subtotal, discountTotal: value.discountTotal, finalTotal: value.finalTotal });
    if (comparable(quote) !== comparable(fresh)) throw new BusinessError("QUOTE_MISMATCH", "Membership or prices changed. Request a new quote.");
    try {
      await prisma.$transaction(async (tx) => {
        const stored = await tx.localPricingQuote.findUnique({ where: { id: quote.quoteId } });
        if (!stored || stored.expiresAt <= new Date() || (stored.payload as { quoteId?: string }).quoteId !== quote.quoteId) throw new BusinessError("QUOTE_NOT_FOUND", "Pricing quote is not recognized.");
        if (stored.saleReference === input.saleReference) return;
        if (stored.saleReference) throw new BusinessError("QUOTE_REPLAY", "Pricing quote is bound to a different sale.");
        const bound = await tx.localPricingQuote.updateMany({ where: { id: quote.quoteId, saleReference: null }, data: { saleReference: input.saleReference } });
        if (bound.count !== 1) throw new BusinessError("QUOTE_REPLAY", "Pricing quote is bound to a different sale.");
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new BusinessError("QUOTE_REPLAY", "Sale reference is already bound to a quote.");
      }
      throw error;
    }
    return quote;
  }

  async verifyCustomer(input: { customerReference: string; customerPhoneReference: string; storeReference: string }) {
    const customer = await prisma.customer.findUnique({ where: { id: input.customerReference } });
    if (!customer || customer.phoneNormalized.replace(/\D/g, "").slice(-10) !== input.customerPhoneReference) throw new BusinessError("MEMBERSHIP_IDENTITY_MISMATCH", "Customer phone does not match.");
    const member = await currentMembership(customer.id);
    return { customerReference: customer.id, membershipNumber: member.number, membershipTier: member.tier, membershipStatus: member.status };
  }

  async getCatalog(storeReference: string) {
    const products = await prisma.product.findMany({ orderBy: { sku: "asc" } });
    return { storeReference, currency: "NPR" as const, products: products.map((product) => ({ productReference: product.id, sku: product.sku, active: product.active, regularUnitPrice: money(product.sellingPrice), currency: "NPR", memberPricingEligible: true, ineligibilityReasons: [] as string[] })) };
  }
}
