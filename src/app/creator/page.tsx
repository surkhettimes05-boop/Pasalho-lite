import qr from "qrcode-generator";
import Link from "next/link";
import Statement from "./Statement";
import { practiceRequest } from "./demo";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ slug?: string }>;
}) {
  const { slug = "hari" } = await searchParams;
  const { name, report } = await practiceRequest(slug, "view");
  const link =
    process.env.CREATOR_SITE_ORIGIN + "/r/" + slug + "?next=/founding-1000";
  const image = qr(0, "M");
  image.addData(link);
  image.make();
  return (
    <main style={{ maxWidth: 880, margin: "auto", padding: 16 }}>
      <Link href="/creators">← Creator management</Link>
      <p>Practice store · Owner preview · Fictional accounts only</p>
      <h1>Welcome, {name}</h1>
      <Link href={"/practice/referral/"+slug}>Owner test · Simulate signup and sale</Link>
      <Statement
        report={report}
        link={link}
        qr={
          <img
            alt="Practice referral QR"
            width={170}
            height={170}
            src={image.createDataURL(6)}
          />
        }
      />
    </main>
  );
}
