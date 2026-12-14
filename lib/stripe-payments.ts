import Stripe from "stripe";
import type { Database } from "./runtime/storage";
import { applyOrderPayment, type PaymentOrder } from "./payment-ledger";
import { recordPaymentReview } from "./payment-reviews";
import { checkoutConsentReceipt, requireCheckoutConsent, type CheckoutConsent } from "./checkout-consent";

export type StripeConfig = { key: string; webhookSecret: string; enabled: boolean; mode: "test" | "live" | "unconfigured"; origin: string; prices: Record<string, string> };
export type StripeOffer = { planCode: string; amountCents: number; currency: string };
const currencies = new Set(["usd", "hkd", "eur", "gbp", "cad", "aud", "sgd", "cny"]);

export function stripeConfiguration(environment: NodeJS.ProcessEnv = process.env): StripeConfig {
  const key = environment.STRIPE_SECRET_KEY || "";
  const mode = key.startsWith("sk_test_") ? "test" : key.startsWith("sk_live_") ? "live" : "unconfigured";
  let origin = "";
  try {
    const url = new URL(environment.NEXT_PUBLIC_SITE_URL || "");
    const local = mode === "test" && !environment.VERCEL && environment.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol === "https:" || (url.protocol === "http:" && local)) && !url.username && !url.password) origin = url.origin;
  } catch { /* fail closed */ }
  const prices = Object.fromEntries(Object.entries({ single_home_launch: environment.STRIPE_PRICE_SINGLE_HOME, lifetime_founder: environment.STRIPE_PRICE_LIFETIME }).filter((entry): entry is [string, string] => Boolean(entry[1]?.startsWith("price_"))));
  const webhookSecret = environment.STRIPE_WEBHOOK_SECRET || "";
  const enabled = environment.STRIPE_CHECKOUT_ENABLED === "true" && mode !== "unconfigured" && webhookSecret.startsWith("whsec_") && Boolean(origin && Object.keys(prices).length) && (mode !== "live" || environment.STRIPE_LIVE_ENABLED === "true");
  return { key, mode, webhookSecret, origin, prices, enabled };
}

export function validateStripePrice(price: Stripe.Price, mode: string): StripeOffer | null {
  if (!price.active || price.type !== "one_time" || price.recurring || price.billing_scheme !== "per_unit" || price.custom_unit_amount || !price.unit_amount || price.unit_amount <= 0 || !Number.isSafeInteger(price.unit_amount) || !currencies.has(price.currency) || price.livemode !== (mode === "live")) return null;
  return { planCode: "", amountCents: price.unit_amount, currency: price.currency.toUpperCase() };
}

