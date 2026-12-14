import type { Locale } from "./i18n";

export function siteMarket(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.DEPLOYMENT_MARKET === "domestic") return "domestic";
  return environment.DEPLOYMENT_MARKET === "global" || environment.VERCEL === "1" ? "global" : "domestic";
}

export function requestLocale(pathname: string, preference: string | undefined, market: "global" | "domestic"): Locale {
  if (/^\/en(?:\/|$)/.test(pathname)) return "en";
  if (/^\/zh(?:\/|$)/.test(pathname)) return "zh";
  if (preference === "en" || preference === "zh") return preference;
  return market === "global" ? "en" : "zh";
}

export function siteOrigin(environment: NodeJS.ProcessEnv = process.env) {
  const host = environment.VERCEL_ENV === "production" ? environment.VERCEL_PROJECT_PRODUCTION_URL || environment.VERCEL_URL : environment.VERCEL_URL;
  const fallback = host ? `https://${host}` : "http://localhost:3000";
  try {
    const url = new URL(environment.NEXT_PUBLIC_SITE_URL || fallback);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return fallback;
    if (environment.VERCEL && (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return fallback;
    return url.origin;
  } catch { return fallback; }
}

export function siteIndexable(environment: NodeJS.ProcessEnv = process.env) {
  return environment.SITE_INDEXING_ENABLED === "true" && (!environment.VERCEL_ENV || environment.VERCEL_ENV === "production");
}
