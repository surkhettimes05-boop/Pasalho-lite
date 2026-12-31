import { contentionDelay, rolledBackForContention } from "@/lib/write-conflict";
import { allowsFraction } from "./units";
import { saleableLots } from "@/modules/inventory/lots";
import { assertOperatingDayOpen } from "@/modules/cash/cash.service";
import { getNepalOperatingDateKey, parseOperatingDate } from "@/lib/time";
import {
  InventoryMovementType,
  LocationType,
  LoyaltySourceType,
  PaymentMethod,
  PaymentSourceType,
  PaymentStatus,
  Prisma,
  Role,
  SaleStatus,
} from "@/generated/prisma/client";
import { assertRole } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { recordCreatorEarn } from "@/modules/creator-commission/commission.service";
import { recordPhysicalInventoryMovement } from "@/modules/inventory/inventory.service";
import {
  applyEligibleSpend,
  isLoyaltyEarningEnabled,
} from "@/modules/loyalty/loyalty.service";
import {
  quotePosPricing,
  validatePosPricingQuote,
} from "@/modules/pricing/pricing.service";
import type { PricingQuotePayload } from "@/modules/pricing/pricing.schemas";
import {
  finalizeSaleInputSchema,
  type FinalizeSaleInput,
} from "@/modules/pos/pos.schemas";

const saleInclude = {
  storeLocation: true,
  customer: {
    include: {
      loyaltyAccount: true,
    },
  },
  finalizedBy: {
    select: {
      name: true,
      email: true,
    },
  },
  items: {
    orderBy: {
      productNameSnapshot: "asc",
    },
  },
} satisfies Prisma.SaleInclude;