type Snapshot = { order_id: string; price_id: string; session_id: string | null; payment_intent_id: string | null; mode: string; locale: "en" | "zh"; site_origin: string };
export async function stripeOffers(stripe: Stripe, config: StripeConfig): Promise<StripeOffer[]> {
  if (!config.enabled) return [];
  return Promise.all(Object.entries(config.prices).map(async ([planCode, priceId]) => {
    const price = validateStripePrice(await stripe.prices.retrieve(priceId), config.mode);
    if (!price) throw new Error("Stripe price must be an active, fixed, one-time price in a supported currency.");
    return { ...price, planCode };
  }));
}
export class StripePayments {
  constructor(readonly db: Database, readonly stripe: Stripe, readonly config: StripeConfig) {}
  async offers(): Promise<StripeOffer[]> {
    return stripeOffers(this.stripe, this.config);
  }
  async checkout(input: { userId: string; projectId: string; planCode: string; idempotencyKey: string; locale?: string; consent: CheckoutConsent }) {
    requireCheckoutConsent(input.consent);
    if (!this.config.enabled) throw new Error("Card checkout is not open yet.");
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(input.idempotencyKey)) throw new Error("Invalid checkout request key.");
    if (!await this.db.prepare("SELECT id FROM projects WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL").bind(input.projectId, input.userId).first()) throw new Error("This project does not belong to your account.");
    let order = await this.db.prepare("SELECT * FROM orders WHERE user_id = ? AND idempotency_key = ?").bind(input.userId, input.idempotencyKey).first<PaymentOrder>();
    if (!order) {
      const plan = (await this.offers()).find((item) => item.planCode === input.planCode);
      if (!plan) throw new Error("This plan is not available for card checkout.");
      const alreadyOwned = input.planCode === "lifetime_founder"
        ? await this.db.prepare("SELECT user_id FROM user_entitlements WHERE user_id = ? AND lifetime = 1").bind(input.userId).first()
        : await this.db.prepare("SELECT project_id FROM project_entitlements WHERE project_id = ? AND plan_code != 'preview'").bind(input.projectId).first();
      if (alreadyOwned) throw new Error("You already have access to this plan.");
      const id = crypto.randomUUID(), now = new Date().toISOString();
      const scopes = [`project:${input.projectId}`, ...(input.planCode === "lifetime_founder" ? [`lifetime:${input.userId}`] : [])];
      await this.db.batch([
        ...scopes.map((scope) => this.db.prepare("INSERT INTO checkout_locks (scope, order_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET order_id = excluded.order_id, expires_at = excluded.expires_at WHERE checkout_locks.expires_at < ? AND NOT EXISTS (SELECT 1 FROM orders WHERE id = checkout_locks.order_id AND status = 'pending')").bind(scope, id, Date.now() + 23 * 3600000, Date.now())),
        this.db.prepare(`INSERT INTO orders (id, project_id, user_id, plan_code, amount_cents, currency, status, payment_provider, idempotency_key, created_at, updated_at)
          SELECT ?, ?, ?, ?, ?, ?, 'pending', 'stripe', ?, ?, ? WHERE (SELECT COUNT(*) FROM checkout_locks WHERE order_id = ?) = ?
          AND NOT EXISTS (SELECT 1 FROM project_entitlements WHERE project_id = ? AND plan_code != 'preview' AND ? = 'single_home_launch')
          AND NOT EXISTS (SELECT 1 FROM user_entitlements WHERE user_id = ? AND lifetime = 1 AND ? = 'lifetime_founder')
          ON CONFLICT(user_id, idempotency_key) DO NOTHING`).bind(id, input.projectId, input.userId, input.planCode, plan.amountCents, plan.currency, input.idempotencyKey, now, now, id, scopes.length, input.projectId, input.planCode, input.userId, input.planCode),
        this.db.prepare("INSERT INTO stripe_orders (order_id, price_id, mode, locale, site_origin) SELECT id, ?, ?, ?, ? FROM orders WHERE id = ?").bind(this.config.prices[input.planCode], this.config.mode, input.locale === "zh" ? "zh" : "en", this.config.origin, id),
        checkoutConsentReceipt(this.db, id, input.locale, now),
        this.db.prepare("DELETE FROM checkout_locks WHERE order_id = ? AND NOT EXISTS (SELECT 1 FROM orders WHERE id = ?)").bind(id, id),
      ]);
      order = await this.db.prepare("SELECT * FROM orders WHERE user_id = ? AND idempotency_key = ?").bind(input.userId, input.idempotencyKey).first<PaymentOrder>();
      // Another tab/device can resume this same plan, but cannot silently pay
      // for a different plan that happens to have locked the project.
      order ??= await this.db.prepare("SELECT * FROM orders WHERE user_id = ? AND project_id = ? AND plan_code = ? AND payment_provider = 'stripe' AND status = 'pending' ORDER BY created_at DESC LIMIT 1").bind(input.userId, input.projectId, input.planCode).first<PaymentOrder>();
      if (!order) throw new Error("Another checkout is already open for this project. Return to that checkout or wait for it to expire.");
    }
    if (order.project_id !== input.projectId || order.plan_code !== input.planCode || order.payment_provider !== "stripe") throw new Error("This request key belongs to a different checkout.");
    if (order.status === "paid" || order.status === "refunded") return { orderId: order.id, status: order.status, checkoutUrl: null };
    if (order.status !== "pending") return { orderId: order.id, status: order.status, checkoutUrl: null };
    const snapshot = await this.db.prepare("SELECT * FROM stripe_orders WHERE order_id = ?").bind(order.id).first<Snapshot>();
    if (!snapshot || snapshot.mode !== this.config.mode) throw new Error("Checkout environment changed. Contact support before retrying.");
    if (snapshot.session_id) {
      const session = await this.stripe.checkout.sessions.retrieve(snapshot.session_id);
      if (session.status === "expired") {
        await this.expire(order.id);
        return { orderId: order.id, status: "failed", checkoutUrl: null };
      }
      if (session.payment_status === "paid") { await this.fulfill(session, `reconcile:${session.id}`); return { orderId: order.id, status: "paid", checkoutUrl: null }; }
      return { orderId: order.id, status: "pending", checkoutUrl: session.url };
    }
    if (Date.now() - Date.parse(order.created_at) > 23 * 3600000) throw new Error("Checkout needs reconciliation before retrying. Please contact support.");
    const metadata = { orderId: order.id, userId: input.userId, projectId: input.projectId, planCode: input.planCode };
    // Immutable snapshot + stable provider idempotency key allow recovery when
    // Stripe accepted a request but the application lost its response.
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment", allowed_payment_method_types: ["card"], locale: snapshot.locale === "zh" ? "zh" : "en",
      adaptive_pricing: { enabled: false }, allow_promotion_codes: false,
      client_reference_id: order.id, metadata, payment_intent_data: { metadata },
      line_items: [{ price: snapshot.price_id, quantity: 1 }],
      success_url: `${snapshot.site_origin}/${snapshot.locale}/studio?payment=return&order=${order.id}`,
      cancel_url: `${snapshot.site_origin}/${snapshot.locale}/studio?payment=cancelled&order=${order.id}`,
      expires_at: Math.floor(Date.parse(order.created_at) / 1000) + 23 * 3600,
    }, { idempotencyKey: `fangcun-checkout:${order.id}` });
    if (!session.url || !session.url.startsWith("https://checkout.stripe.com/")) throw new Error("Could not open Stripe's hosted checkout.");
    await this.db.batch([
      this.db.prepare("UPDATE stripe_orders SET session_id = ? WHERE order_id = ? AND (session_id IS NULL OR session_id = ?)").bind(session.id, order.id, session.id),
      this.db.prepare("UPDATE orders SET checkout_url = ?, provider_order_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(session.url, session.id, new Date().toISOString(), order.id),
    ]);
    return { orderId: order.id, status: "pending", checkoutUrl: session.url };
  }
  async expire(orderId: string) {
    await this.db.batch([this.db.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(new Date().toISOString(), orderId), this.db.prepare("DELETE FROM checkout_locks WHERE order_id = ?").bind(orderId)]);
  }
  async reconcile(orderId: string) {
    const observedAt = Date.now();
    const order = await this.db.prepare("SELECT * FROM orders WHERE id = ? AND payment_provider = 'stripe'").bind(orderId).first<PaymentOrder>();
    const snapshot = await this.db.prepare("SELECT * FROM stripe_orders WHERE order_id = ?").bind(orderId).first<Snapshot>();
    if (!order || !snapshot || snapshot.mode !== this.config.mode) throw new Error("Checkout environment does not match the saved order.");
    if (!snapshot.session_id) {
      // Read-only recovery. Never create another Checkout to discover whether
      // the original request succeeded, especially after its idempotency window.
      let cursor: string | undefined, match: Stripe.Checkout.Session | undefined;
      for (let page = 0; page < 2; page++) {
        const sessions = await this.stripe.checkout.sessions.list({ limit: 100, created: { gte: Math.floor(Date.parse(order.created_at) / 1000) - 5, lte: Math.floor(Date.parse(order.created_at) / 1000) + 24 * 3600 }, ...(cursor ? { starting_after: cursor } : {}) });
        for (const session of sessions.data) if (session.client_reference_id === order.id && session.metadata?.orderId === order.id) {
          if (match && match.id !== session.id) throw new Error("Multiple checkout sessions need review.");
          match = session;
        }
        if (!sessions.has_more) break;
        if (page === 1) throw new Error("Checkout search needs manual review.");
        cursor = sessions.data.at(-1)?.id;
      }
      if (!match) {
        if (Date.now() - Date.parse(order.created_at) > 24 * 3600000) await recordPaymentReview(this.db, { orderId, kind: "missing_session", objectId: orderId, status: "not_found", amount: order.amount_cents, currency: order.currency });
        return;
      }
      await this.linkSession(orderId, match.id);
      snapshot.session_id = match.id;
    }
    const session = await this.stripe.checkout.sessions.retrieve(snapshot.session_id);
    this.validateSession(session, order, snapshot);
    if (session.payment_status === "paid") {
      if (order.user_id) await this.fulfill(session, `reconcile:${session.id}`);
      const intentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
      const intent = await this.stripe.paymentIntents.retrieve(intentId!);
      const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
      if (!chargeId) throw new Error("A paid order is missing its charge.");
      const charge = await this.stripe.charges.retrieve(chargeId);
      const validated = await this.inspectCharge(charge, `reconcile:charge:${charge.id}:${charge.amount_refunded}`, observedAt);
      if (!validated) throw new Error("Charge does not map to this store.");
      if (charge.disputed) {
        const disputes = await this.stripe.disputes.list({ charge: charge.id, limit: 10 });
        if (disputes.has_more) throw new Error("Dispute history needs review.");
        for (const dispute of disputes.data) await this.recordDispute(dispute, charge, validated.order, observedAt);
      }
      const refunds = await this.stripe.refunds.list({ charge: charge.id, limit: 10 });
      if (refunds.has_more) throw new Error("Refund history needs review.");
      for (const refund of refunds.data) await this.recordRefundStatus(refund, validated.order, observedAt);
    } else if (session.status === "expired") await this.expire(orderId);
  }
  validateSession(session: Stripe.Checkout.Session, order: PaymentOrder, snapshot: Snapshot) {
    const grantUser = order.user_id;
    if ((snapshot.session_id && snapshot.session_id !== session.id) || session.mode !== "payment" || session.livemode !== (snapshot.mode === "live") || session.client_reference_id !== order.id || session.metadata?.orderId !== order.id || (grantUser && session.metadata?.userId !== grantUser) || session.metadata?.projectId !== order.project_id || session.metadata?.planCode !== order.plan_code || session.amount_total !== order.amount_cents || session.currency?.toUpperCase() !== order.currency) throw new Error("Stripe payment does not match the order snapshot.");
  }
  async linkSession(orderId: string, sessionId: string) {
    const order = await this.db.prepare("SELECT * FROM orders WHERE id = ? AND payment_provider = 'stripe'").bind(orderId).first<PaymentOrder>();
    const snapshot = await this.db.prepare("SELECT * FROM stripe_orders WHERE order_id = ?").bind(orderId).first<Snapshot>();
    if (!order || !snapshot || snapshot.mode !== this.config.mode) throw new Error("Checkout environment mismatch.");
    const session = await this.stripe.checkout.sessions.retrieve(sessionId);
    this.validateSession(session, order, snapshot);
    await this.db.prepare("UPDATE stripe_orders SET session_id = ? WHERE order_id = ? AND (session_id IS NULL OR session_id = ?)").bind(session.id, orderId, session.id).run();
    const review = await this.db.prepare("SELECT id FROM payment_reviews WHERE id = ?").bind(`missing_session:${orderId}:${orderId}`).first();
    if (review) await recordPaymentReview(this.db, { orderId, kind: "missing_session", objectId: orderId, status: "linked", amount: order.amount_cents, currency: order.currency });
  }
  async validatedCharge(charge: Stripe.Charge) {
    const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
    if (!intentId) throw new Error("Charge has no payment intent.");
    const intent = await this.stripe.paymentIntents.retrieve(intentId);
    const order = await this.db.prepare("SELECT * FROM orders WHERE id = ? AND payment_provider = 'stripe'").bind(intent.metadata.orderId || "").first<PaymentOrder>();
    if (!order) return null;
    const snapshot = await this.db.prepare("SELECT * FROM stripe_orders WHERE order_id = ?").bind(order.id).first<Snapshot>();
    const grant = !order.user_id ? await this.db.prepare("SELECT user_id FROM payment_grants WHERE order_id = ?").bind(order.id).first<{ user_id: string }>() : null;
    if (!snapshot || snapshot.mode !== this.config.mode || charge.livemode !== (snapshot.mode === "live") || intent.livemode !== charge.livemode || intent.metadata.projectId !== order.project_id || intent.metadata.userId !== (order.user_id || grant?.user_id) || intent.metadata.planCode !== order.plan_code || intent.amount !== order.amount_cents || charge.amount !== order.amount_cents || charge.currency.toUpperCase() !== order.currency || intent.currency.toUpperCase() !== order.currency || (snapshot.payment_intent_id && snapshot.payment_intent_id !== intentId) || !Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded < 0 || charge.amount_refunded > charge.amount) throw new Error("Charge does not match the order.");
    await this.db.prepare("UPDATE stripe_orders SET payment_intent_id = ? WHERE order_id = ? AND (payment_intent_id IS NULL OR payment_intent_id = ?)").bind(intentId, order.id, intentId).run();
    return { order, intentId };
  }
  async inspectCharge(charge: Stripe.Charge, eventKey: string, observedAt = Date.now()) {
    const validated = await this.validatedCharge(charge);
    if (!validated) return null;
    const { order } = validated;
    let settled = false;
    if (charge.amount_refunded === charge.amount && charge.refunded) {
      const refunds = await this.stripe.refunds.list({ charge: charge.id, limit: 100 });
      if (refunds.has_more) throw new Error("Full refund history needs manual review.");
      let total = 0;
      for (const refund of refunds.data) {
        const linkedCharge = typeof refund.charge === "string" ? refund.charge : refund.charge?.id;
        if (linkedCharge !== charge.id || refund.currency.toUpperCase() !== order.currency || !Number.isSafeInteger(refund.amount) || refund.amount <= 0) throw new Error("Refund history does not match the charge.");
        if (refund.status === "succeeded") total += refund.amount;
        await this.recordRefundStatus(refund, order, observedAt);
      }
      settled = total === order.amount_cents;
      if (settled) await applyOrderPayment(this.db, order, eventKey, "refunded");
      const pendingReview = await this.db.prepare("SELECT id FROM payment_reviews WHERE id = ?").bind(`refund_status:${order.id}:${charge.id}`).first();
      if (!settled || pendingReview) await recordPaymentReview(this.db, { orderId: order.id, kind: "refund_status", objectId: charge.id, status: settled ? "succeeded" : "full_refund_not_settled", amount: charge.amount_refunded, currency: order.currency, observedAt });
    }
    const previousPartial = charge.refunded ? await this.db.prepare("SELECT id FROM payment_reviews WHERE id = ?").bind(`partial_refund:${order.id}:${charge.id}`).first() : null;
    if (charge.amount_refunded > 0 && (charge.amount_refunded < charge.amount || previousPartial)) await recordPaymentReview(this.db, { orderId: order.id, kind: "partial_refund", objectId: charge.id, status: charge.refunded ? (settled ? "fully_refunded" : "full_refund_not_settled") : "partially_refunded", amount: charge.amount_refunded, currency: order.currency, observedAt });
    return validated;
  }
  async recordDispute(dispute: Stripe.Dispute, charge: Stripe.Charge, order: PaymentOrder, observedAt = Date.now()) {
    const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id;
    if (chargeId !== charge.id || dispute.livemode !== charge.livemode || dispute.currency.toUpperCase() !== order.currency || !Number.isSafeInteger(dispute.amount) || dispute.amount <= 0 || dispute.amount > order.amount_cents) throw new Error("Dispute does not match the order.");
    return recordPaymentReview(this.db, { orderId: order.id, kind: "dispute", objectId: dispute.id, status: dispute.status, amount: dispute.amount, currency: order.currency, dueAt: dispute.evidence_details.due_by ? dispute.evidence_details.due_by * 1000 : null, observedAt });
  }
  async recordRefundStatus(refund: Stripe.Refund, order: PaymentOrder, observedAt = Date.now()) {
    if (refund.currency.toUpperCase() !== order.currency || !Number.isSafeInteger(refund.amount) || refund.amount <= 0 || refund.amount > order.amount_cents) throw new Error("Refund does not match the order.");
    const prior = await this.db.prepare("SELECT id FROM payment_reviews WHERE id = ?").bind(`refund_status:${order.id}:${refund.id}`).first();
    if (refund.status !== "succeeded" || prior) await recordPaymentReview(this.db, { orderId: order.id, kind: "refund_status", objectId: refund.id, status: refund.status || "unknown", amount: refund.amount, currency: order.currency, observedAt });
  }
  async fulfill(session: Stripe.Checkout.Session, eventKey: string) {
    const order = await this.db.prepare("SELECT * FROM orders WHERE id = ? AND payment_provider = 'stripe'").bind(session.metadata?.orderId || "").first<PaymentOrder>();
    if (!order) throw new Error("Stripe order not found.");
    const snapshot = await this.db.prepare("SELECT * FROM stripe_orders WHERE order_id = ?").bind(order.id).first<Snapshot>();
    if (!snapshot || (snapshot.session_id && snapshot.session_id !== session.id) || session.mode !== "payment" || session.livemode !== (snapshot.mode === "live") || session.client_reference_id !== order.id || session.metadata?.userId !== order.user_id || session.metadata?.projectId !== order.project_id || session.metadata?.planCode !== order.plan_code || session.amount_total !== order.amount_cents || session.currency?.toUpperCase() !== order.currency) throw new Error("Stripe payment does not match the order snapshot.");
    if (session.payment_status !== "paid") return { pending: true };
    const intentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
    if (!intentId || (snapshot.payment_intent_id && snapshot.payment_intent_id !== intentId)) throw new Error("Missing or mismatched payment intent.");
    await this.db.prepare("UPDATE stripe_orders SET session_id = ?, payment_intent_id = ? WHERE order_id = ?").bind(session.id, intentId, order.id).run();
    return applyOrderPayment(this.db, order, eventKey, "paid");
  }
  async webhook(event: Stripe.Event) {
    const observedAt = Date.now();
    if (event.account || event.livemode !== (this.config.mode === "live")) throw new Error("Wrong Stripe account or environment.");
    if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
      const incoming = event.data.object as Stripe.Checkout.Session;
      return this.fulfill(await this.stripe.checkout.sessions.retrieve(incoming.id), `stripe:${event.id}`);
    }
    if (event.type === "checkout.session.expired") {
      const incoming = event.data.object as Stripe.Checkout.Session;
      const snapshot = await this.db.prepare("SELECT order_id FROM stripe_orders WHERE session_id = ? OR (session_id IS NULL AND order_id = ?)").bind(incoming.id, incoming.metadata?.orderId || "").first<{ order_id: string }>();
      if (snapshot) await this.reconcile(snapshot.order_id);
      return { expired: true };
    }
    if (event.type === "charge.refunded") {
      const incoming = event.data.object as Stripe.Charge;
      await this.inspectCharge(await this.stripe.charges.retrieve(incoming.id), `stripe:${event.id}`, observedAt);
      return { recorded: true };
    }
    if (event.type.startsWith("charge.dispute.")) {
      const dispute = await this.stripe.disputes.retrieve((event.data.object as Stripe.Dispute).id);
      const charge = await this.stripe.charges.retrieve(typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id);
      const validated = await this.validatedCharge(charge);
      if (validated) await this.recordDispute(dispute, charge, validated.order, observedAt);
      return { review: true };
    }
    if (["refund.created", "refund.updated", "refund.failed"].includes(event.type)) {
      const refund = await this.stripe.refunds.retrieve((event.data.object as Stripe.Refund).id);
      const chargeId = typeof refund.charge === "string" ? refund.charge : refund.charge?.id;
      if (!chargeId) throw new Error("Refund has no charge.");
      const validated = await this.inspectCharge(await this.stripe.charges.retrieve(chargeId), `stripe:${event.id}`, observedAt);
      if (validated) await this.recordRefundStatus(refund, validated.order, observedAt);
      return { recorded: true };
    }
    return { ignored: true };
  }
}

export async function verifyStripeEvent(raw: string, signature: string, config: StripeConfig) {
  if (!config.webhookSecret || config.mode === "unconfigured") throw new Error("Stripe webhook is not configured.");
  return new Stripe(config.key).webhooks.constructEventAsync(raw, signature, config.webhookSecret, 300);
}
