import "server-only";
import { Role,Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { assertRole } from "@/lib/auth/authorization";
import { getNepalOperatingDateKey } from "@/lib/time";

export async function reorder(role:Role, sku=""){
  assertRole(role,[Role.OWNER_ADMIN]);
  const since=new Date(Date.now()-30*86400000);
  const today=getNepalOperatingDateKey();
  return prisma.$queryRaw<{sku:string;sold:Prisma.Decimal;available:Prisma.Decimal;pending:Prisma.Decimal;buy:Prisma.Decimal}[]>`
    WITH demand AS (
      SELECT i."productId",i.quantity FROM "SaleItem" i JOIN "Sale" s ON s.id=i."saleId" WHERE s."finalizedAt">=${since}
      UNION ALL SELECT i."productId",i.quantity FROM "CustomerOrderItem" i JOIN "CustomerOrder" o ON o.id=i."customerOrderId"
        WHERE o."deliveredAt">=${since} AND o.status='DELIVERED'
      UNION ALL SELECT i."productId",-i.quantity FROM "ReturnItem" i JOIN "Return" r ON r.id=i."returnId"
        WHERE r."completedAt">=${since} AND r.kind='REFUND'
    ), stats AS (
      SELECT p.sku,p."leadDays",p."storeMinStock",p."reorderQty",
        greatest(0,coalesce(d.qty,0)) AS sold, coalesce(o.qty,0) AS pending,
        greatest(0,CASE WHEN p."trackLots" THEN least(coalesce(l.qty,0),coalesce(b."onHand",0))
          ELSE coalesce(b."onHand",0) END-coalesce(b.reserved,0)) AS available
      FROM "Product" p JOIN "Location" st ON st.code='STORE_MAIN'
      LEFT JOIN "StockBalance" b ON b."productId"=p.id AND b."locationId"=st.id
      LEFT JOIN (SELECT "productId",sum(quantity) qty FROM demand GROUP BY 1) d ON d."productId"=p.id
      LEFT JOIN (SELECT "productId",sum(quantity-received) qty FROM "PurchaseOrder" WHERE NOT closed GROUP BY 1) o ON o."productId"=p.id
      LEFT JOIN (SELECT "productId","locationId",sum(remaining) qty FROM "StockLot"
        WHERE NOT quarantined AND "expiresOn">${today}::date GROUP BY 1,2) l ON l."productId"=p.id AND l."locationId"=st.id
      WHERE p.active AND (${sku}='' OR p.sku=${sku})
    ), needs AS (SELECT *,ceil(sold*"leadDays"/30+"storeMinStock"-available-pending) AS shortage FROM stats)
    SELECT sku,sold,available,pending,greatest("reorderQty",shortage) AS buy FROM needs
    WHERE shortage>0 ORDER BY buy DESC,sku LIMIT 100`;
}

export async function statement(role:Role,supplierId:string){
  assertRole(role,[Role.OWNER_ADMIN]);
  return prisma.$queryRaw<{id:string;ref:string;due:string|null;gross:Prisma.Decimal;paid:Prisma.Decimal;credit:Prisma.Decimal;balance:Prisma.Decimal;late:number|null}[]>`
    WITH bills AS (
      SELECT r.id,coalesce(r."supplierReference",r."receiptNumber") ref,r."dueOn" due,
        (SELECT sum("lineTotal") FROM "PurchaseReceiptItem" WHERE "purchaseReceiptId"=r.id) gross,
        coalesce((SELECT sum(amount) FROM "SupplierSettlement" WHERE "receiptId"=r.id),0) paid,
        coalesce((SELECT sum(amount) FROM "SupplierCredit" WHERE "receiptId"=r.id),0) credit
      FROM "PurchaseReceipt" r WHERE r."supplierId"=${supplierId} AND r.status='POSTED'
    ) SELECT id,ref,due::text,gross,paid,credit,
      CASE WHEN due IS NULL THEN -credit ELSE gross-paid-credit END balance,
      ${getNepalOperatingDateKey()}::date-due late FROM bills ORDER BY due,id`;
}

export async function traceLots(role:Role,productId:string){
  assertRole(role,[Role.OWNER_ADMIN]);
  return prisma.$queryRaw<{id:string;code:string;expires:string|null;supplier:string|null;receipt:string|null;
    remaining:Prisma.Decimal;original:Prisma.Decimal|null;reference:string|null;kind:string|null;units:Prisma.Decimal|null}[]>`
    SELECT l.id,l.code,l."expiresOn"::text expires,s.name supplier,r.id receipt,l.remaining,
      coalesce((SELECT (x->>'quantity')::numeric FROM jsonb_array_elements(i.lots) x WHERE x->>'code'=l.code),m."quantityDelta") original,
      u."referenceId" AS reference,u."referenceType" AS kind,a.quantity AS units
    FROM "StockLot" l JOIN "InventoryMovement" m ON m.id=l."movementId"
    LEFT JOIN "PurchaseReceipt" r ON r.id=m."referenceId" AND m.type='PURCHASE_RECEIPT'
    LEFT JOIN "Supplier" s ON s.id=r."supplierId"
    LEFT JOIN "PurchaseReceiptItem" i ON i."purchaseReceiptId"=r.id AND i."productId"=l."productId"
    LEFT JOIN "LotUse" a ON a."lotId"=l.id
    LEFT JOIN "InventoryMovement" u ON u.id=a."movementId"
    WHERE l."productId"=${productId} ORDER BY l."expiresOn",l.id,u."createdAt"`;
}
