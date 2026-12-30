import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  InventoryMovementType,
  LocationType,
  PurchaseReceiptStatus,
  Role,
} from "@/generated/prisma/client";
import { AuthorizationError } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { BusinessError } from "@/lib/business-error";
import { prisma } from "@/lib/db";
import { reconcileInventoryBalance } from "@/modules/inventory/inventory.service";
import { createProduct } from "@/modules/products/product.service";
import { postPurchaseReceipt } from "@/modules/receiving/receipt.service";
import { createSupplier } from "@/modules/receiving/supplier.service";

const suffix = randomUUID().slice(0, 8);
const idempotencyKey = `phase2-receipt-${suffix}`;

let owner: SessionUser;
let warehouseActor: SessionUser;
let productId: string;
let supplierId: string;
let warehouseId: string;
let storeId: string;
let postedReceiptId: string;

beforeAll(async () => {
  const ownerRecord = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.SEED_OWNER_EMAIL!.toLowerCase() },
  });

  owner = {
    id: ownerRecord.id,
    name: ownerRecord.name,
    email: ownerRecord.email,
    role: ownerRecord.role,
  };

  warehouseActor = {
    ...owner,
    role: Role.WAREHOUSE_STAFF,
  };

  const warehouse = await prisma.location.findUniqueOrThrow({
    where: { code: "WAREHOUSE_MAIN" },
  });
  const store = await prisma.location.findUniqueOrThrow({
    where: { code: "STORE_MAIN" },
  });

  warehouseId = warehouse.id;
  storeId = store.id;

  const product = await createProduct(owner, {
    sku: `PHASE2-${suffix}`,
    barcode: `82${suffix.replace(/\D/g, "").padEnd(10, "7").slice(0, 10)}`,
    name: "Phase 2 Receiving Product",
    category: "Test",
    unit: "pcs",
    costPrice: "40.00",
    sellingPrice: "60.00",
    mrp: "65.00",
    warehouseMinStock: "5",
    storeMinStock: "2",
    active: true,
  });

  productId = product.id;

  const supplier = await createSupplier(owner, {
    name: `Phase 2 Supplier ${suffix}`,
    phone: "",
    notes: "Receiving integration test",
  });

  supplierId = supplier.id;
});

