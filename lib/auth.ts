import { env, runtimePlatform } from "@/lib/runtime";
import { isPublicAuthReady, normalizeAuthMode, resolveRequestIdentity } from "@/lib/auth-policy";
import { emailAuthConfigured, emailSessionUser } from "./email-auth";

export type AuthenticatedUser = {
  id: string;
  email: string;
  name: string;
};

export async function getRequestUser(request: Request): Promise<AuthenticatedUser | null> {
  const mode = normalizeAuthMode(env.PUBLIC_AUTH_MODE || process.env.PUBLIC_AUTH_MODE || (runtimePlatform === "vercel" ? "email" : "sites"));
  if (mode === "email") return emailSessionUser(request);
  const proxySecret = String(env.AUTH_PROXY_SECRET || process.env.AUTH_PROXY_SECRET || "");
  // Sites headers are meaningful only behind the Sites identity boundary.
  if (runtimePlatform === "vercel" && mode === "sites" && (process.env.NODE_ENV === "production" || process.env.VERCEL)) return null;
  return resolveRequestIdentity(request.headers, mode, proxySecret, process.env.NODE_ENV !== "production");
}

export function getAuthReadiness() {
  const mode = normalizeAuthMode(env.PUBLIC_AUTH_MODE || process.env.PUBLIC_AUTH_MODE || (runtimePlatform === "vercel" ? "email" : "sites"));
  if (mode === "email") return { mode, configured: emailAuthConfigured(), publicReady: emailAuthConfigured(), loginUrl: null, note: emailAuthConfigured() ? "邮箱登录已连接。" : "邮箱登录暂未开放。" };
  const loginUrl = String(env.PUBLIC_LOGIN_URL || process.env.PUBLIC_LOGIN_URL || "");
  const proxySecret = String(env.AUTH_PROXY_SECRET || process.env.AUTH_PROXY_SECRET || "");
  const publicReady = isPublicAuthReady(mode, loginUrl, proxySecret);
  const configured = (mode === "sites" && runtimePlatform === "cloudflare") || publicReady;
  return {
    mode,
    configured,
    publicReady,
    loginUrl: configured && loginUrl ? loginUrl : null,
    note: mode === "trusted_proxy"
      ? configured ? "消费者登录网关已连接。" : "请配置 HTTPS 登录地址和身份网关共享密钥。"
      : "当前使用 Sites 私有测试身份。公开上线前请切换消费者登录网关。",
  };
}

export function isAdminUser(user: AuthenticatedUser) {
  const configured = String(env.ADMIN_EMAILS || process.env.ADMIN_EMAILS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  return configured.includes(user.email.toLowerCase()) || (process.env.NODE_ENV !== "production" && user.email === "seedy@sites.test");
}
