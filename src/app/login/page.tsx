import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await getCurrentUser();

  if (user) {
    redirect("/practice");
  }

  const params = await searchParams;
  const invalid = params.error === "invalid";
  const rateLimited = params.error === "rate_limited";

  return (
    <main className="login-page">
      <section className="login-card">
        <div>
          <p className="eyebrow">Pasalho Lite</p>
          <h1>Sign in</h1>
          <p className="muted">
            {process.env.PASALHO_DEMO === "sandbox-only"
              ? "Founding 1,000 creator practice. Use the demo password. Fictional data only."
              : "Use your assigned staff account. Access is controlled by role."}
          </p>
        </div>

        {invalid ? (
          <p className="error-message" role="alert">
            Email or password is incorrect.
          </p>
        ) : null}
        {rateLimited ? (
          <p className="error-message" role="alert">
            Too many failed sign-in attempts. Try again after the security window.
          </p>
        ) : null}

        {params.error === "restart" && (
          <p role="alert" className="error-message">The demo restarted or sign-in was interrupted. Please enter the demo password again.</p>
        )}
        <form action="/login/session" method="post" className="login-form">
          <label>
            Email
            <input
              autoComplete="username"
              name="email"
              defaultValue="owner@pasalho.test"
              required
              type="email"
            />
          </label>

          <label>
            Password
            <input
              autoComplete="current-password"
              name="password"
              required
              type="password"
            />
          </label>

          <button className="primary-button" type="submit">
            Sign in
          </button>
        </form>
      </section>
    </main>
  );
}