describe("Phase 2 direct store receiving", () => {
  it("rejects receipt posting from a cashier role", async () => {
    const cashier: SessionUser = {
      ...owner,
      role: Role.CASHIER_STORE,
    };

    await expect(
      postPurchaseReceipt(cashier, {
        supplierId,
        supplierReference: "DENIED",
        notes: "",
        idempotencyKey: `phase2-denied-${suffix}`,
        items: [
          {
            productId,
            quantity: "1",
            unitCost: "50.00",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("posts 100 units into store exactly once", async () => {
    const receipt = await postPurchaseReceipt(warehouseActor, {
      supplierId,
      supplierReference: `INV-${suffix}`,
      notes: "Initial Phase 2 receipt",
      idempotencyKey,
      items: [
        {
          productId,
          quantity: "100",
          unitCost: "50.00",
        },
      ],
    });

    postedReceiptId = receipt.id;

    expect(receipt.status).toBe(PurchaseReceiptStatus.POSTED);
    expect(receipt.items).toHaveLength(1);
    expect(receipt.items[0].quantity.toString()).toBe("100");
    expect(receipt.items[0].unitCost.toFixed(2)).toBe("50.00");
    expect(receipt.items[0].lineTotal.toFixed(2)).toBe("5000.00");

    const warehouseBalance = await prisma.stockBalance.findUnique({
      where: {
        productId_locationId: {
          productId,
          locationId: warehouseId,
        },
      },
    });
    const storeBalance = await prisma.stockBalance.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId,
          locationId: storeId,
        },
      },
    });

    expect(warehouseBalance).toBeNull();
    expect(storeBalance.onHand.toString()).toBe("100");
    expect(storeBalance.reserved.toString()).toBe("0");

    const movements = await prisma.inventoryMovement.findMany({
      where: {
        referenceType: "PURCHASE_RECEIPT",
        referenceId: receipt.id,
        productId,
      },
    });

    expect(movements).toHaveLength(1);
    expect(movements[0].type).toBe(
      InventoryMovementType.PURCHASE_RECEIPT,
    );
    expect(movements[0].quantityDelta.toString()).toBe("100");

    const reconciliation = await reconcileInventoryBalance(
      productId,
      storeId,
    );

    expect(reconciliation.matches).toBe(true);
    expect(reconciliation.projectedOnHand.toString()).toBe("100");
    expect(reconciliation.ledgerOnHand.toString()).toBe("100");

    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
    });

    expect(product.costPrice.toFixed(2)).toBe("40.00");

    const audit = await prisma.auditLog.findFirst({
      where: {
        entityType: "PurchaseReceipt",
        entityId: receipt.id,
        action: "PURCHASE_RECEIPT_POSTED",
      },
    });

    expect(audit).not.toBeNull();
  });

  it("replays the same receipt without duplicating receipt, movement, or stock", async () => {
    const replay = await postPurchaseReceipt(warehouseActor, {
      supplierId,
      supplierReference: `INV-${suffix}`,
      notes: "Initial Phase 2 receipt",
      idempotencyKey,
      items: [
        {
          productId,
          quantity: "100",
          unitCost: "50.00",
        },
      ],
    });

    expect(replay.id).toBe(postedReceiptId);

    const receiptCount = await prisma.purchaseReceipt.count({
      where: { idempotencyKey },
    });
    const movementCount = await prisma.inventoryMovement.count({
      where: {
        referenceType: "PURCHASE_RECEIPT",
        referenceId: postedReceiptId,
        productId,
      },
    });
    const storeBalance = await prisma.stockBalance.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId,
          locationId: storeId,
        },
      },
    });

    expect(receiptCount).toBe(1);
    expect(movementCount).toBe(1);
    expect(storeBalance.onHand.toString()).toBe("100");
  });

  it("rejects reuse of the receipt idempotency key for different contents", async () => {
    await expect(
      postPurchaseReceipt(warehouseActor, {
        supplierId,
        supplierReference: `INV-${suffix}`,
        notes: "Initial Phase 2 receipt",
        idempotencyKey,
        items: [
          {
            productId,
            quantity: "101",
            unitCost: "50.00",
          },
        ],
      }),
    ).rejects.toMatchObject<Partial<BusinessError>>({
      code: "IDEMPOTENCY_CONFLICT",
    });

    const storeBalance = await prisma.stockBalance.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId,
          locationId: storeId,
        },
      },
    });

    expect(storeBalance.onHand.toString()).toBe("100");
  });

  it("rejects duplicate product lines within one receipt", async () => {
    await expect(
      postPurchaseReceipt(owner, {
        supplierId,
        supplierReference: "DUPLICATE-LINE",
        notes: "",
        idempotencyKey: `phase2-duplicate-line-${suffix}`,
        items: [
          {
            productId,
            quantity: "1",
            unitCost: "50.00",
          },
          {
            productId,
            quantity: "2",
            unitCost: "50.00",
          },
        ],
      }),
    ).rejects.toThrow();

    const receipt = await prisma.purchaseReceipt.findUnique({
      where: {
        idempotencyKey: `phase2-duplicate-line-${suffix}`,
      },
    });

    expect(receipt).toBeNull();
  });

  it("keeps posted receipt facts immutable in PostgreSQL", async () => {
    await expect(
      prisma.purchaseReceipt.update({
        where: { id: postedReceiptId },
        data: {
          supplierReference: "MUTATED",
        },
      }),
    ).rejects.toThrow();

    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({
      where: { id: postedReceiptId },
    });

    expect(receipt.supplierReference).toBe(`INV-${suffix}`);
  });

  it("keeps posted receipt items append-only in PostgreSQL", async () => {
    const item = await prisma.purchaseReceiptItem.findFirstOrThrow({
      where: { purchaseReceiptId: postedReceiptId },
    });

    await expect(
      prisma.purchaseReceiptItem.update({
        where: { id: item.id },
        data: {
          quantity: "200",
        },
      }),
    ).rejects.toThrow();

    const persisted = await prisma.purchaseReceiptItem.findUniqueOrThrow({
      where: { id: item.id },
    });

    expect(persisted.quantity.toString()).toBe("100");
  });

  it("records receiving only against the store", async () => {
    const movements = await prisma.inventoryMovement.findMany({
      where: {
        referenceType: "PURCHASE_RECEIPT",
        referenceId: postedReceiptId,
      },
      include: {
        location: true,
      },
    });

    expect(movements).toHaveLength(1);
    expect(movements[0].location.id).toBe(storeId);
    expect(movements[0].location.type).toBe(LocationType.STORE);
    expect(movements[0].location.code).toBe("STORE_MAIN");
  });
});

