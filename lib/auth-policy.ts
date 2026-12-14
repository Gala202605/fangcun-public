export type PublicAuthMode = "sites" | "trusted_proxy" | "email";

export function normalizeAuthMode(value: unknown): PublicAuthMode {
  const mode = String(value || "sites").toLowerCase();
  return mode === "email" ? "email" : mode === "trusted_proxy" ? "trusted_proxy" : "sites";
}

export function constantTimeTextEqual(left: string, right: string) {
  if (!left || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

export function isSafeLoginUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  } catch { return false; }
}

export function isPublicAuthReady(mode: PublicAuthMode, loginUrl: string, secret: string) {
  return mode === "trusted_proxy" && Boolean(secret && isSafeLoginUrl(loginUrl));
}

export function trustedProxyIdentity(headers: Headers, secret: string) {
  if (!constantTimeTextEqual(headers.get("x-fangcun-auth-secret") || "", secret)) return null;
  const id = (headers.get("x-fangcun-user-id") || "").trim();
  if (!id) return null;
  const encodedName = (headers.get("x-fangcun-user-name") || "").trim();
  let name = encodedName;
  try { name = decodeURIComponent(encodedName); } catch { /* use the raw ASCII header */ }
  return {
    id: id.slice(0, 160),
    email: (headers.get("x-fangcun-user-email") || "").trim().slice(0, 254),
    name: name.slice(0, 80),
  };
}

export function resolveRequestIdentity(headers: Headers, mode: PublicAuthMode, secret: string, development: boolean) {
  if (mode === "email") return null;
  if (mode === "trusted_proxy") return secret ? trustedProxyIdentity(headers, secret) : null;
  const id = headers.get("oai-authenticated-user-id") || "";
  if (id) {
    let name = "";
    if (headers.get("oai-authenticated-user-full-name-encoding") === "percent-encoded-utf-8") {
      try { name = decodeURIComponent(headers.get("oai-authenticated-user-full-name") || ""); } catch { /* invalid encoded name */ }
    }
    return { id: id.slice(0, 160), email: (headers.get("oai-authenticated-user-email") || "").slice(0, 254), name: name.slice(0, 80) };
  }
  return development ? { id: "sites-local-user", email: "seedy@sites.test", name: "本地体验用户" } : null;
}
