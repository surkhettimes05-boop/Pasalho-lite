import { founderPass } from "./helpers/founder";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  InventoryMovementType,
  PaymentMethod,
  PaymentSourceType,
  PaymentStatus,
  Role,
  SaleStatus,
} from "@/generated/prisma/client";
import { AuthorizationError } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import {
  getPosMembershipSnapshot,
  quotePosPricing,
} from "@/modules/pricing/pricing.service";
import { adjustInventory, reconcileInventoryBalance } from "@/modules/inventory/inventory.service";
import { createCustomer } from "@/modules/customers/customer.service";
import { changeLiteMemberStatus, createCreator, enrollLiteMember, saveMemberPriceRule } from "@/modules/membership/membership.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { createProduct, updateProduct } from "@/modules/products/product.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { createSupplier } from "@/modules/receiving/supplier.service";
import { installModernPricingMock } from "./helpers/modern-pricing-mock";
import { GET as getCreatorCommissionFeed } from "@/app/api/internal/creator-commissions/route";

const suffix = randomUUID().slice(0, 8);
const primarySaleKey = `phase4-sale-${suffix}`;

let owner: SessionUser;
let cashier: SessionUser;
let warehouseActor: SessionUser;
let productId: string;
let storeId: string;
let primarySaleId: string;
let restorePricingMock: ReturnType<typeof installModernPricingMock>;

beforeAll(async () => {
  restorePricingMock = installModernPricingMock();
  const ownerRecord = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
  });

  owner = {
    id: ownerRecord.id,
    name: ownerRecord.name,
    email: ownerRecord.email,
    role: ownerRecord.role,
  };

  cashier = {
    ...owner,
    role: Role.CASHIER_STORE,
  };

  warehouseActor = {
    ...owner,
    role: Role.WAREHOUSE_STAFF,
  };

  const store = await prisma.location.findUniqueOrThrow({
    where: { code: "STORE_MAIN" },
  });
  storeId = store.id;

  const product = await createProduct(owner, {
    sku: `PHASE4-${suffix}`,
    barcode: `64${suffix.replace(/\D/g, "").padEnd(10, "4").slice(0, 10)}`,
    name: "Phase 4 POS Product",
    category: "Test",
    unit: "pcs",
    costPrice: "70.00",
    sellingPrice: "100.00",
    mrp: "110.00",
    warehouseMinStock: "0",
    storeMinStock: "0",
    active: true,
  });
  productId = product.id;

  const supplier = await createSupplier(owner, {
    name: `Phase 4 Supplier ${suffix}`,
    phone: "",
    notes: "POS integration setup",
  });

  await postPurchaseReceipt(warehouseActor, {
    supplierId: supplier.id,
    supplierReference: `PHASE4-OPENING-${suffix}`,
    notes: "Opening POS test stock",
    idempotencyKey: `phase4-opening-receipt-${suffix}`,
    items: [
      {
        productId,
        quantity: "20",
        unitCost: "70.00",
      },
    ],
  });

});

afterAll(() => restorePricingMock?.());

async function storeBalance() {
  return prisma.stockBalance.findUniqueOrThrow({
    where: {
      productId_locationId: {
        productId,
        locationId: storeId,
      },
    },
  });
}

