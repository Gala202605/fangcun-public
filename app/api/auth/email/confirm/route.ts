import { authCookie, authDatabase, cookieValue, nonceCookieName, sessionCookieName } from "@/lib/email-auth";
import { consumeLoginLink, isSameOrigin, SESSION_TTL } from "@/lib/email-auth-store";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ code: "invalid_origin" }, { status: 403 });
  const input = await request.json().catch(() => null) as { token?: unknown } | null;
  const nonce = cookieValue(request, nonceCookieName());
  if (typeof input?.token !== "string" || !nonce) return Response.json({ code: "link_invalid" }, { status: 400 });
  try {
    const result = await consumeLoginLink(await authDatabase(), input.token, nonce);
    if (!result) return Response.json({ code: "link_invalid" }, { status: 400 });
    const headers = new Headers({ "cache-control": "no-store" });
    headers.append("set-cookie", authCookie(sessionCookieName(), result.session, SESSION_TTL / 1000));
    headers.append("set-cookie", authCookie(nonceCookieName(), "", 0));
    return Response.json({ returnPath: result.returnPath }, { headers });
  } catch { return Response.json({ code: "sign_in_unavailable" }, { status: 503 }); }
}
