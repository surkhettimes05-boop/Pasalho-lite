import { founderPass } from "./helpers/founder";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PaymentMethod,
  PaymentSourceType,
  PaymentStatus,
  ReturnKind,
  ReturnSourceType,
  Role,
  SaleStatus,
} from "@/generated/prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { createCustomer } from "@/modules/customers/customer.service";
import { createCreator, enrollLiteMember, saveMemberPriceRule } from "@/modules/membership/membership.service";
import {
  adjustInventory,
  reconcileInventoryBalance,
} from "@/modules/inventory/inventory.service";
import { reconcileLoyaltyAccount } from "@/modules/loyalty/loyalty.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { processReturn } from "@/modules/returns/return.service";
import { updateProduct } from "@/modules/products/product.service";
import { installModernPricingMock } from "./helpers/modern-pricing-mock";

const suffix = randomUUID().slice(0, 8);
const digits = suffix.replace(/\D/g, "").padEnd(8, "7").slice(0, 8);

let owner: SessionUser;
let cashier: SessionUser;
let productId: string;
let customerId: string;
let storeId: string;
let saleId: string;
let saleLineId: string;
let firstReturnId: string;
let restorePricingMock: ReturnType<typeof installModernPricingMock>;

beforeAll(async () => {
  restorePricingMock = installModernPricingMock();
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
  });

  owner = { id: user.id, name: user.name, email: user.email, role: user.role };
  cashier = { ...owner, role: Role.CASHIER_STORE };

  storeId = (
    await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } })
  ).id;

  productId = (
    await createProduct(owner, {
      sku: `P7POS-${suffix}`,
      barcode: `87${digits}`,
      name: "Phase 7 POS Return Product",
      category: "Test",
      unit: "pcs",
      costPrice: "300.00",
      sellingPrice: "600.00",
      mrp: "650.00",
      warehouseMinStock: "0",
      storeMinStock: "0",
      active: true,
    })
  ).id;

  customerId = (
    await createCustomer(cashier, {
      phone: `98${digits}`,
      name: "Phase 7 POS Customer",
      notes: "",
    })
  ).id;
  const creator = await createCreator(owner, { code: `P7${suffix}`.toUpperCase(), name: "Phase 7 creator", phone: `96${digits}` });
  await enrollLiteMember(owner, { customerId, tier: "FOUNDING_1000", creatorCode: null, founderPass: await founderPass(customerId, creator.code), phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" });

  await adjustInventory(owner, {
    productId,
    locationId: storeId,
    direction: "IN",
    quantity: "10",
    reason: "Phase 7 POS test opening stock",
    idempotencyKey: `p7-pos-opening-${suffix}`,
  });

  const sale = await finalizeSale(cashier, {
    idempotencyKey: `p7-pos-sale-${suffix}`,
    paymentMethod: PaymentMethod.CASH,
    customerId,
    items: [{ productId, quantity: "2" }],
  });

  saleId = sale.sale.id;
  saleLineId = sale.sale.items[0].id;
});
afterAll(() => restorePricingMock?.());
async function stock() {
  return prisma.stockBalance.findUniqueOrThrow({
    where: {
      productId_locationId: {
        productId,
        locationId: storeId,
      },
    },
  });
}

async function payment() {
  return prisma.payment.findUniqueOrThrow({
    where: {
      sourceType_sourceId: {
        sourceType: PaymentSourceType.SALE,
        sourceId: saleId,
      },
    },
  });
}

