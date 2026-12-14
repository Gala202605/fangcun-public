import { authCookie, revokeSession, sessionCookieName } from "@/lib/email-auth";
import { isSameOrigin } from "@/lib/email-auth-store";
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ code: "invalid_origin" }, { status: 403 });
  await revokeSession(request);
  return Response.json({ signedOut: true }, { headers: { "set-cookie": authCookie(sessionCookieName(), "", 0), "cache-control": "no-store" } });
}