it("uses bonus stock for effective cost, consumes earliest expiry and blocks expired lots", async () => {
  const { finalizeSale } = await import("@/modules/pos/pos.service");
  const product = await createProduct(owner, { sku: `LOT-${suffix}`, barcode: "", name: "Tracked cream",
    category: "Cosmetics", unit: "pcs", costPrice: "500", sellingPrice: "600", mrp: "700",
    warehouseMinStock: "0", storeMinStock: "0", active: true });
  const receive = (code: string, date: string, bonus: string) => postPurchaseReceipt(owner, {
    supplierId, supplierReference: code, notes: "", idempotencyKey: `lot-${code}-${suffix}`,
    items: [{ productId: product.id, quantity: "100", unitCost: "500", freeQuantity: bonus, lotCode: code, expiresOn: date }],
  });
  await receive("later", "2099-01-01", "10");
  await receive("later", "2099-01-01", "10");
  await expect(receive("later", "2099-01-01", "1")).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  const balance = await prisma.stockBalance.findFirstOrThrow({ where: { productId: product.id } });
  expect(balance.onHand.toString()).toBe("110");
  expect(balance.averageUnitCost?.mul(110).toFixed(2)).toBe("50000.00");
  await receive("first", "2098-01-01", "0");
  const sell = (key: string) => finalizeSale(owner, {
    paymentMethod: "CASH", items: [{ productId: product.id, quantity: "101" }],
    idempotencyKey: `lot-sale-${suffix}-${key}`,
  });
  await sell("ok");
  const lots = await prisma.stockLot.findMany({where:{productId:product.id},orderBy:{expiresOn:"asc"}});
  expect(lots.map(x=>x.remaining.toString())).toEqual(["0","109"]);
  await prisma.stockLot.update({ where: {id:lots[1].id},data:{expiresOn:new Date("2020-01-01")} });
  await expect(sell("expired")).rejects.toMatchObject({code:"LOT_UNAVAILABLE"});
  expect(await prisma.sale.count({where:{idempotencyKey:`lot-sale-${suffix}-expired`}})).toBe(0);
});

it("records supplier credit, rejects duplicate and excessive payments and posts cash exactly once", async () => {
  const {settleReceipt,outstanding} = await import("@/modules/receiving/payable");
  const receipt=await postPurchaseReceipt(owner,{
    supplierId, supplierReference: "credit-"+suffix, notes:"", dueOn:"2030-01-01",
    idempotencyKey:randomUUID(), items:[{productId,quantity:"2",unitCost:"50"}],
  });
  const payment={receiptId:receipt.id,reference:"test-bank-"+suffix,amount:"40",method:"BANK",idempotencyKey:randomUUID()};
  await expect(settleReceipt(warehouseActor,payment)).rejects.toBeInstanceOf(AuthorizationError);
  const first=await settleReceipt(owner,payment);
  expect((await settleReceipt(owner,payment)).id).toBe(first.id);
  expect((await outstanding(owner.role)).find(r=>r.id===receipt.id)?.balance.toString()).toBe("60");
  await expect(settleReceipt(owner,{...payment,idempotencyKey:randomUUID(),reference:"excess",amount:"61"}))
    .rejects.toMatchObject({code:"OVERPAYMENT"});
  const attempts=await Promise.allSettled(["A","B"].map(reference=>settleReceipt(owner,{
    ...payment,method:"CASH",reference:"cash-"+reference,amount:"60",idempotencyKey:randomUUID(),
  })));
  expect(attempts.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  const rows=await prisma.supplierSettlement.findMany({where:{receiptId:receipt.id}});
  expect(rows).toHaveLength(2);
  const movement=await prisma.cashMovement.findMany({where:{referenceType:"SUPPLIER_SETTLEMENT",referenceId:{in:rows.map(r=>r.id)}}});
  expect(movement).toHaveLength(1);
  expect(movement[0].amount.toFixed(2)).toBe("60.00");
  expect((await outstanding(owner.role)).some(r=>r.id===receipt.id)).toBe(false);
});