describe("Phase 7 POS returns and refunds", () => {
  it("starts from finalized sale with stock 8 and loyalty 2 points / Rs 200 remainder", async () => {
    const earn = await prisma.creatorCommissionEntry.findUniqueOrThrow({ where: { idempotencyKey: `creator-earn:SALE:${saleId}` } });
    expect(earn.amount.toFixed(2)).toBe("12.00");
    expect(earn.eligibleSpend.toFixed(2)).toBe("1200.00");

    const balance = await stock();
    expect(balance.onHand.toString()).toBe("8");

    const loyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
      where: { customerId },
    });
    expect(loyalty.pointBalance).toBe(2);
    expect(loyalty.spendRemainder.toFixed(2)).toBe("200.00");
  });

  it("rejects unauthorized pricing and refunds without financial mutation", async () => {
    const beforeStock = (await stock()).onHand.toString();
    const beforePayment = (await payment()).refundedAmount.toFixed(2);
    const key = "security-" + suffix;
    const saleInput = { idempotencyKey: key, paymentMethod: PaymentMethod.CASH, customerId, items: [{ productId, quantity: "1", unitPrice: "0.01" }] };
    await expect(finalizeSale(cashier, saleInput)).rejects.toThrow();
    expect(await prisma.sale.count({where:{idempotencyKey:key}})).toBe(0);
    const product = await prisma.product.findUniqueOrThrow({where:{id:productId}});
    await expect(updateProduct(cashier, productId, {
      sku:product.sku, barcode:product.barcode ?? "", name:product.name, category:"Test", unit:product.unit,
      costPrice:"300.00", sellingPrice:"0.01", mrp:"650.00", warehouseMinStock:"0", storeMinStock:"0", active:true
    })).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
    expect((await prisma.product.findUniqueOrThrow({where:{id:productId}})).sellingPrice.toFixed(2)).toBe("600.00");
    const refund = {sourceType:ReturnSourceType.SALE,sourceId:saleId,reason:"Security regression",idempotencyKey:key,items:[{originalLineId:saleLineId,quantity:"1",physicallyReturned:false,restockQuantity:"0"}]};
    await expect(processReturn({...cashier,role:Role.WAREHOUSE_STAFF},refund)).rejects.toMatchObject({code:"UNAUTHORIZED_ACTION"});
    await expect(processReturn(cashier,refund)).rejects.toMatchObject({code:"UNUSUAL_REFUND_REQUIRES_ADMIN"});
    expect(await prisma.returnRecord.count({where:{idempotencyKey:key}})).toBe(0);
    expect((await stock()).onHand.toString()).toBe(beforeStock);
    expect((await payment()).refundedAmount.toFixed(2)).toBe(beforePayment);
  });

  it("returns one unit atomically: restock +1, refund Rs 600, loyalty reverses correctly", async () => {
    const result = await processReturn(cashier, {
      sourceType: ReturnSourceType.SALE,
      sourceId: saleId,
      reason: "Customer returned one sealed unit",
      idempotencyKey: `p7-pos-return-one-${suffix}`,
      items: [
        {
          originalLineId: saleLineId,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "1",
        },
      ],
    });

    firstReturnId = result.id;

    const reversal = await prisma.creatorCommissionEntry.findUniqueOrThrow({ where: { idempotencyKey: `creator-reversal:${firstReturnId}` } });
    expect(reversal.originSourceId).toBe(saleId);
    expect(reversal.eligibleSpend.toFixed(2)).toBe("-600.00");
    expect(reversal.amount.toFixed(2)).toBe("-6.00");

    expect(result.kind).toBe(ReturnKind.REFUND);
    expect(result.refundAmount.toFixed(2)).toBe("600.00");
    expect(result.items[0].refundAmount.toFixed(2)).toBe("600.00");
    expect(result.items[0].restockQuantity.toString()).toBe("1");

    expect((await stock()).onHand.toString()).toBe("9");

    const paid = await payment();
    expect(paid.refundedAmount.toFixed(2)).toBe("600.00");
    expect(paid.status).toBe(PaymentStatus.PARTIALLY_REFUNDED);

    const sale = await prisma.sale.findUniqueOrThrow({
      where: { id: saleId },
    });
    expect(sale.status).toBe(SaleStatus.PARTIALLY_RETURNED);
    expect(sale.paymentStatus).toBe(PaymentStatus.PARTIALLY_REFUNDED);

    const loyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
      where: { customerId },
    });
    expect(loyalty.pointBalance).toBe(1);
    expect(loyalty.spendRemainder.toFixed(2)).toBe("100.00");

    const reconciliation = await reconcileInventoryBalance(productId, storeId);
    expect(reconciliation.matches).toBe(true);

    const loyaltyReconciliation = await reconcileLoyaltyAccount(customerId);
    expect(loyaltyReconciliation.matches).toBe(true);
    expect(loyaltyReconciliation.ledgerEligibleSpend.toFixed(2)).toBe("600.00");
  });

  it("replays the same return with zero duplicate effects", async () => {
    const replay = await processReturn(cashier, {
      sourceType: ReturnSourceType.SALE,
      sourceId: saleId,
      reason: "Customer returned one sealed unit",
      idempotencyKey: `p7-pos-return-one-${suffix}`,
      items: [
        {
          originalLineId: saleLineId,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "1",
        },
      ],
    });

    expect(replay.id).toBe(firstReturnId);
    expect((await stock()).onHand.toString()).toBe("9");
    expect((await payment()).refundedAmount.toFixed(2)).toBe("600.00");
    expect(await prisma.creatorCommissionEntry.count({ where: { idempotencyKey: `creator-reversal:${firstReturnId}` } })).toBe(1);

    expect(
      await prisma.returnRecord.count({
        where: { idempotencyKey: `p7-pos-return-one-${suffix}` },
      }),
    ).toBe(1);

    expect(
      await prisma.inventoryMovement.count({
        where: {
          referenceType: "RETURN",
          referenceId: firstReturnId,
        },
      }),
    ).toBe(1);

    expect(
      await prisma.loyaltyTransaction.count({
        where: { idempotencyKey: `loyalty-return:${firstReturnId}` },
      }),
    ).toBe(1);
  });

  it("rejects over-return with no stock, payment, or loyalty mutation", async () => {
    const beforeStock = await stock();
    const beforePayment = await payment();
    const beforeLoyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
      where: { customerId },
    });

    await expect(
      processReturn(cashier, {
        sourceType: ReturnSourceType.SALE,
        sourceId: saleId,
        reason: "Invalid excess return",
        idempotencyKey: `p7-pos-excess-${suffix}`,
        items: [
          {
            originalLineId: saleLineId,
            quantity: "2",
            physicallyReturned: true,
            restockQuantity: "2",
          },
        ],
      }),
    ).rejects.toMatchObject<Partial<BusinessError>>({
      code: "RETURN_QUANTITY_EXCEEDED",
    });

    expect((await stock()).onHand.toString()).toBe(beforeStock.onHand.toString());
    expect((await payment()).refundedAmount.toFixed(2)).toBe(
      beforePayment.refundedAmount.toFixed(2),
    );

    const afterLoyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
      where: { customerId },
    });
    expect(afterLoyalty.pointBalance).toBe(beforeLoyalty.pointBalance);
    expect(afterLoyalty.spendRemainder.toFixed(2)).toBe(
      beforeLoyalty.spendRemainder.toFixed(2),
    );
  });

  it("allows returned-but-damaged item with refund and zero restock", async () => {
    const result = await processReturn(cashier, {
      sourceType: ReturnSourceType.SALE,
      sourceId: saleId,
      reason: "Returned item damaged and cannot be resold",
      idempotencyKey: `p7-pos-return-damaged-${suffix}`,
      items: [
        {
          originalLineId: saleLineId,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "0",
        },
      ],
    });

    expect(result.refundAmount.toFixed(2)).toBe("600.00");
    expect(result.items[0].physicallyReturned).toBe(true);
    expect(result.items[0].restockQuantity.toString()).toBe("0");

    expect((await stock()).onHand.toString()).toBe("9");

    const paid = await payment();
    expect(paid.refundedAmount.toFixed(2)).toBe("1200.00");
    expect(paid.status).toBe(PaymentStatus.REFUNDED);

    const sale = await prisma.sale.findUniqueOrThrow({
      where: { id: saleId },
    });
    expect(sale.status).toBe(SaleStatus.RETURNED);
    expect(sale.paymentStatus).toBe(PaymentStatus.REFUNDED);

    const loyalty = await prisma.loyaltyAccount.findUniqueOrThrow({
      where: { customerId },
    });
    expect(loyalty.pointBalance).toBe(0);
    expect(loyalty.spendRemainder.toFixed(2)).toBe("0.00");
  });

  it("protects completed return evidence from mutation", async () => {
    const record = await prisma.returnRecord.findUniqueOrThrow({
      where: { id: firstReturnId },
      include: { items: true },
    });

    await expect(
      prisma.returnRecord.update({
        where: { id: record.id },
        data: { reason: "Rewrite history" },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.returnItem.update({
        where: { id: record.items[0].id },
        data: { refundAmount: "1.00" },
      }),
    ).rejects.toThrow();
  });

  it("refunds partial and full member returns at the original quoted price", async () => {
    const member = await createCustomer(cashier, {
      phone: `97${digits}`,
      name: "Discounted Return Member",
      notes: "",
    });
    await enrollLiteMember(owner, { customerId: member.id, tier: "REGISTERED_MEMBER", creatorCode: null, phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" });
    await saveMemberPriceRule(owner, { productId, tier: "REGISTERED_MEMBER", channel: "POS", memberPrice: "595.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });
    const sale = await finalizeSale(cashier, {
      idempotencyKey: `p7-lite-price-sale-${suffix}`,
      paymentMethod: PaymentMethod.CASH,
      customerId: member.id,
      items: [{ productId, quantity: "2" }],
    });
    const line = sale.sale.items[0];
    expect(line.appliedUnitPrice?.toFixed(2)).toBe("595.00");
    expect(line.discountAmount.toFixed(2)).toBe("10.00");
    expect(sale.payment.amount.toFixed(2)).toBe("1190.00");

    const currentProduct = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
    });
    await updateProduct(owner, productId, {
      sku: currentProduct.sku,
      barcode: currentProduct.barcode ?? "",
      name: currentProduct.name,
      category: "Test",
      unit: currentProduct.unit,
      costPrice: currentProduct.costPrice.toFixed(2),
      sellingPrice: "700.00",
      mrp: "750.00",
      warehouseMinStock: currentProduct.warehouseMinStock.toString(),
      storeMinStock: currentProduct.storeMinStock.toString(),
      active: true,
    });

    const partial = await processReturn(cashier, {
      sourceType: ReturnSourceType.SALE,
      sourceId: sale.sale.id,
      reason: "One Lite-priced unit returned",
      idempotencyKey: `p7-lite-price-return-one-${suffix}`,
      items: [
        {
          originalLineId: line.id,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "1",
        },
      ],
    });
    expect(partial.refundAmount.toFixed(2)).toBe("595.00");

    const finalReturn = await processReturn(cashier, {
      sourceType: ReturnSourceType.SALE,
      sourceId: sale.sale.id,
      reason: "Final Lite-priced unit returned",
      idempotencyKey: `p7-lite-price-return-two-${suffix}`,
      items: [
        {
          originalLineId: line.id,
          quantity: "1",
          physicallyReturned: true,
          restockQuantity: "1",
        },
      ],
    });
    expect(finalReturn.refundAmount.toFixed(2)).toBe("595.00");
    expect(
      (
        await prisma.payment.findUniqueOrThrow({
          where: {
            sourceType_sourceId: {
              sourceType: PaymentSourceType.SALE,
              sourceId: sale.sale.id,
            },
          },
        })
      ).refundedAmount.toFixed(2),
    ).toBe("1190.00");
  });
});

it("counts split tenders once and caps cumulative cash refunds at cash received", async () => {
  const { getDailyClosePreview } = await import("@/modules/daily-close/daily-close.service");
  const { getNepalOperatingDateKey } = await import("@/lib/time");
  const day = getNepalOperatingDateKey();
  const before = (await getDailyClosePreview(day)).snapshot;
  const splitItem = await createProduct(owner, {
    sku: `SPLIT-${suffix}`, barcode: "", name:"Split fixture", category:"Test", unit:"pcs",
    costPrice:"300", sellingPrice:"600", mrp:"650", warehouseMinStock:"0", storeMinStock:"0", active:true,
  });
  await adjustInventory(owner,{productId:splitItem.id,locationId:storeId,direction:"IN",quantity:"2",
    idempotencyKey:randomUUID(),reason:"Split tender test"});
  const input = {paymentMethod:PaymentMethod.SPLIT,cashPortion:"800",idempotencyKey:randomUUID(),items:[{productId:splitItem.id,quantity:"2"}]};
  await expect(finalizeSale(cashier,{...input,cashPortion:"1200",idempotencyKey:randomUUID()})).rejects.toMatchObject({code:"INVALID_SPLIT"});
  const {sale} = await finalizeSale(cashier,input);
  expect((await finalizeSale(cashier,input)).sale.id).toBe(sale.id);
  await expect(finalizeSale(cashier,{...input,cashPortion:"900"})).rejects.toMatchObject({code:"IDEMPOTENCY_CONFLICT"});
  const paid=(await getDailyClosePreview(day)).snapshot;
  expect(paid.expectedCash.sub(before.expectedCash).toString()).toBe("800");
  expect(paid.qrNonCashSales.sub(before.qrNonCashSales).toString()).toBe("400");
  for (const expected of ["600","200"]) {
    const refund=await processReturn(cashier,{sourceType:ReturnSourceType.SALE,sourceId:sale.id,
      idempotencyKey:randomUUID(),reason:"Test partial return",items:[{originalLineId:sale.items[0].id,
      quantity:"1",physicallyReturned:true,restockQuantity:"1"}]});
    expect(refund.cashPortion?.toString()).toBe(expected);
  }
  expect((await getDailyClosePreview(day)).snapshot.expectedCash.eq(before.expectedCash)).toBe(true);
});
