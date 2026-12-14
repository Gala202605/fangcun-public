import { env } from "@/lib/runtime";
import { ensureSchema, getBindings } from "@/db";
import { pricingPlans } from "@/lib/catalog";
import { isPaymentProvider, isSafePaymentUrl, PAYMENT_PROVIDERS } from "@/lib/payment-policy";
import Stripe from "stripe";
import { stripeConfiguration, stripeOffers, StripePayments } from "@/lib/stripe-payments";
import { siteMarket } from "@/lib/site-config";
import { applyOrderPayment, type PaymentOrder } from "@/lib/payment-ledger";
import { checkoutConsentReceipt, requireCheckoutConsent, type CheckoutConsent } from "./checkout-consent";

const textEncoder = new TextEncoder();

function paymentConfig() {
  return {
    gatewayUrl: String(env.PAYMENT_GATEWAY_URL || process.env.PAYMENT_GATEWAY_URL || ""),
    merchantId: String(env.PAYMENT_MERCHANT_ID || process.env.PAYMENT_MERCHANT_ID || ""),
    secret: String(env.PAYMENT_WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET || ""),
    siteUrl: String(env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, ""),
  };
}

async function hmac(secret: string, payload: string) {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

export function getPaymentReadiness() {
  const config = paymentConfig();
  const domesticReady = Boolean(isSafePaymentUrl(config.gatewayUrl) && config.merchantId && config.secret);
  const stripe = stripeConfiguration();
  const market = siteMarket();
  return { market, ready: market === "global" ? stripe.enabled : domesticReady, domesticReady, stripeReady: stripe.enabled, mode: stripe.mode, providers: market === "global" ? ["stripe"] : [...PAYMENT_PROVIDERS] };
}

const stripeOffersCache = new Map<string, { expires: number; value: ReturnType<typeof stripeOffers> }>();
export async function getStripeOffers() {
  const config = stripeConfiguration();
  if (!config.enabled) return [];
  const key = JSON.stringify([config.key, config.mode, config.prices]);
  const cached = stripeOffersCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  stripeOffersCache.clear();
  const value = stripeOffers(new Stripe(config.key, { timeout: 15000, maxNetworkRetries: 1 }), config).catch((error) => { stripeOffersCache.delete(key); throw error; });
  stripeOffersCache.set(key, { expires: Date.now() + 60000, value });
  return value;
}
export async function stripePaymentService(options: { timeout?: number; maxNetworkRetries?: number } = {}) {
  await ensureSchema();
  const config = stripeConfiguration();
  return new StripePayments(getBindings().db, new Stripe(config.key, { timeout: 15000, maxNetworkRetries: 1, ...options }), config);
}

export async function createCheckout(input: { userId: string; projectId: string; planCode: string; provider: string; idempotencyKey: string; locale?: string; consent: CheckoutConsent }) {
  requireCheckoutConsent(input.consent);
  if (input.provider === "stripe") {
    if (!stripeConfiguration().enabled) throw new Error("Card checkout is not open yet.");
    return (await stripePaymentService()).checkout(input);
  }
  if (siteMarket() === "global") throw new Error("Please use card checkout on the international site.");
  await ensureSchema();
  const { db } = getBindings();
  const config = paymentConfig();
  if (!config.gatewayUrl || !config.merchantId || !config.secret) throw new Error("支付商户通道尚未配置，当前不会扣款。");
  if (!isSafePaymentUrl(config.gatewayUrl)) throw new Error("支付通道地址必须使用 HTTPS。");
  if (!isPaymentProvider(input.provider)) throw new Error("暂不支持这个支付方式。");
  const plan = pricingPlans.find((item) => item.code === input.planCode);
  if (!plan) throw new Error("价格方案不存在。");
  const existing = await db.prepare(
    "SELECT id, status, checkout_url FROM orders WHERE user_id = ? AND idempotency_key = ? LIMIT 1",
  ).bind(input.userId, input.idempotencyKey).first<{ id: string; status: string; checkout_url: string | null }>();
  if (existing) return { orderId: existing.id, status: existing.status, checkoutUrl: existing.checkout_url || null };
  const project = await db.prepare("SELECT id FROM projects WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL")
    .bind(input.projectId, input.userId).first();
  if (!project) throw new Error("方案不存在或不属于当前账户。");
  const orderId = crypto.randomUUID();
  const now = new Date().toISOString();
  const [inserted] = await db.batch([db.prepare(
    `INSERT INTO orders (id, project_id, user_id, plan_code, amount_cents, status, payment_provider, idempotency_key, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, 'CNY', ?, ?)
     ON CONFLICT(user_id, idempotency_key) DO NOTHING`,
  ).bind(orderId, input.projectId, input.userId, plan.code, plan.salePriceCents, input.provider, input.idempotencyKey, now, now), checkoutConsentReceipt(db, orderId, input.locale, now)]);
  if (!inserted.meta.changes) {
    const raced = await db.prepare("SELECT id, status, checkout_url FROM orders WHERE user_id = ? AND idempotency_key = ? LIMIT 1")
      .bind(input.userId, input.idempotencyKey).first<{ id: string; status: string; checkout_url: string | null }>();
    if (raced?.checkout_url) return { orderId: raced.id, status: raced.status, checkoutUrl: raced.checkout_url };
    throw new Error("支付订单正在创建，请稍后重试。");
  }
  const checkoutPayload = JSON.stringify({
    merchantId: config.merchantId,
    orderId,
    provider: input.provider,
    amountCents: plan.salePriceCents,
    currency: "CNY",
    subject: plan.title,
    notifyUrl: `${config.siteUrl}/api/payments/webhook`,
    returnUrl: `${config.siteUrl}/?payment=return&order=${encodeURIComponent(orderId)}`,
    timestamp: Date.now(),
  });
  let response: Response;
  try {
    response = await fetch(config.gatewayUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-fangcun-signature": await hmac(config.secret, checkoutPayload) },
      body: checkoutPayload,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    await db.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), orderId).run();
    throw new Error("支付通道暂时不可用。请先核对购买记录和支付账户，避免重复付款。");
  }
  const result = await response.json().catch(() => ({})) as { checkoutUrl?: string; providerOrderId?: string; message?: string };
  if (!response.ok || !result.checkoutUrl) {
    await db.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), orderId).run();
    throw new Error(result.message || "支付通道暂时不可用。");
  }
  if (!isSafePaymentUrl(result.checkoutUrl)) {
    await db.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), orderId).run();
    throw new Error("支付通道返回了不安全的收银台地址。");
  }
  const checkoutUrl = new URL(result.checkoutUrl);
  await db.prepare("UPDATE orders SET checkout_url = ?, updated_at = ? WHERE id = ?")
    .bind(result.checkoutUrl, new Date().toISOString(), orderId).run();
  return { orderId, status: "pending", checkoutUrl: checkoutUrl.toString() };
}