describe("Phase 4 POS", () => {
  it("rejects POS finalization from warehouse staff", async () => {
    await expect(
      finalizeSale(warehouseActor, {
        idempotencyKey: `phase4-unauthorized-${suffix}`,
        paymentMethod: PaymentMethod.CASH,
        items: [
          {
            productId,
            quantity: "1",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("finalizes cash sale: store 20 -> sell 3 -> store 17", async () => {
    expect((await storeBalance()).onHand.toString()).toBe("20");

    const result = await finalizeSale(cashier, {
      idempotencyKey: primarySaleKey,
      paymentMethod: PaymentMethod.CASH,
      items: [
        {
          productId,
          quantity: "3",
        },
      ],
    });

    primarySaleId = result.sale.id;

    expect(result.sale.status).toBe(SaleStatus.FINALIZED);
    expect(result.sale.customerId).toBeNull();
    expect(result.sale.subtotal.toFixed(2)).toBe("300.00");
    expect(result.sale.discountTotal.toFixed(2)).toBe("0.00");
    expect(result.sale.total.toFixed(2)).toBe("300.00");
    expect(result.sale.paymentStatus).toBe(PaymentStatus.PAID);
    expect(result.sale.items).toHaveLength(1);
    expect(result.sale.items[0].quantity.toString()).toBe("3");
    expect(result.sale.items[0].unitPrice.toFixed(2)).toBe("100.00");
    expect(result.sale.items[0].lineTotal.toFixed(2)).toBe("300.00");
    expect(result.sale.items[0].unitCostSnapshot?.toFixed(2)).toBe("70.00");

    expect(result.payment.sourceType).toBe(PaymentSourceType.SALE);
    expect(result.payment.sourceId).toBe(result.sale.id);
    expect(result.payment.method).toBe(PaymentMethod.CASH);
    expect(result.payment.status).toBe(PaymentStatus.PAID);
    expect(result.payment.amount.toFixed(2)).toBe("300.00");
    expect(result.payment.collectedAt).not.toBeNull();

    expect((await storeBalance()).onHand.toString()).toBe("17");

    const paymentCount = await prisma.payment.count({
      where: {
        sourceType: PaymentSourceType.SALE,
        sourceId: result.sale.id,
      },
    });
    const movementCount = await prisma.inventoryMovement.count({
      where: {
        referenceType: "SALE",
        referenceId: result.sale.id,
        type: InventoryMovementType.POS_SALE,
      },
    });

    expect(paymentCount).toBe(1);
    expect(movementCount).toBe(1);

    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: {
        referenceType: "SALE",
        referenceId: result.sale.id,
        type: InventoryMovementType.POS_SALE,
      },
    });

    expect(movement.locationId).toBe(storeId);
    expect(movement.quantityDelta.toString()).toBe("-3");

    const reconciliation = await reconcileInventoryBalance(
      productId,
      storeId,
    );

    expect(reconciliation.matches).toBe(true);
    expect(reconciliation.projectedOnHand.toString()).toBe("17");
  });

  it("replays finalization without duplicate sale, payment, stock deduction, or audit", async () => {
    const replay = await finalizeSale(cashier, {
      idempotencyKey: primarySaleKey,
      paymentMethod: PaymentMethod.CASH,
      items: [
        {
          productId,
          quantity: "3",
        },
      ],
    });

    expect(replay.sale.id).toBe(primarySaleId);
    expect((await storeBalance()).onHand.toString()).toBe("17");

    expect(
      await prisma.sale.count({
        where: { idempotencyKey: primarySaleKey },
      }),
    ).toBe(1);

    expect(
      await prisma.payment.count({
        where: {
          sourceType: PaymentSourceType.SALE,
          sourceId: primarySaleId,
        },
      }),
    ).toBe(1);

    expect(
      await prisma.inventoryMovement.count({
        where: {
          referenceType: "SALE",
          referenceId: primarySaleId,
          type: InventoryMovementType.POS_SALE,
        },
      }),
    ).toBe(1);

    expect(
      await prisma.auditLog.count({
        where: {
          entityType: "Sale",
          entityId: primarySaleId,
          action: "POS_SALE_FINALIZED",
        },
      }),
    ).toBe(1);
  });

  it("persists the Lite member quote, payment and creator commission", async () => {
    const customer = await createCustomer(cashier, {
      phone: `96${suffix.replace(/\D/g, "").padEnd(8, "6").slice(0, 8)}`,
      name: "Pricing Quote Member",
      notes: "",
    });
    const creator = await createCreator(owner, { code: `HARI${suffix}`.toUpperCase(), name: "Hari", phone: `97${suffix.replace(/\D/g, "").padEnd(8, "7").slice(0, 8)}` });
    const member = await enrollLiteMember(owner, { customerId: customer.id, tier: "FOUNDING_1000", creatorCode: null, founderPass: await founderPass(customer.id, creator.code), phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" });
    await expect(enrollLiteMember(cashier, { customerId: customer.id, tier: "REGISTERED_MEMBER", creatorCode: null, phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(prisma.customer.update({ where: { id: customer.id }, data: { creatorId: null } })).rejects.toThrow();
    await saveMemberPriceRule(owner, { productId, tier: "FOUNDING_1000", channel: "POS", memberPrice: "95.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });

    const result = await finalizeSale(cashier, {
      idempotencyKey: `phase4-member-pricing-${suffix}`,
      paymentMethod: PaymentMethod.CASH,
      customerId: customer.id,
      items: [{ productId, quantity: "1" }],
    });

    expect(result.sale.subtotal.toFixed(2)).toBe("100.00");
    expect(result.sale.discountTotal.toFixed(2)).toBe("5.00");
    expect(result.sale.total.toFixed(2)).toBe("95.00");
    expect(result.sale.pricingQuoteId).toBeTruthy();
    expect(result.sale.pricingRuleVersion).toBe(1);
    expect(result.sale.currency).toBe("NPR");
    expect(result.sale.membershipTierSnapshot).toBe("FOUNDING_1000");
    expect(result.sale.membershipStatusSnapshot).toBe("ACTIVE");
    expect(result.sale.membershipNumberSnapshot).toBe(member.membershipNumber);
    expect(result.sale.pricingQuoteSnapshot).toMatchObject({
      customerReference: customer.id,
      membershipNumber: member.membershipNumber,
      discountTotal: "5.00",
      finalTotal: "95.00",
    });
    expect(result.sale.items[0].regularUnitPrice?.toFixed(2)).toBe("100.00");
    expect(result.sale.items[0].appliedUnitPrice?.toFixed(2)).toBe("95.00");
    expect(result.sale.items[0].discountAmount.toFixed(2)).toBe("5.00");
    expect(result.sale.items[0].lineTotal.toFixed(2)).toBe("100.00");
    expect(result.sale.items[0].promotionSnapshot).not.toBeNull();
    expect(result.payment.amount.toFixed(2)).toBe("95.00");
    const commission = await prisma.creatorCommissionEntry.findUniqueOrThrow({ where: { idempotencyKey: `creator-earn:SALE:${result.sale.id}` } });
    expect(commission.amount.toFixed(2)).toBe("0.95");
    expect(commission.creatorId).toBe(creator.id);
    expect(commission.availableAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    expect((await storeBalance()).onHand.toString()).toBe("16");

    const exampleProduct = await createProduct(owner, {
      sku: `MEMBER-EXAMPLE-${suffix}`, barcode: `65${suffix.replace(/\D/g, "").padEnd(10, "5").slice(0, 10)}`,
      name: "Member commission example", category: "Test", unit: "pcs",
      costPrice: "700.00", sellingPrice: "1000.00", mrp: "1100.00",
      warehouseMinStock: "0", storeMinStock: "0", active: true,
    });
    const warehouse = await prisma.location.findFirstOrThrow({ where: { type: "WAREHOUSE", active: true } });
    await adjustInventory(owner, { productId: exampleProduct.id, locationId: warehouse.id, direction: "IN", quantity: "1", reason: "Member commission acceptance warehouse stock", idempotencyKey: `phase4-member-example-warehouse-${suffix}` });
    await adjustInventory(owner, { productId: exampleProduct.id, locationId: storeId, direction: "IN", quantity: "2", reason: "Member commission acceptance store stock", idempotencyKey: `phase4-member-example-store-${suffix}` });
    await saveMemberPriceRule(owner, { productId: exampleProduct.id, tier: "FOUNDING_1000", channel: "POS", memberPrice: "900.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });
    const exampleInput = { idempotencyKey: `phase4-member-example-${suffix}`, paymentMethod: PaymentMethod.CASH, customerId: customer.id, items: [{ productId: exampleProduct.id, quantity: "1" }] };
    const example = await finalizeSale(cashier, exampleInput);
    const replay = await finalizeSale(cashier, exampleInput);
    expect(replay.sale.id).toBe(example.sale.id);
    expect(example.sale.subtotal.toFixed(2)).toBe("1000.00");
    expect(example.sale.discountTotal.toFixed(2)).toBe("100.00");
    expect(example.sale.total.toFixed(2)).toBe("900.00");
    expect((await prisma.creatorCommissionEntry.findUniqueOrThrow({ where: { idempotencyKey: `creator-earn:SALE:${example.sale.id}` } })).amount.toFixed(2)).toBe("9.00");
    expect(await prisma.creatorCommissionEntry.count({ where: { sourceId: example.sale.id, eventType: "EARN" } })).toBe(1);
    const previousFeedToken = process.env.LITE_CREATOR_DASHBOARD_TOKEN;
    process.env.LITE_CREATOR_DASHBOARD_TOKEN = "phase4-read-only-dashboard-test-token-12345";
    try {
      const feedUrl = `http://localhost/api/internal/creator-commissions?code=${creator.code}`;
      expect((await getCreatorCommissionFeed(new NextRequest(feedUrl))).status).toBe(401);
      const feed = await getCreatorCommissionFeed(new NextRequest(feedUrl, { headers: { authorization: `Bearer ${process.env.LITE_CREATOR_DASHBOARD_TOKEN}` } }));
      expect(feed.status).toBe(200);
      const feedBody = await feed.json();
      expect(feedBody).toMatchObject({ code: creator.code, balance_npr: "9.95" });
      expect(feedBody.recent[0].amount_npr).toBe("9.00");
    } finally {
      if (previousFeedToken === undefined) delete process.env.LITE_CREATOR_DASHBOARD_TOKEN;
      else process.env.LITE_CREATOR_DASHBOARD_TOKEN = previousFeedToken;
    }
  });

  it("rejects creator self-referral during owner enrollment", async () => {
    const phone = `99${suffix.replace(/\D/g, "").padEnd(8, "3").slice(0, 8)}`;
    const customer = await createCustomer(cashier, { phone, name: "Self referral customer", notes: "" });
    const creator = await createCreator(owner, { code: `SELF${suffix}`.toUpperCase(), name: "Self referral creator", phone });
    await expect(enrollLiteMember(owner, { customerId: customer.id, tier: "FOUNDING_1000", creatorCode: null, founderPass: await founderPass(customer.id, creator.code), phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" })).rejects.toMatchObject({ code: "SELF_REFERRAL" });
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } })).membershipNumber).toBeNull();
  });

  it("does not queue creator credit for a cashier-entered unverified phone", async () => {
    const customer = await createCustomer(cashier, {
      phone: `981${parseInt(suffix, 16).toString().padStart(7, "0").slice(-7)}`,
      name: "Unverified Creator Test Customer",
      notes: "",
    });
    const result = await finalizeSale(cashier, {
      idempotencyKey: `phase4-unverified-creator-${suffix}`,
      paymentMethod: PaymentMethod.CASH,
      customerId: customer.id,
      items: [{ productId, quantity: "1" }],
    });
    expect(result.sale.status).toBe(SaleStatus.FINALIZED);
    expect(await prisma.creatorAttributionOutbox.findUnique({ where: { saleId: result.sale.id } })).toBeNull();
    await adjustInventory(owner, { productId, locationId: storeId, direction: "IN", quantity: "1", reason: "Restore isolated unverified creator test stock", idempotencyKey: `phase4-unverified-creator-restore-${suffix}` });
  });

  it("shows verified founding membership and excludes suspended pricing", async () => {
    const founding = await createCustomer(cashier, {
      phone: `980${parseInt(suffix, 16).toString().padStart(7, "0").slice(-7)}`,
      name: "Founding Pricing Member",
      notes: "",
    });
    const foundingMember = await enrollLiteMember(owner, { customerId: founding.id, founderPass: await founderPass(founding.id), tier: "FOUNDING_1000", creatorCode: null, phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" });
    await saveMemberPriceRule(owner, { productId, tier: "FOUNDING_1000", channel: "POS", memberPrice: "95.00", startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true });
    expect(await getPosMembershipSnapshot(cashier, founding.id)).toMatchObject({
      membershipNumber: foundingMember.membershipNumber,
      membershipTier: "FOUNDING_1000",
      membershipStatus: "ACTIVE",
    });

    const foundingQuote = await quotePosPricing(cashier, {
      customerId: founding.id,
      items: [{ productId, quantity: "1.25" }],
    });
    expect(foundingQuote.membershipNumber).toBe(foundingMember.membershipNumber);
    expect(foundingQuote.membershipTier).toBe("FOUNDING_1000");
    expect(foundingQuote.membershipStatus).toBe("ACTIVE");
    expect(foundingQuote.items[0].lineDiscount).toBe("6.25");
    expect(foundingQuote.items[0].lineTotal).toBe("118.75");

    const suspended = await createCustomer(cashier, {
      phone: `99${suffix.replace(/\D/g, "").padEnd(8, "2").slice(0, 8)}`,
      name: "Suspended Pricing Member",
      notes: "",
    });
    await enrollLiteMember(owner, { customerId: suspended.id, tier: "REGISTERED_MEMBER", creatorCode: null, phoneVerified: true, verificationMethod: "IN_PERSON", verificationNote: "Confirmed test phone" });
    await changeLiteMemberStatus(owner, { customerId: suspended.id, status: "SUSPENDED", reason: "Test suspension" });
    const suspendedQuote = await quotePosPricing(cashier, {
      customerId: suspended.id,
      items: [{ productId, quantity: "1" }],
    });
    expect(suspendedQuote.membershipStatus).toBe("SUSPENDED");
    expect(suspendedQuote.items[0].appliedUnitPrice).toBe("100.00");
    expect(suspendedQuote.discountTotal).toBe("0.00");
  });

  it("rejects reuse of POS idempotency key for a different command", async () => {
    await expect(
      finalizeSale(cashier, {
        idempotencyKey: primarySaleKey,
        paymentMethod: PaymentMethod.QR_NON_CASH,
        items: [
          {
            productId,
            quantity: "3",
          },
        ],
      }),
    ).rejects.toMatchObject<Partial<BusinessError>>({
      code: "IDEMPOTENCY_CONFLICT",
    });

    expect((await storeBalance()).onHand.toString()).toBe("16");
  });

  it("preserves historical sale price after product price changes", async () => {
    await updateProduct(owner, productId, {
      sku: `PHASE4-${suffix}`,
      barcode: `64${suffix.replace(/\D/g, "").padEnd(10, "4").slice(0, 10)}`,
      name: "Phase 4 POS Product",
      category: "Test",
      unit: "pcs",
      costPrice: "70.00",
      sellingPrice: "120.00",
      mrp: "130.00",
      warehouseMinStock: "0",
      storeMinStock: "0",
      active: true,
    });

    const historicalItem = await prisma.saleItem.findFirstOrThrow({
      where: {
        saleId: primarySaleId,
        productId,
      },
    });

    expect(historicalItem.unitPrice.toFixed(2)).toBe("100.00");
    expect(historicalItem.lineTotal.toFixed(2)).toBe("300.00");
  });

  it("rejects manual price, discount, and membership-tier fields", async () => {
    const before = await storeBalance();
    const key = `phase4-manipulated-${suffix}`;
    const manipulated = {
      idempotencyKey: key,
      paymentMethod: PaymentMethod.QR_NON_CASH,
      clientTotal: "1.00",
      clientUnitPrice: "1.00",
      discountTotal: "9999.00",
      membershipTier: "FOUNDING_1000",
      items: [
        {
          productId,
          quantity: "1",
          unitPrice: "1.00",
        },
      ],
    } as unknown as Parameters<typeof finalizeSale>[1];

    await expect(finalizeSale(cashier, manipulated)).rejects.toThrow();
    expect((await storeBalance()).onHand.toString()).toBe(
      before.onHand.toString(),
    );
    expect(await prisma.sale.count({ where: { idempotencyKey: key } })).toBe(0);
  });

  it("rejects insufficient available stock with zero partial records", async () => {
    const key = `phase4-insufficient-${suffix}`;
    const before = await storeBalance();

    await expect(
      finalizeSale(cashier, {
        idempotencyKey: key,
        paymentMethod: PaymentMethod.CASH,
        items: [
          {
            productId,
            quantity: "17",
          },
        ],
      }),
    ).rejects.toMatchObject<Partial<BusinessError>>({
      code: "INSUFFICIENT_STOCK",
    });

    expect((await storeBalance()).onHand.toString()).toBe(
      before.onHand.toString(),
    );
    expect(
      await prisma.sale.count({
        where: { idempotencyKey: key },
      }),
    ).toBe(0);
    expect(
      await prisma.payment.count({
        where: { idempotencyKey: `pos-payment:${key}` },
      }),
    ).toBe(0);
    expect(
      await prisma.inventoryMovement.count({
        where: {
          idempotencyKey: {
            startsWith: `pos-sale:${key}:`,
          },
        },
      }),
    ).toBe(0);
  });

  it("rejects inactive product sale with no inventory mutation", async () => {
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
    });

    await updateProduct(owner, productId, {
      sku: product.sku,
      barcode: product.barcode ?? "",
      name: product.name,
      category: product.category,
      unit: product.unit,
      costPrice: product.costPrice.toFixed(2),
      sellingPrice: product.sellingPrice.toFixed(2),
      mrp: product.mrp?.toFixed(2) ?? "",
      warehouseMinStock: product.warehouseMinStock.toString(),
      storeMinStock: product.storeMinStock.toString(),
      active: false,
    });

    const before = await storeBalance();
    const key = `phase4-inactive-${suffix}`;

    await expect(
      finalizeSale(owner, {
        idempotencyKey: key,
        paymentMethod: PaymentMethod.CASH,
        items: [
          {
            productId,
            quantity: "1",
          },
        ],
      }),
    ).rejects.toMatchObject<Partial<BusinessError>>({
      code: "PRODUCT_NOT_AVAILABLE",
    });

    expect((await storeBalance()).onHand.toString()).toBe(
      before.onHand.toString(),
    );
    expect(await prisma.sale.count({ where: { idempotencyKey: key } })).toBe(
      0,
    );
  });

  it("keeps finalized sale lines and payment amount immutable in PostgreSQL", async () => {
    const item = await prisma.saleItem.findFirstOrThrow({
      where: { saleId: primarySaleId },
    });
    const payment = await prisma.payment.findUniqueOrThrow({
      where: {
        sourceType_sourceId: {
          sourceType: PaymentSourceType.SALE,
          sourceId: primarySaleId,
        },
      },
    });

    await expect(
      prisma.saleItem.update({
        where: { id: item.id },
        data: { unitPrice: "1.00" },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.payment.update({
        where: { id: payment.id },
        data: { amount: "1.00" },
      }),
    ).rejects.toThrow();

    const persistedItem = await prisma.saleItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    const persistedPayment = await prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });

    expect(persistedItem.unitPrice.toFixed(2)).toBe("100.00");
    expect(persistedPayment.amount.toFixed(2)).toBe("300.00");
  });
});

it("replays a paid sale after earning is re-enabled and preserves weighted cost", async () => {
  const digits = parseInt(suffix, 16).toString().padStart(7, "0").slice(-7);
  const customer = await createCustomer(cashier, { name: "Replay customer", phone: `982${digits}`, notes: "" });
  const p = await createProduct(owner, {
    sku: `COST-${suffix}`, barcode: `690${digits}`, name: "Weighted example",
    category: "Test", unit: "pcs", costPrice: "100", sellingPrice: "180", mrp: "200",
    warehouseMinStock: "0", storeMinStock: "0", active: true,
  });
  const supplier = await createSupplier(owner, { name: `Costs ${suffix}`, phone: "", notes: "" });
  for (const unitCost of ["100", "150"]) {
    await postPurchaseReceipt(owner, { supplierId: supplier.id, notes: "",
      supplierReference: `cost-${unitCost}-${suffix}`, idempotencyKey: `cost-${unitCost}-${suffix}`,
      items: [{ productId: p.id, quantity: "100", unitCost }] });
  }
  const input = { customerId: customer.id, idempotencyKey: `retry-off-${suffix}`,
    paymentMethod: PaymentMethod.CASH, items: [{ productId: p.id, quantity: "100" }] };
  const previous = process.env.LOYALTY_EARN_ENABLED;
  try {
    process.env.LOYALTY_EARN_ENABLED = "false";
    const first = await finalizeSale(cashier, input);
    process.env.LOYALTY_EARN_ENABLED = "true";
    const replay = await finalizeSale(cashier, input);
    expect(replay.sale.id).toBe(first.sale.id);
    expect(replay.loyaltyTransaction).toBeNull();
    expect(first.sale.items[0].unitCostSnapshot?.toFixed(2)).toBe("125.00");
    const stock = await prisma.stockBalance.findUniqueOrThrow({
      where: { productId_locationId: { productId: p.id, locationId: storeId } },
    });
    expect(stock.onHand.toString()).toBe("100");
    expect(stock.averageUnitCost?.mul(stock.onHand).toFixed(2)).toBe("12500.00");
    const line = first.sale.items[0];
    expect(first.sale.total.sub(line.unitCostSnapshot!.mul(line.quantity)).toFixed(2)).toBe("5500.00");
    expect(await prisma.payment.count({where:{sourceId:first.sale.id}})).toBe(1);
    expect(await prisma.inventoryMovement.count({where:{referenceId:first.sale.id}})).toBe(1);
    await expect(finalizeSale(cashier, {...input, items:[{productId:p.id,quantity:"99"}]}))
      .rejects.toMatchObject({code:"IDEMPOTENCY_CONFLICT"});
  } finally {
    if (previous === undefined) delete process.env.LOYALTY_EARN_ENABLED;
    else process.env.LOYALTY_EARN_ENABLED = previous;
  }
});
