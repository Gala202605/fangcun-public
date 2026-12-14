export const PAYMENT_PROVIDERS = ["wechat", "alipay"] as const;
export const ALL_PAYMENT_PROVIDERS = [...PAYMENT_PROVIDERS, "stripe"] as const;
export type PaymentProvider = typeof ALL_PAYMENT_PROVIDERS[number];

export function isPaymentProvider(value: unknown): value is PaymentProvider {
  return typeof value === "string" && ALL_PAYMENT_PROVIDERS.includes(value as PaymentProvider);
}

export function isSafePaymentUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  } catch {
    return false;
  }
}
