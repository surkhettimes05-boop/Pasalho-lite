import { Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getReviewDocument } from "@/modules/fiscal/fiscal-document";

const invoiceId = process.argv[2];
if (!invoiceId) throw new Error("Review invoice ID required");
const user = await prisma.user.findFirstOrThrow({ where: { role: Role.OWNER_ADMIN } });
const result = await getReviewDocument({ id: user.id, name: user.name, email: user.email, role: user.role }, invoiceId);
if (result.document.marking !== "NOT A TAX INVOICE") throw new Error("Review document marking missing");
console.log(`Restarted process verified review document ${invoiceId} (${result.hash}).`);
await prisma.$disconnect();
