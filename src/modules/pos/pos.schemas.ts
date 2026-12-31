import { z } from "zod";
import { PaymentMethod } from "@/generated/prisma/client";

const quantityString = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,3})?$/, "Enter a valid quantity with up to 3 decimals.")
  .refine((value) => Number(value) > 0, "Quantity must be greater than zero.");

const saleItemSchema = z.object({
  productId: z.string().uuid(),
  quantity: quantityString,
}).strict();

export const finalizeSaleInputSchema = z
  .object({
    idempotencyKey: z.string().trim().min(8).max(200),
    paymentMethod: z.enum([
      PaymentMethod.SPLIT,
      PaymentMethod.CARD,
      PaymentMethod.CASH,
      PaymentMethod.QR_NON_CASH,
    ]),
    cardPortion:z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/).optional(),
    tendered:z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/).optional(),
    qrRef:z.string().trim().toUpperCase().regex(/^[A-Z0-9._-]{3,80}$/).optional(),
    cardRef:z.string().trim().toUpperCase().regex(/^[A-Z0-9._-]{3,80}$/).optional(),
    cashPortion: z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/).optional(),
    customerId: z.string().uuid().nullable().optional(),
    signedQuoteToken: z.string().min(20).max(32_768).optional(),
    items: z.array(saleItemSchema).min(1).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.paymentMethod === "SPLIT") !== (value.cashPortion !== undefined)) {
      context.addIssue({code:"custom",path:["cashPortion"],message:"Enter the cash part of split payments only."});
    }
    if((value.cardPortion!==undefined && value.paymentMethod!=="SPLIT") ||
       (value.tendered!==undefined && !["CASH","SPLIT"].includes(value.paymentMethod)))
      context.addIssue({code:"custom",message:"Unexpected tender fields."});
    const productIds = value.items.map((item) => item.productId);

    if (new Set(productIds).size !== productIds.length) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "Each product may appear only once in the POS cart.",
      });
    }
  });

export type FinalizeSaleInput = z.infer<typeof finalizeSaleInputSchema>;
