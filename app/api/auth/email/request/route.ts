import { authCookie, authDatabase, emailAuthConfigured, nonceCookieName } from "@/lib/email-auth";
import { isSameOrigin, issueLoginLink, normalizeEmail, randomToken, reserveEmailAttempt, safeReturnPath } from "@/lib/email-auth-store";
import { siteOrigin } from "@/lib/site-config";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ code: "invalid_origin" }, { status: 403 });
  if (!emailAuthConfigured()) return Response.json({ code: "email_unavailable" }, { status: 503 });
  const input = await request.json().catch(() => null) as { email?: unknown; locale?: unknown; returnPath?: unknown } | null;
  const email = normalizeEmail(input?.email);
  if (!email) return Response.json({ code: "invalid_email" }, { status: 400 });
  const locale = input?.locale === "zh" ? "zh" : "en";
  try {
    const db = await authDatabase();
    const ip = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for") || "unknown" : "local";
    if (!await reserveEmailAttempt(db, email, ip)) return Response.json({ code: "rate_limited" }, { status: 429, headers: { "retry-after": "900" } });
    const nonce = randomToken();
    const token = await issueLoginLink(db, email, nonce, safeReturnPath(input?.returnPath, locale));
    // Fragment keeps the token out of GET access logs and referrers. Confirmation
    // is an explicit POST from the same browser that requested the email.
    const url = `${siteOrigin()}/${locale}/login#token=${token}`;
    const text = locale === "en"
      ? `Sign in to Fangcun\n\nOpen this link in the browser you used to request it, then select Continue. The link expires in 15 minutes and can be used once.\n\n${url}\n\nIf you did not request this, you can ignore this email.`
      : `登录方寸\n\n请在申请登录的同一浏览器打开下方链接，然后点击继续。链接 15 分钟内有效，只能使用一次。\n\n${url}\n\n如果不是你本人申请，请忽略这封邮件。`;
    const sent = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": `login-${token.slice(0, 24)}` }, body: JSON.stringify({ from: process.env.AUTH_EMAIL_FROM, to: [email], subject: locale === "en" ? "Your Fangcun sign-in link" : "你的方寸登录链接", text }), signal: AbortSignal.timeout(10000) });
    if (!sent.ok) return Response.json({ code: "email_unavailable" }, { status: 503 });
    return Response.json({ sent: true }, { headers: { "set-cookie": authCookie(nonceCookieName(), nonce, 900), "cache-control": "no-store" } });
  } catch { return Response.json({ code: "email_unavailable" }, { status: 503 }); }
}