function buildReceiptNumber(now: Date) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(now)
    .replaceAll("-", "");

  return `POS-${date}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

function normalizedCommandItems(
  items: Array<{ productId: string; quantity: Prisma.Decimal | string }>,
) {
  return items
    .map((item) => ({
      productId: item.productId,
      quantity:
        item.quantity instanceof Prisma.Decimal
          ? item.quantity.toString()
          : new Prisma.Decimal(item.quantity).toString(),
    }))
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

async function getExistingSale(idempotencyKey: string) {
  const sale = await prisma.sale.findUnique({
    where: { idempotencyKey },
    include: saleInclude,
  });

  if (!sale) {
    return null;
  }

  const [payment, loyaltyTransaction] = await Promise.all([
    prisma.payment.findUnique({
      where: {
        sourceType_sourceId: {
          sourceType: PaymentSourceType.SALE,
          sourceId: sale.id,
        },
      },
    }),
    sale.customerId
      ? prisma.loyaltyTransaction.findUnique({
          where: {
            idempotencyKey: `loyalty-sale:${sale.id}`,
          },
        })
      : Promise.resolve(null),
  ]);

  return { sale, payment, loyaltyTransaction };
}

function sameFinalizeCommand(
  existing: NonNullable<Awaited<ReturnType<typeof getExistingSale>>>,
  parsed: FinalizeSaleInput,
) {
  if (
    existing.payment?.method !== parsed.paymentMethod ||
    existing.payment.cardRef!==(parsed.cardRef??null) || existing.payment.qrRef!==(parsed.qrRef??null) ||
    !existing.payment.cardPortion.eq(parsed.cardPortion??0) ||
    (existing.payment.tendered?.toFixed(2)??null)!==(parsed.tendered?new Prisma.Decimal(parsed.tendered).toFixed(2):null) ||
    (parsed.cashPortion !== undefined && !existing.payment.cashPortion?.eq(parsed.cashPortion)) ||
    existing.sale.customerId !== (parsed.customerId ?? null)
  ) {
    return false;
  }

  return (
    JSON.stringify(
      normalizedCommandItems(
        existing.sale.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
        })),
      ),
    ) === JSON.stringify(normalizedCommandItems(parsed.items))
  );
}

async function returnReplayOrConflict(parsed: FinalizeSaleInput) {
  const existing = await getExistingSale(parsed.idempotencyKey);

  if (!existing) {
    return null;
  }

  if (!sameFinalizeCommand(existing, parsed)) {
    throw new BusinessError(
      "IDEMPOTENCY_CONFLICT",
      "That POS idempotency key was already used for a different sale.",
    );
  }

  if (!existing.payment) {
    throw new BusinessError(
      "SALE_INTEGRITY_ERROR",
      "Existing finalized sale is missing its payment.",
    );
  }

  if (existing.sale.customerId && existing.sale.loyaltyExpected !== false && !existing.loyaltyTransaction) {
    throw new BusinessError(
      "SALE_INTEGRITY_ERROR",
      "Existing identified-customer sale is missing its loyalty transaction.",
    );
  }

  return {
    sale: existing.sale,
    payment: existing.payment,
    loyaltyTransaction: existing.loyaltyTransaction,
  };
}

async function finalizeSaleTransaction(
  actor: SessionUser,
  parsed: FinalizeSaleInput,
  pricingQuote: PricingQuotePayload,
) {
  return prisma.$transaction(
    async (tx) => {
      const store = await tx.location.findFirst({
        where: {
          code: "STORE_MAIN",
          type: LocationType.STORE,
          active: true,
        },
      });

      if (!store) {
        throw new BusinessError(
          "STORE_NOT_FOUND",
          "The V1 store is not available.",
        );
      }

      if (parsed.customerId) {
        const customer = await tx.customer.findUnique({
          where: { id: parsed.customerId },
        });

        if (!customer || !customer.active) {
          throw new BusinessError(
            "CUSTOMER_NOT_AVAILABLE",
            "Selected customer is unavailable.",
          );
        }
        if (customer.membershipNumber !== pricingQuote.membershipNumber ||
            customer.membershipTier !== pricingQuote.membershipTier ||
            (customer.membershipStatus ?? "NOT_MEMBER") !== pricingQuote.membershipStatus) {
          throw new BusinessError("QUOTE_MISMATCH", "Membership changed. Request a new quote.");
        }
      }

      const productIds = parsed.items.map((item) => item.productId);
      const products = await tx.product.findMany({
        where: {
          id: { in: productIds },
        },
        include: {
          stockBalances: {
            where: {
              locationId: store.id,
            },
            take: 1,
          },
        },
      });

      if (products.length !== productIds.length) {
        throw new BusinessError(
          "PRODUCT_NOT_AVAILABLE",
          "Every POS item must reference an existing product.",
        );
      }

      const productById = new Map(
        products.map((product) => [product.id, product]),
      );

      let subtotal = new Prisma.Decimal(0);
      const preparedItems: Array<{
        productId: string;
        unitSnapshot:string;
        skuSnapshot: string;
        productNameSnapshot: string;
        quantity: Prisma.Decimal;
        unitPrice: Prisma.Decimal;
        regularUnitPrice: Prisma.Decimal;
        appliedUnitPrice: Prisma.Decimal;
        discountAmount: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
        unitCostSnapshot: Prisma.Decimal | null;
        pricingQuoteId: string;
        promotionReference: string | null;
        promotionSnapshot: PricingQuotePayload["items"][number]["promotionSnapshot"];
        currency: string;
      }> = [];

      for (const commandItem of parsed.items) {
        const product = productById.get(commandItem.productId);

        if (!product || !product.active) {
          throw new BusinessError(
            "PRODUCT_NOT_AVAILABLE",
            "Inactive products cannot be sold.",
          );
        }

        const quantity = new Prisma.Decimal(commandItem.quantity);
        if(!allowsFraction(product.unit) && !quantity.isInteger()) throw new BusinessError("WHOLE_UNIT","Use whole units.");
        const balance = product.stockBalances[0];
        const onHand = balance?.onHand ?? new Prisma.Decimal(0);
        const reserved = balance?.reserved ?? new Prisma.Decimal(0);
        const available = onHand.sub(reserved);

        if (available.lessThan(quantity)) {
          throw new BusinessError(
            "INSUFFICIENT_STOCK",
            `Insufficient store stock for ${product.sku}.`,
          );
        }

        const quoteItem = pricingQuote.items.find(
          (item) => item.sku === product.sku,
        );
        if (
          !quoteItem ||
          !new Prisma.Decimal(quoteItem.quantity).equals(quantity)
        ) {
          throw new BusinessError(
            "PRICING_RESPONSE_MISMATCH",
            "The validated pricing quote does not match the POS cart.",
          );
        }

        const unitPrice = new Prisma.Decimal(quoteItem.regularUnitPrice);
        if (!product.sellingPrice.equals(unitPrice)) {
          throw new BusinessError("QUOTE_MISMATCH", "Catalog price changed. Request a new quote.");
        }
        if (quoteItem.promotionReference) {
          const rule = await tx.memberPriceRule.findUnique({ where: { id: quoteItem.promotionReference } });
          if(!rule){
            const offer=await tx.offer.findUnique({where:{id:quoteItem.promotionReference}});
            const floor=Prisma.Decimal.max(product.costPrice,balance?.averageUnitCost??0);
            if(!offer || !offer.active || offer.productId!==product.id || offer.startsAt>new Date() || offer.endsAt<=new Date()
              || offer.minQty.gt(quantity) || (offer.companionId && !productIds.includes(offer.companionId))
              || !unitPrice.sub(offer.discount).eq(quoteItem.appliedUnitPrice) || floor.gt(quoteItem.appliedUnitPrice))
              throw new BusinessError("QUOTE_MISMATCH","Offer changed. Request a new quote.");
          }else if (!rule.active || rule.productId !== product.id || rule.channel !== "POS" ||
              rule.tier !== pricingQuote.membershipTier || rule.version !== quoteItem.promotionSnapshot?.version ||
              !rule.memberPrice.equals(quoteItem.appliedUnitPrice) || rule.startsAt > new Date() || rule.endsAt <= new Date()) {
            throw new BusinessError("QUOTE_MISMATCH", "Member price changed. Request a new quote.");
          }
        }
        const appliedUnitPrice = new Prisma.Decimal(
          quoteItem.appliedUnitPrice,
        );
        const discountAmount = new Prisma.Decimal(quoteItem.lineDiscount);
        const appliedLineTotal = new Prisma.Decimal(quoteItem.lineTotal);
        const regularLineTotal = appliedLineTotal.add(discountAmount);

        subtotal = subtotal.add(regularLineTotal);
        preparedItems.push({
          productId: product.id,
          unitSnapshot:product.unit,
          skuSnapshot: product.sku,
          productNameSnapshot: product.name,
          quantity,
          unitPrice,
          regularUnitPrice: unitPrice,
          appliedUnitPrice,
          discountAmount,
          lineTotal: regularLineTotal,
          unitCostSnapshot: balance?.averageUnitCost ?? null,
          pricingQuoteId: pricingQuote.quoteId,
          promotionReference: quoteItem.promotionReference,
          promotionSnapshot: quoteItem.promotionSnapshot,
          currency: pricingQuote.currency,
        });
      }

      subtotal = subtotal.toDecimalPlaces(2);
      const discountTotal = new Prisma.Decimal(pricingQuote.discountTotal);
      const total = new Prisma.Decimal(pricingQuote.finalTotal);
      const cashPortion = parsed.cashPortion ? new Prisma.Decimal(parsed.cashPortion) : null;
      const cardPortion=new Prisma.Decimal(parsed.cardPortion??0);
      const cash=parsed.paymentMethod==="CASH"?total:cashPortion??new Prisma.Decimal(0);
      const card=parsed.paymentMethod==="CARD"?total:cardPortion;
      const qr=total.sub(cash).sub(card);
      if(total.lte(0)||qr.lt(0)||(parsed.paymentMethod==="SPLIT" && [cash,card,qr].filter(n=>n.gt(0)).length<2))
        throw new BusinessError("INVALID_SPLIT","Check the amounts for each tender.");
      if((parsed.tendered && (cash.isZero() || cash.gt(parsed.tendered))) ||
          (card.gt(0)!==!!parsed.cardRef) || (qr.isZero() && parsed.qrRef) ||
          (qr.gt(0) && !parsed.qrRef && process.env.APP_ENV==="production"))
        throw new BusinessError("INVALID_TENDER","Check cash and provider references.");
      if (
        !subtotal.equals(pricingQuote.subtotal) ||
        !subtotal.sub(discountTotal).equals(total)
      ) {
        throw new BusinessError(
          "PRICING_RESPONSE_MISMATCH",
          "The validated pricing quote has inconsistent totals.",
        );
      }
      const now = new Date();

      await assertOperatingDayOpen(tx, store.id, parseOperatingDate(getNepalOperatingDateKey(now)), actor.id);
      const loyaltyExpected = Boolean(parsed.customerId) && isLoyaltyEarningEnabled();
      const sale = await tx.sale.create({
        data: {
          loyaltyExpected,
          receiptNumber: buildReceiptNumber(now),
          storeLocationId: store.id,
          customerId: parsed.customerId ?? null,
          pricingQuoteId: pricingQuote.quoteId,
          pricingRuleVersion: pricingQuote.pricingRuleVersion,
          currency: pricingQuote.currency,
          membershipNumberSnapshot: pricingQuote.membershipNumber,
          membershipTierSnapshot: pricingQuote.membershipTier,
          membershipStatusSnapshot: pricingQuote.membershipStatus,
          pricingQuoteSnapshot: {
            ...pricingQuote,
          },
          status: SaleStatus.FINALIZED,
          subtotal,
          discountTotal,
          total,
          paymentStatus: PaymentStatus.PAID,
          finalizedAt: now,
          finalizedByUserId: actor.id,
          idempotencyKey: parsed.idempotencyKey,
          items: {
            create: preparedItems.map(
              ({ promotionSnapshot, ...item }) => ({
                ...item,
                ...(promotionSnapshot ? { promotionSnapshot } : {}),
              }),
            ),
          },
        },
        include: saleInclude,
      });

      const payment = await tx.payment.create({
        data: {
          sourceType: PaymentSourceType.SALE,
          sourceId: sale.id,
          method: parsed.paymentMethod,
          cashPortion,cardPortion,tendered:parsed.tendered,qrRef:parsed.qrRef,cardRef:parsed.cardRef,
          status: PaymentStatus.PAID,
          amount: total,
          collectedAt: now,
          refundedAmount: new Prisma.Decimal(0),
          idempotencyKey: `pos-payment:${parsed.idempotencyKey}`,
          recordedByUserId: actor.id,
        },
      });

      for (const item of preparedItems) {
        await recordPhysicalInventoryMovement(tx, {
          productId: item.productId,
          locationId: store.id,
          type: InventoryMovementType.POS_SALE,
          quantityDelta: item.quantity.negated(),
          referenceType: "SALE",
          referenceId: sale.id,
          idempotencyKey: `pos-sale:${parsed.idempotencyKey}:${item.productId}`,
          reason: `POS sale ${sale.receiptNumber}`,
          actorUserId: actor.id,
        });
      }

      const loyaltyTransaction =
        parsed.customerId && loyaltyExpected
          ? await applyEligibleSpend(tx, {
              customerId: parsed.customerId,
              eligibleSpend: total,
              sourceType: LoyaltySourceType.SALE,
              sourceId: sale.id,
              idempotencyKey: `loyalty-sale:${sale.id}`,
              actorUserId: actor.id,
              reason: `Eligible POS spend ${sale.receiptNumber}`,
            })
          : null;

      const creatorCommission = parsed.customerId
        ? await recordCreatorEarn(tx, { customerId: parsed.customerId, sourceType: "SALE", sourceId: sale.id, eligibleSpend: total, occurredAt: now })
        : null;

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: "POS_SALE_FINALIZED",
          entityType: "Sale",
          entityId: sale.id,
          afterData: {
            receiptNumber: sale.receiptNumber,
            status: sale.status,
            subtotal: sale.subtotal.toFixed(2),
            discountTotal: sale.discountTotal.toFixed(2),
            total: sale.total.toFixed(2),
            paymentStatus: sale.paymentStatus,
            paymentMethod: payment.method,
            itemCount: sale.items.length,
            customerId: sale.customerId,
            pricingQuoteId: sale.pricingQuoteId,
            pricingRuleVersion: sale.pricingRuleVersion,
            loyaltyPointsEarned: loyaltyTransaction?.pointsDelta ?? 0,
            creatorCommissionNpr: creatorCommission?.amount.toFixed(2) ?? null,
          },
        },
      });

      return { sale, payment, loyaltyTransaction };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    },
  );
}

export async function finalizeSale(
  actor: SessionUser,
  input: FinalizeSaleInput,
) {
  assertRole(actor.role, [Role.OWNER_ADMIN, Role.CASHIER_STORE]);
  const parsed = finalizeSaleInputSchema.parse(input);

  const replay = await returnReplayOrConflict(parsed);

  if (replay) {
    return replay;
  }

  let signedQuoteToken = parsed.signedQuoteToken;
  if (!signedQuoteToken) {
    const issuedQuote = await quotePosPricing(actor, {
      customerId: parsed.customerId ?? null,
      items: parsed.items,
    });
    signedQuoteToken = issuedQuote.signedQuoteToken;
  }
  const pricingQuote = await validatePosPricingQuote(actor, {
    customerId: parsed.customerId ?? null,
    items: parsed.items,
    idempotencyKey: parsed.idempotencyKey,
    signedQuoteToken,
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await finalizeSaleTransaction(actor, parsed, pricingQuote);
    } catch (error) {
      if (attempt < 4 && rolledBackForContention(error)) {
        await contentionDelay(attempt);
        continue;
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const replayAfterConflict = await returnReplayOrConflict(parsed);

        if (replayAfterConflict) {
          return replayAfterConflict;
        }
        if(parsed.cardRef || parsed.qrRef) throw new BusinessError("REFERENCE_USED","Check the original receipt.");
      }

      throw error;
    }
  }

  throw new BusinessError(
    "POS_CONCURRENCY_RETRY_EXHAUSTED",
    "POS sale could not be finalized after concurrent updates.",
  );
}

export async function getPosCatalog() {
  const store = await prisma.location.findFirst({
    where: {
      code: "STORE_MAIN",
      type: LocationType.STORE,
      active: true,
    },
  });

  if (!store) {
    throw new BusinessError(
      "STORE_NOT_FOUND",
      "The V1 store is not available.",
    );
  }

  const products = await prisma.product.findMany({
    where: {
      active: true,
    },
    orderBy: {
      name: "asc",
    },
    include: {
      packs:true,
      stockBalances: {
        where: {
          locationId: store.id,
        },
        take: 1,
      },
    },
  });

  const availableToSell = await saleableLots(prisma);
  return products.map((product) => {
    const balance = product.stockBalances[0];
    const onHand = balance?.onHand ?? new Prisma.Decimal(0);
    const reserved = balance?.reserved ?? new Prisma.Decimal(0);

    return {
      id: product.id,
      sku: product.sku,
      barcode: product.barcode,
      packs:product.packs.map(p=>({code:p.code,label:p.label,units:p.units.toString()})),
      name: product.name,
      unit: product.unit,
      available: availableToSell(product, store.id, onHand, reserved).toString(),
    };
  });
}

export async function getSaleById(saleId: string) {
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    include: saleInclude,
  });

  if (!sale) {
    return null;
  }

  const [payment, loyaltyTransaction] = await Promise.all([
    prisma.payment.findUnique({
      where: {
        sourceType_sourceId: {
          sourceType: PaymentSourceType.SALE,
          sourceId: sale.id,
        },
      },
    }),
    sale.customerId
      ? prisma.loyaltyTransaction.findUnique({
          where: {
            idempotencyKey: `loyalty-sale:${sale.id}`,
          },
        })
      : Promise.resolve(null),
  ]);

  return { sale, payment, loyaltyTransaction };
}

export async function getSalePage(page = 1, pageSize = 30, receipt = "") {
  const where=receipt?{receiptNumber:{contains:receipt,mode:Prisma.QueryMode.insensitive}}:{};
  const normalizedPage = Math.max(1, page);
  const normalizedPageSize = Math.min(Math.max(pageSize, 1), 100);

  const [sales, total] = await Promise.all([
    prisma.sale.findMany({where,
      orderBy: { finalizedAt: "desc" },
      skip: (normalizedPage - 1) * normalizedPageSize,
      take: normalizedPageSize,
      include: saleInclude,
    }),
    prisma.sale.count({where}),
  ]);

  const saleIds = sales.map((sale) => sale.id);
  const payments = saleIds.length
    ? await prisma.payment.findMany({
        where: {
          sourceType: PaymentSourceType.SALE,
          sourceId: { in: saleIds },
        },
      })
    : [];

  const paymentBySaleId = new Map(
    payments.map((payment) => [payment.sourceId, payment]),
  );

  return {
    sales: sales.map((sale) => ({
      sale,
      payment: paymentBySaleId.get(sale.id) ?? null,
    })),
    total,
    page: normalizedPage,
    pageSize: normalizedPageSize,
    totalPages: Math.max(1, Math.ceil(total / normalizedPageSize)),
  };
}

export { PaymentMethod };
