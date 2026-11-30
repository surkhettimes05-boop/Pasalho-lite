function safeRedirectTarget(location, origin) {
  if (!location) return null;
  try {
    const target = new URL(location, origin);
    return target.origin === origin
      ? target.pathname
      : `${target.origin}${target.pathname}`;
  } catch {
    return "an invalid redirect destination";
  }
}

export async function parseApiResponse(response, path, origin) {
  const status = response.status;
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() || "no content type";

  if (status >= 300 && status < 400) {
    const target = safeRedirectTarget(response.headers.get("location"), origin);
    const destination = target ? ` to ${target}` : "";
    throw new Error(`PASALHO Lite redirected ${path}${destination}. Sign in at the configured PASALHO Lite endpoint and retry.`);
  }

  if (status === 401) {
    throw new Error("Your PASALHO Lite sign-in is missing or expired. Open secure sign in, complete Owner/Admin sign-in, then retry.");
  }
  if (status === 403) {
    throw new Error("This account is not authorized to manage POS terminals. Sign in with an active Owner/Admin account.");
  }

  if (!contentType.includes("json")) {
    const host = new URL(origin).host;
    throw new Error(`PASALHO Lite endpoint ${host}${path} returned HTTP ${status} with ${contentType}; JSON was expected. Check the saved backend URL and sign-in endpoint.`);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`PASALHO Lite endpoint ${new URL(origin).host}${path} returned invalid JSON (HTTP ${status}).`);
  }

  if (!response.ok || !result?.ok) {
    throw new Error(result?.code || `PASALHO Lite request failed (HTTP ${status}).`);
  }
  return result;
}

export function hasPasalhoSessionCookie(cookies) {
  const acceptedNames = new Set(["pasalho_session", "__Host-pasalho_session"]);
  const nowSeconds = Date.now() / 1000;
  return cookies.some((cookie) =>
    acceptedNames.has(cookie.name) &&
    (!cookie.expirationDate || cookie.expirationDate > nowSeconds),
  );
}
