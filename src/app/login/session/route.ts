import { loginAction } from "../actions";
import { env } from "@/lib/env";

function back(location: string) {
  return new Response(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "private, no-store" },
  });
}

// A normal HTML submit survives changes to the Next build and action IDs.
// A relative 303 always leads to a new GET, including after a cold start.
export async function POST(request: Request) {
  const expected = new URL(env.APP_URL).origin;
  if (request.headers.get("origin") !== expected) {
    return new Response("Open the practice sign-in page directly.", { status: 403 });
  }
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded" ||
      Number(request.headers.get("content-length") || 0) > 8192) {
    return new Response(null, { status: 400 });
  }
  try {
    return back(await loginAction(await request.formData()));
  } catch {
    console.error("Practice sign-in interrupted");
    return back("/login?error=restart");
  }
}
