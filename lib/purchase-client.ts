export type PublicPricing = { offers: { planCode: string; amountCents: number; currency: string }[]; paymentStatus: { market: "global" | "domestic"; ready: boolean; mode: "test" | "live" | "unconfigured"; providers: string[] } };

export function publicPricing(value: unknown): PublicPricing | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>, status = raw.paymentStatus as Record<string, unknown> | undefined;
  if (!status || !["global", "domestic"].includes(status.market as string) || typeof status.ready !== "boolean" || !["test", "live", "unconfigured"].includes(status.mode as string) || !Array.isArray(status.providers) || !status.providers.every(item => ["stripe", "wechat", "alipay"].includes(item)) || new Set(status.providers).size !== status.providers.length || !Array.isArray(raw.offers)) return null;
  const offers: PublicPricing["offers"] = [], seen = new Set<string>();
  for (const item of raw.offers) {
    if (!item || typeof item !== "object" || !["single_home_launch", "lifetime_founder"].includes(item.planCode) || seen.has(item.planCode) || !Number.isSafeInteger(item.amountCents) || item.amountCents <= 0 || typeof item.currency !== "string" || !/^[A-Z]{3}$/.test(item.currency)) return null;
    seen.add(item.planCode); offers.push({ planCode: item.planCode, amountCents: item.amountCents, currency: item.currency });
  }
  if (status.market === "global" && status.ready && (status.mode === "unconfigured" || !status.providers.includes("stripe") || !offers.length)) return null;
  if (status.market === "domestic" && status.ready && !status.providers.some(item => ["wechat", "alipay"].includes(item))) return null;
  return { offers, paymentStatus: { market: status.market as "global" | "domestic", ready: status.ready, mode: status.mode as PublicPricing["paymentStatus"]["mode"], providers: [...status.providers] } };
}

type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** Keep one key even when privacy settings deny browser storage. Never clear on an uncertain response. */
export function purchaseRequestKey(slot: string, memory: Map<string, string>, storage: () => SessionStore, random: () => string) {
  const remembered = memory.get(slot);
  if (remembered) return remembered;
  let saved: string | null = null;
  try { if (!memory.has(slot)) saved = storage().getItem(slot); } catch { /* memory is the fallback */ }
  const key = saved && /^[a-zA-Z0-9_-]{16,100}$/.test(saved) ? saved : random();
  memory.set(slot, key);
  try { storage().setItem(slot, key); } catch { /* server-side locks remain authoritative after reload */ }
  return key;
}
export function clearPurchaseRequestKey(slot: string, memory: Map<string, string>, storage: () => SessionStore) {
  memory.set(slot, ""); // terminal response: ignore a stale read-only storage value
  try { storage().removeItem(slot); } catch { /* no persisted storage is available */ }
}

export function safeCheckoutDestination(value: string, development: boolean) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && (url.protocol === "https:" || development && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) ? url.href : null;
  } catch { return null; }
}
