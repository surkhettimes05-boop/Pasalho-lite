import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Submit } from "@/app/practice/submit";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

async function preview(slug: string, key: string, submit: boolean) {
  if (process.env.APP_ENV !== "staging" || process.env.PASALHO_DEMO !== "sandbox-only" ||
      !process.env.LITE_CREATOR_TOKEN || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(slug)) notFound();
  const result = await fetch("http://127.0.0.1:3877/practice", {
    method: "POST", cache: "no-store", redirect: "error",
    headers: { authorization: "Bearer " + process.env.LITE_CREATOR_TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ slug, key, op: submit ? "publicJoin" : "publicView" }),
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (result?.status === 404) notFound();
  if (!result?.ok) return null;
  return await result.json() as {name: string; number?: number};
}

const cookie = "practice_founder";
async function join(slug: string, nonce: string) {
  "use server";
  const jar = await cookies();
  const key = jar.get(cookie)?.value || nonce;
  const result = await preview(slug, key, true);
  if (result?.number) jar.set(cookie, key, {
    httpOnly: true, sameSite: "lax", secure: process.env.APP_URL?.startsWith("https:"),
    path: "/r", maxAge: 3600,
  });
  redirect("/r/" + slug + "?next=/founding-1000" + (result?.number ? "" : "&retry=1"));
}

export default async function Page({params, searchParams}: {
  params: Promise<{slug:string}>; searchParams: Promise<{retry?:string}>;
}) {
  const {slug} = await params;
  const result = await preview(slug, (await cookies()).get(cookie)?.value || "", false);
  const retry = (await searchParams).retry;
  return (
    <main className="login-page"><section className="login-card">
      <p className="eyebrow">PASALHO · Birendranagar · Practice</p>
      <h1>Founding 1,000</h1>
      {!result ? <p role="alert">The practice store is starting. Please refresh in a moment.</p> :
       result.number ? <>
         <h2>Practice member #{result.number}</h2>
         <p>Referred by {result.name}. Your original referral stays linked to this practice membership.</p>
         <p>No purchase was made. Signup earns no commission.</p>
       </> : <>
         <h2>Join through {result.name}</h2>
         <p>Try joining with a fictional customer. Google sign-in and phone verification are simulated.</p>
         <p>{result.name} can earn 1% on eligible purchases for 12 months.</p>
         {retry && <p role="alert">Practice signup is temporarily unavailable. Try again later.</p>}
         <form action={join.bind(null,slug,randomUUID())} className="login-form">
           <Submit label="Try free signup" />
         </form>
       </>}
      <small>Demo only · No real membership, payment or personal details. Data resets on restart.</small>
    </section></main>
  );
}
