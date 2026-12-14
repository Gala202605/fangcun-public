import { stripeConfiguration } from "./stripe-payments";
import { generationUsageLimits } from "./usage-policy";

export type DeploymentProfile = "preview" | "sandbox" | "live";
type Check = { id: string; passed: boolean; message: string };

function remoteUrl(raw: string | undefined, protocols = ["https:"]) {
  try {
    const url = new URL(raw || ""), host = url.hostname.toLowerCase();
    return protocols.includes(url.protocol) && Boolean(host) && !url.username && !url.password && !url.search && !url.hash &&
      !["localhost", "[::1]", "[::]", "0.0.0.0", "example.com", "example.org", "example.net"].includes(host) && !/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[(fc|fd|fe80|::ffff))/.test(host) && !/\.(localhost|local|invalid|test|example|example\.com|example\.org|example\.net)$/.test(host) && !/^(replace-with-|your-)/.test(host);
  } catch { return false; }
}
function present(value: string | undefined) { return Boolean(value?.trim()) && !/^(?:replace[_ -]?me|your[_ -].*|changeme|<.*>)$/i.test(value!.trim()); }
function sender(value: string | undefined) {
  const raw = (value || "").trim();
  if (/[\r\n]/.test(raw)) return false;
  const address = raw.match(/^[^<>]+<([^<>]+)>$/)?.[1] || raw;
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(address);
}

