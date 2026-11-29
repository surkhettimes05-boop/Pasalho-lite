import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  InventoryMovementType,
  PaymentMethod,
  Role,
} from "@/generated/prisma/client";
import type { SessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { quotePosPricing } from "@/modules/pricing/pricing.service";
import { finalizeSale, getPosCatalog } from "@/modules/pos/pos.service";
import { createProduct } from "@/modules/products/product.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { createSupplier } from "@/modules/receiving/supplier.service";
import { installModernPricingMock } from "./helpers/modern-pricing-mock";
import {
  createTransfer,
  dispatchTransfer,
  markTransferReady,
  receiveTransfer,
} from "@/modules/transfers/transfer.service";

const suffix = randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();
const barcode = `LITE${suffix}`;
const saleKey = `lite-local-pos-${suffix}`;
let owner: SessionUser;
let cashier: SessionUser;
let warehouse: SessionUser;
let productId: string;
let storeId: string;
let restoreFetch: (() => void) | undefined;

beforeAll(async () => {
  const seededOwner = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
  });
  owner = { ...seededOwner, role: Role.OWNER_ADMIN };
  cashier = { ...owner, role: Role.CASHIER_STORE };
  warehouse = { ...owner, role: Role.WAREHOUSE_STAFF };
  storeId = (await prisma.location.findUniqueOrThrow({ where: { code: "STORE_MAIN" } })).id;

  const product = await createProduct(owner, {
    sku: `LITE-P0-${suffix}`,
    barcode,
    name: "Local billing test rice 1 kg",
    category: "Test grocery",
    unit: "bag",
    costPrice: "100.00",
    sellingPrice: "150.00",
    mrp: "160.00",
    warehouseMinStock: "0",
    storeMinStock: "0",
    active: true,
  });
  productId = product.id;
  const supplier = await createSupplier(owner, {
    name: `Local POS test supplier ${suffix}`,
    phone: "",
    notes: "Isolated integration fixture",
  });
  const receipt = await postPurchaseReceipt(warehouse, {
    supplierId: supplier.id,
    supplierReference: `LITE-P0-REC-${suffix}`,
    notes: "Isolated billing fixture",
    idempotencyKey: `lite-p0-receipt-${suffix}`,
    items: [{ productId, quantity: "5", unitCost: "100.00" }],
  });
  const transfer = await createTransfer(warehouse, {
    notes: `Isolated billing fixture ${suffix}`,
    items: [{ productId, requestedQuantity: "5" }],
  });
  await markTransferReady(warehouse, transfer.id);
  const dispatched = await dispatchTransfer(warehouse, transfer.id, {
    idempotencyKey: `lite-p0-transfer-dispatch-${suffix}`,
  });
  await receiveTransfer(cashier, transfer.id, {
    idempotencyKey: `lite-p0-transfer-receive-${suffix}`,
    items: [{ transferItemId: dispatched.items[0].id, receivedQuantity: "5", discrepancyReason: "" }],
  });
  expect(receipt.items).toHaveLength(1);
});

afterAll(() => restoreFetch?.());

describe("ordinary POS pricing outage", () => {
  it("blocks sale without any payment or inventory effect when Modern Trade is unavailable", async () => {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("Modern Trade intentionally unavailable in this test");
    }));
    restoreFetch = () => {
      vi.stubGlobal("fetch", originalFetch);
      vi.unstubAllGlobals();
    };

    const catalog = await getPosCatalog();
    const scanned = catalog.find((item) => item.barcode === barcode);
    expect(scanned).toMatchObject({ id: productId, sku: `LITE-P0-${suffix}`, available: "5" });

    await expect(quotePosPricing(cashier, {
      customerId: null,
      items: [{ productId, quantity: "1" }],
    })).rejects.toMatchObject({ code: "PRICING_SERVICE_UNAVAILABLE" });

    await expect(finalizeSale(cashier, {
      idempotencyKey: saleKey,
      paymentMethod: PaymentMethod.CASH,
      customerId: null,
      items: [{ productId, quantity: "1" }],
    })).rejects.toMatchObject({ code: "PRICING_SERVICE_UNAVAILABLE" });

    const balance = await prisma.stockBalance.findUniqueOrThrow({
      where: { productId_locationId: { productId, locationId: storeId } },
    });
    expect(balance.onHand.toString()).toBe("5");
    expect(await prisma.sale.count({ where: { idempotencyKey: saleKey } })).toBe(0);
    expect(await prisma.payment.count({ where: { idempotencyKey: `pos-payment:${saleKey}` } })).toBe(0);
    expect(await prisma.inventoryMovement.count({
      where: {
        type: InventoryMovementType.POS_SALE,
        idempotencyKey: { startsWith: `pos-sale:${saleKey}:` },
      },
    })).toBe(0);
    expect(globalThis.fetch).toHaveBeenCalled();
    restoreFetch?.();
    restoreFetch = undefined;
  });

  it("rejects mismatched, expired and replayed quotes without duplicate effects", async () => {
    const restorePricingMock = installModernPricingMock();
    try {
      const cart = [{ productId, quantity: "1" }];
      const quote = await quotePosPricing(cashier, { customerId: null, items: cart });
      await expect(finalizeSale(cashier, {
        idempotencyKey: `${saleKey}-mismatch`,
        paymentMethod: PaymentMethod.CASH,
        signedQuoteToken: quote.signedQuoteToken,
        items: [{ productId, quantity: "2" }],
      })).rejects.toMatchObject({ code: "QUOTE_MISMATCH" });

      restorePricingMock.expireQuote(quote.signedQuoteToken);
      await expect(finalizeSale(cashier, {
        idempotencyKey: `${saleKey}-expired`,
        paymentMethod: PaymentMethod.CASH,
        signedQuoteToken: quote.signedQuoteToken,
        items: cart,
      })).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });

      const fresh = await quotePosPricing(cashier, { customerId: null, items: cart });
      const key = `${saleKey}-accepted`;
      const command = {
        idempotencyKey: key,
        paymentMethod: PaymentMethod.CASH,
        signedQuoteToken: fresh.signedQuoteToken,
        items: cart,
      };
      const accepted = await finalizeSale(cashier, command);
      expect(accepted.payment.amount.toFixed(2)).toBe("150.00");
      expect((await finalizeSale(cashier, command)).sale.id).toBe(accepted.sale.id);
      await expect(finalizeSale(cashier, {
        ...command,
        idempotencyKey: `${saleKey}-replayed-token`,
      })).rejects.toMatchObject({ code: "QUOTE_REPLAY" });
      expect(await prisma.sale.count({ where: { idempotencyKey: key } })).toBe(1);
      expect(await prisma.payment.count({ where: { sourceType: "SALE", sourceId: accepted.sale.id } })).toBe(1);
      expect(await prisma.inventoryMovement.count({ where: { referenceType: "SALE", referenceId: accepted.sale.id } })).toBe(1);
      expect((await prisma.stockBalance.findUniqueOrThrow({
        where: { productId_locationId: { productId, locationId: storeId } },
      })).onHand.toString()).toBe("4");
    } finally {
      restorePricingMock();
    }
  });
});
