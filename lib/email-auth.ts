import { ensureSchema, getBindings } from "@/db";
import { digest, ensureAuthSchema, isSameOrigin, sessionUser } from "./email-auth-store";

export function sessionCookieName() { return process.env.NODE_ENV === "production" || process.env.VERCEL ? "__Host-fangcun-session" : "fangcun-session"; }
export function nonceCookieName() { return process.env.NODE_ENV === "production" || process.env.VERCEL ? "__Host-fangcun-login" : "fangcun-login"; }
export function cookieValue(request: Request, name: string) {
  return (request.headers.get("cookie") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) || "";
}
export function authCookie(name: string, token: string, seconds: number) {
  const secure = process.env.NODE_ENV === "production" || process.env.VERCEL;
  return `${name}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
}
export function emailAuthConfigured() {
  const mode = process.env.PUBLIC_AUTH_MODE || "email";
  try {
    const origin = new URL(process.env.NEXT_PUBLIC_SITE_URL || "");
    const secure = origin.protocol === "https:" && !origin.username && !origin.password;
    const local = process.env.NODE_ENV !== "production" && !process.env.VERCEL && ["localhost", "127.0.0.1"].includes(origin.hostname) && origin.protocol === "http:";
    return mode === "email" && Boolean(process.env.RESEND_API_KEY && process.env.AUTH_EMAIL_FROM && (secure || local));
  } catch { return false; }
}
export async function authDatabase() {
  await ensureSchema();
  const { db } = getBindings();
  await ensureAuthSchema(db);
  return db;
}
export async function emailSessionUser(request: Request) {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !isSameOrigin(request)) return null;
  const token = cookieValue(request, sessionCookieName());
  if (!token) return null;
  return sessionUser(await authDatabase(), token);
}
export async function revokeSession(request: Request) {
  const token = cookieValue(request, sessionCookieName());
  if (token) await (await authDatabase()).prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(await digest(token)).run();
}