/** Structural, offline inspection only. Never returns an environment value. */
export function deploymentPreflight(environment: NodeJS.ProcessEnv, profile: DeploymentProfile) {
  const checks: Check[] = [];
  const check = (id: string, passed: boolean, message: string) => checks.push({ id, passed, message });
  check("market", environment.DEPLOYMENT_MARKET === "global", "DEPLOYMENT_MARKET must be global for this overseas deployment.");
  check("identity", environment.PUBLIC_AUTH_MODE === "email", "PUBLIC_AUTH_MODE must be email; local Sites headers are not public consumer authentication.");
  const site = remoteUrl(environment.NEXT_PUBLIC_SITE_URL) && (() => { const url = new URL(environment.NEXT_PUBLIC_SITE_URL!); return url.pathname === "/"; })();
  check("site-origin", site, "NEXT_PUBLIC_SITE_URL must be the exact public HTTPS origin, without a path, query, credentials or local host.");
  check("remote-database", remoteUrl(environment.TURSO_DATABASE_URL, ["libsql:", "https:"]) && present(environment.TURSO_AUTH_TOKEN), "Set a remote TURSO_DATABASE_URL and TURSO_AUTH_TOKEN; local SQLite cannot serve a Vercel deployment.");
  check("private-files", remoteUrl(environment.R2_ENDPOINT) && ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"].every(key => present(environment[key])), "Set the HTTPS R2_ENDPOINT, bucket name and server-side access credentials.");
  check("local-storage-off", !["1", "true"].includes(environment.FANGCUN_LOCAL_STORAGE || ""), "FANGCUN_LOCAL_STORAGE must be off on hosted deployments.");
  check("email", present(environment.RESEND_API_KEY) && sender(environment.AUTH_EMAIL_FROM), "Set RESEND_API_KEY and a valid AUTH_EMAIL_FROM; domain verification and delivery must be tested separately.");
  if (environment.GENERATION_TEMP_CLEANUP_ENABLED !== undefined) check("temporary-cleanup-switch", ["true","false"].includes(environment.GENERATION_TEMP_CLEANUP_ENABLED), "GENERATION_TEMP_CLEANUP_ENABLED must be true or false; keep it off until the temporary-copy policy is accepted.");
  if (environment.GENERATION_TEMP_CLEANUP_ENABLED === "true") check("temporary-cleanup-secret", (environment.CRON_SECRET || "").trim().length >= 32, "Enabled temporary cleanup requires its authenticated cron secret.");
  for (const key of ["STRIPE_CHECKOUT_ENABLED", "STRIPE_LIVE_ENABLED", "GENERATION_WORKER_ENABLED", "STRIPE_RECONCILIATION_ENABLED", "SITE_INDEXING_ENABLED"]) {
    check(`boolean:${key}`, ["true", "false"].includes(environment[key] || ""), `${key} must be explicitly true or false.`);
  }
  if (profile === "preview") {
    check("preview-cleanup-off", environment.GENERATION_TEMP_CLEANUP_ENABLED !== "true", "Keep temporary-copy deletion off in the non-selling preview profile.");
    for (const key of ["STRIPE_CHECKOUT_ENABLED", "STRIPE_LIVE_ENABLED", "GENERATION_WORKER_ENABLED", "STRIPE_RECONCILIATION_ENABLED", "SITE_INDEXING_ENABLED"]) check(`preview-off:${key}`, environment[key] === "false", `Keep ${key}=false in the non-selling preview profile.`);
    check("preview-no-model-key", !environment.OPENAI_API_KEY, "Leave OPENAI_API_KEY unset in preview: recognition can call a paid model independently of the generation worker.");
    check("preview-no-stripe-key", !environment.STRIPE_SECRET_KEY && !environment.STRIPE_WEBHOOK_SECRET, "Leave Stripe secret and webhook keys unset in the non-payment preview profile.");
  } else {
    const stripe = stripeConfiguration(environment);
    check("checkout", stripe.enabled && stripe.mode === (profile === "sandbox" ? "test" : "live"), `Configure enabled ${profile === "sandbox" ? "test-mode" : "live-mode"} Stripe Checkout, webhook secret and at least one fixed Price ID.`);
    check("stripe-live-gate", environment.STRIPE_LIVE_ENABLED === (profile === "live" ? "true" : "false"), profile === "live" ? "Live payments require an explicit STRIPE_LIVE_ENABLED=true." : "Sandbox must keep STRIPE_LIVE_ENABLED=false.");
    check("worker", profile === "live" ? environment.GENERATION_WORKER_ENABLED === "true" && present(environment.OPENAI_API_KEY) : environment.GENERATION_WORKER_ENABLED !== "true" || present(environment.OPENAI_API_KEY), profile === "live" ? "Live delivery requires GENERATION_WORKER_ENABLED=true and a server-side model key after acceptance." : "The sandbox worker may stay off for payment-only testing; if enabled, it needs a model key and can incur provider costs.");
    if (environment.GENERATION_WORKER_ENABLED === "true") check("delivery-capacity", generationUsageLimits(environment)!==null, "Use positive integer generation limits up to 100000, or leave empty for defaults. Explicit zero/invalid values block submissions and pause native worker steps, without changing saved jobs. Use GENERATION_WORKER_ENABLED=false for an intentional worker pause. Cost units are not a currency spending cap.");
    check("cron", (environment.CRON_SECRET || "").trim().length >= 32, "CRON_SECRET must contain at least 32 characters for authenticated background tasks.");
    check("reconciliation", environment.STRIPE_RECONCILIATION_ENABLED === "true", "Enable STRIPE_RECONCILIATION_ENABLED for missing-webhook recovery acceptance.");
    const operators = (environment.ADMIN_EMAILS || "").split(",").map(value => value.trim()).filter(Boolean);
    check("operators", operators.length > 0 && operators.every(value => /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value)), "Configure plain ADMIN_EMAILS addresses for uncertain generation/payment reviews.");
    if (profile === "sandbox") check("sandbox-no-indexing", environment.SITE_INDEXING_ENABLED === "false", "Keep sandbox deployments out of indexing.");
  }
  return {
    profile, configurationPassed: checks.every(item => item.passed), checks,
    requiresExternalAcceptance: [
      "This is not a deployment, connection test, merchant approval or permission to charge customers.",
      "Verify isolated Preview/Production databases, private buckets, R2 CORS/lifecycle, backups and access permissions.",
      "Verify actual HTTPS origin, email domain/delivery, login, hosted cron cadence, provider costs and task recovery.",
      "Before selling, verify merchant eligibility, operator identity/contact, prices, tax/refund policies and end-to-end sandbox outcomes.",
    ],
  };
}
