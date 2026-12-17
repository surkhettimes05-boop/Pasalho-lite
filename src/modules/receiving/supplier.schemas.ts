import { z } from "zod";

export const supplierInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().max(40).transform((value) => value.length === 0 ? null : value),
  notes: z.string().trim().max(500).transform((value) => value.length === 0 ? null : value),
  taxRegistrationNumber: z.string().trim().max(80).optional()
    .transform((value) => value ? value : null),
});

export type SupplierInput = z.input<typeof supplierInputSchema>;
