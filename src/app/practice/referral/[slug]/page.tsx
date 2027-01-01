import { randomInt } from "node:crypto";
import { redirect } from "next/navigation";
import Link from "next/link";
import { owner, practiceRequest } from "@/app/creator/demo";
import { prisma } from "@/lib/db";
import { createCustomer } from "@/modules/customers/customer.service";
import { enrollLiteMember } from "@/modules/membership/membership.service";
import { finalizeSale } from "@/modules/pos/pos.service";
import { Submit } from "@/app/practice/submit";
async function simulate(slug: string, key: string) {
  "use server";
  const actor = await owner();
  const { phone, pass } = await practiceRequest(slug, "join", key);
  const customer =
    (await prisma.customer.findUnique({
      where: { phoneNormalized: "+977" + phone },
    })) ??
    (await createCustomer(actor, {
      name: "Demo " + key.slice(-4),
      phone,
      notes: "Simulated founder",
    }));
  if (!customer.membershipNumber)
    await enrollLiteMember(actor, {
      customerId: customer.id,
      tier: "FOUNDING_1000",
      creatorCode: null,
      founderPass: pass,
      phoneVerified: true,
      verificationMethod: "IN_PERSON",
      verificationNote: "Synthetic demo only",
    });
  const product = await prisma.product.findUniqueOrThrow({
    where: { sku: "D0001" },
  });
  await finalizeSale(actor, {
    customerId: customer.id,
    idempotencyKey: "practice-referral-" + key,
    paymentMethod: "CASH",
    items: [{ productId: product.id, quantity: "1" }],
  });
  redirect("/creator?slug=" + slug);
}
export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { name } = await practiceRequest(slug, "view");
  const key = String(randomInt(10000000, 100000000));
  return (
    <main
      className="panel"
      style={{ maxWidth: 480, margin: "10vh auto", padding: 24 }}
    >
      <small>PRIVATE PRACTICE STORE</small>
      <h1>Join through {name}</h1>
      <p>
        Simulate a new founding member and a Rs 150 rice purchase. This adds one
        visit, one signup and Rs 1.50 commission to the practice account.
      </p>
      <p>No real signup, payment or permanent membership is created.</p>
      <form action={simulate.bind(null, slug, key)}>
        <Submit label="Try signup and sale" />
      </form>
      <p>
        <Link href={"/creator?slug=" + slug}>View creator dashboard</Link>
      </p>
    </main>
  );
}