export async function applyPaymentWebhook(raw: string, signature: string) {
  const config = paymentConfig();
  if (!config.secret || !constantEqual(await hmac(config.secret, raw), signature.toLowerCase())) throw new Error("支付回调签名无效。");
  const payload = JSON.parse(raw) as { orderId?: string; status?: string; providerOrderId?: string; amountCents?: number };
  if (!payload.orderId || !["paid", "refunded"].includes(payload.status || "")) throw new Error("支付回调字段不完整。");
  await ensureSchema();
  const { db } = getBindings();
  const order = await db.prepare("SELECT * FROM orders WHERE id = ? AND payment_provider IN ('wechat', 'alipay')").bind(payload.orderId).first<PaymentOrder>();
  if (!order || order.currency !== "CNY" || payload.amountCents !== order.amount_cents) throw new Error("订单不存在或金额不一致。");
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(raw))), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return applyOrderPayment(db, order, `gateway:${fingerprint}`, payload.status as "paid" | "refunded");
}

export async function getUserOrderStatus(orderId: string, userId: string) {
  await ensureSchema();
  const { db } = getBindings();
  let order = await db.prepare(
    `SELECT id, project_id, plan_code, amount_cents, currency, status, payment_provider, created_at, updated_at, paid_at, refunded_at
     FROM orders WHERE id = ? AND user_id = ? LIMIT 1`,
  ).bind(orderId, userId).first<{ id: string; project_id: string; plan_code: string; amount_cents: number; currency: string; status: string; payment_provider: string | null; created_at: string; updated_at: string | null; paid_at: string | null; refunded_at: string | null }>();
  if (!order) return null;
  if (order.payment_provider === "stripe" && order.status === "pending" && stripeConfiguration().mode !== "unconfigured") {
    try {
      await (await stripePaymentService()).reconcile(order.id);
      const fresh = await db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").bind(orderId, userId).first<typeof order>();
      if (fresh) order = fresh;
    } catch { /* A browser redirect is never sufficient proof of payment. */ }
  }
  return { id: order.id, projectId: order.project_id, planCode: order.plan_code, amountCents: order.amount_cents, currency: order.currency, status: order.status, provider: order.payment_provider, createdAt: order.created_at, updatedAt: order.updated_at, paidAt: order.paid_at, refundedAt: order.refunded_at };
}
