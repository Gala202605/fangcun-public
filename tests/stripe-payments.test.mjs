import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import Stripe from 'stripe';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { applyOrderPayment, paymentSchema } from '../lib/payment-ledger.ts';
import { StripePayments, stripeConfiguration, validateStripePrice, verifyStripeEvent } from '../lib/stripe-payments.ts';
import { recordPaymentReview, resolvePaymentReview } from '../lib/payment-reviews.ts';
import { PaymentReconciliation, paymentReconciliationReady } from '../lib/payment-reconciliation.ts';
import { CHECKOUT_POLICY_VERSION, validCheckoutConsent } from '../lib/checkout-consent.ts';

const config = { key: 'sk_test_local_fixture_only', webhookSecret: 'whsec_fixture_only', enabled: true, mode: 'test', origin: 'https://fangcun.example.test', prices: { single_home_launch: 'price_home', lifetime_founder: 'price_life' } };
const price = { id: 'price_home', active: true, type: 'one_time', recurring: null, billing_scheme: 'per_unit', custom_unit_amount: null, currency: 'usd', unit_amount: 1500, livemode: false };

async function fixture() {
  const client = createClient({ url: ':memory:' }), db = adaptDatabase(client);
  for (const sql of [
    'CREATE TABLE projects(id TEXT PRIMARY KEY, owner_user_id TEXT, deleted_at TEXT)',
    'CREATE TABLE user_entitlements(user_id TEXT PRIMARY KEY, lifetime INTEGER DEFAULT 0, project_credits_total INTEGER DEFAULT 0, project_credits_used INTEGER DEFAULT 0, updated_at TEXT)',
    "CREATE TABLE project_entitlements(project_id TEXT PRIMARY KEY, plan_code TEXT DEFAULT 'preview', render_credits_total INTEGER DEFAULT 1, render_credits_used INTEGER DEFAULT 0, generation_budget_total INTEGER DEFAULT 1, generation_budget_used INTEGER DEFAULT 0, lifetime INTEGER DEFAULT 0, updated_at TEXT)",
    "CREATE TABLE orders(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT, plan_code TEXT, amount_cents INTEGER, currency TEXT, status TEXT, payment_provider TEXT, idempotency_key TEXT, provider_order_id TEXT, checkout_url TEXT, created_at TEXT, updated_at TEXT, paid_at TEXT, refunded_at TEXT, UNIQUE(user_id,idempotency_key))",
    ...paymentSchema,
  ]) await db.prepare(sql).run();
  for (const id of ['project', 'second']) {
    await db.prepare('INSERT INTO projects VALUES(?, ?, NULL)').bind(id, 'owner').run();
    await db.prepare('INSERT INTO project_entitlements(project_id) VALUES(?)').bind(id).run();
  }
  await db.prepare('INSERT INTO user_entitlements(user_id) VALUES(?)').bind('owner').run();
  const sessions = new Map(), providerRequests = new Map(), charges = new Map(), disputes = new Map(), refunds = new Map();
  let loseNextResponse = false, created = 0;
  const stripe = {
    prices: { retrieve: async (id) => ({ ...price, id, unit_amount: id === 'price_life' ? 9900 : 1500 }) },
    checkout: { sessions: {
      create: async (params, options) => {
        const prior = providerRequests.get(options.idempotencyKey);
        if (prior) { assert.deepEqual(params, prior.params, 'retries must keep the exact provider payload'); return prior.session; }
        created++;
        const session = { id: `cs_test_${created}`, mode: params.mode, metadata: params.metadata, client_reference_id: params.client_reference_id, amount_total: params.line_items[0].price === 'price_life' ? 9900 : 1500, currency: 'usd', payment_status: 'unpaid', livemode: false, status: 'open', url: `https://checkout.stripe.com/c/pay/cs_test_${created}` };
        sessions.set(session.id, session); providerRequests.set(options.idempotencyKey, { params: structuredClone(params), session });
        if (loseNextResponse) { loseNextResponse = false; throw new Error('Simulated response loss after provider acceptance'); }
        return session;
      },
      retrieve: async (id) => { assert.ok(sessions.has(id)); return sessions.get(id); },
      list: async () => ({ data: [...sessions.values()], has_more: false }),
    } },
    paymentIntents: { retrieve: async (id) => {
      const session = [...sessions.values()].find((item) => item.payment_intent === id);
      assert.ok(session);
      return { id, metadata: session.metadata, amount: session.amount_total, currency: session.currency, livemode: false, latest_charge: `ch_${session.id}` };
    } },
    charges: { retrieve: async (id) => { assert.ok(charges.has(id)); return charges.get(id); } },
    disputes: { retrieve: async (id) => { assert.ok(disputes.has(id)); return disputes.get(id); }, list: async ({ charge }) => ({ data: [...disputes.values()].filter((item) => item.charge === charge), has_more: false }) },
    refunds: { retrieve: async (id) => { assert.ok(refunds.has(id)); return refunds.get(id); }, list: async ({ charge }) => {
      const explicit = [...refunds.values()].filter((item) => item.charge === charge), original = charges.get(charge);
      // Existing full-refund fixtures model settled refunds. Pending/failure
      // cases provide explicit Refund objects to override this settled default.
      const data = explicit.length ? explicit : original?.amount_refunded > 0 ? [{ id: `re_${charge}`, charge, amount: original.amount_refunded, currency: original.currency, status: 'succeeded' }] : [];
      return { data, has_more: false };
    } },
  };
  const service = new StripePayments(db, stripe, config);
  function input(planCode = 'single_home_launch', projectId = 'project') { return { userId: 'owner', projectId, planCode, idempotencyKey: crypto.randomUUID(), locale: 'en', consent: { accepted: true, version: CHECKOUT_POLICY_VERSION } }; }
  async function paid(result) {
    const snapshot = await db.prepare('SELECT * FROM stripe_orders WHERE order_id = ?').bind(result.orderId).first();
    const session = sessions.get(snapshot.session_id) || [...sessions.values()].find((item) => item.metadata.orderId === result.orderId);
    Object.assign(session, { payment_status: 'paid', status: 'complete', payment_intent: `pi_${session.id}`, url: null });
    charges.set(`ch_${session.id}`, { id: `ch_${session.id}`, livemode: false, paid: true, amount: session.amount_total, currency: session.currency, payment_intent: session.payment_intent, refunded: false, amount_refunded: 0, disputed: false });
    return session;
  }
  return { db, stripe, service, input, paid, sessions, charges, disputes, refunds, get created() { return created; }, loseResponse() { loseNextResponse = true; }, close: () => client.close() };
}

test('purchase confirmation is explicit, current and persisted before a provider call', async () => {
  const f = await fixture();
  try {
    for (const consent of [undefined,null,true,{}, {accepted:'true',version:CHECKOUT_POLICY_VERSION},{accepted:false,version:CHECKOUT_POLICY_VERSION},{accepted:true,version:'old-policy'}]) {
      assert.equal(validCheckoutConsent(consent),false);
      await assert.rejects(f.service.checkout({...f.input(),consent}),/purchase policies/);
    }
    assert.equal(f.created,0);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM orders').first()).n,0);
    const input=f.input();f.loseResponse();
    await assert.rejects(f.service.checkout(input),/response loss/);
    const receipt=await f.db.prepare('SELECT * FROM checkout_consents').first();
    assert.equal(receipt.policy_version,CHECKOUT_POLICY_VERSION);assert.equal(receipt.locale,'en');
    assert.ok(Number.isFinite(Date.parse(receipt.accepted_at)));
    await f.service.checkout({...input,locale:'zh'});
    await f.service.checkout({...f.input(),locale:'zh'});
    assert.deepEqual(await f.db.prepare('SELECT * FROM checkout_consents').first(),receipt);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM checkout_consents').first()).n,1);
    assert.equal(f.created,1);
  } finally { f.close(); }
});

test('a consent receipt failure rolls back the new order and never opens provider checkout', async () => {
  const f=await fixture();try {
    await f.db.prepare("CREATE TRIGGER reject_receipt BEFORE INSERT ON checkout_consents BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END").run();
    await assert.rejects(f.service.checkout(f.input()),/receipt unavailable/);
    for(const table of ['orders','stripe_orders','checkout_locks','checkout_consents']) assert.equal((await f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n,0);
    assert.equal(f.created,0);
  }finally{f.close();}
});

test('live card checkout requires separate explicit enabling and verified fixed one-time prices', () => {
  assert.equal(stripeConfiguration({}).enabled, false);
  const env = { STRIPE_SECRET_KEY: 'sk_live_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_CHECKOUT_ENABLED: 'true', STRIPE_PRICE_SINGLE_HOME: 'price_one', NEXT_PUBLIC_SITE_URL: 'https://fangcun.example.test' };
  assert.equal(stripeConfiguration(env).enabled, false);
  assert.equal(stripeConfiguration({ ...env, STRIPE_LIVE_ENABLED: 'true' }).enabled, true);
  assert.equal(stripeConfiguration({ ...env, STRIPE_LIVE_ENABLED: 'true', NEXT_PUBLIC_SITE_URL: 'http://localhost:3001' }).enabled, false);
  for (const change of [{ active: false }, { type: 'recurring' }, { unit_amount: 0 }, { unit_amount: -1 }, { unit_amount: 1.5 }, { currency: 'jpy' }, { livemode: true }]) assert.equal(validateStripePrice({ ...price, ...change }, 'test'), null);
  assert.equal(validateStripePrice(price, 'test').currency, 'USD');
});

test('ambiguous checkout timeout retries the same immutable snapshot, not another charge', async () => {
  const f = await fixture();
  try {
    const input = f.input(); f.loseResponse();
    await assert.rejects(f.service.checkout(input), /response loss/);
    const recovered = await f.service.checkout({ ...input, locale: 'zh' });
    assert.equal(f.created, 1);
    assert.match(recovered.checkoutUrl, /^https:\/\/checkout.stripe.com/);
    await assert.rejects(f.service.checkout({ ...input, planCode: 'lifetime_founder' }), /different checkout/);
    const anotherTab = await f.service.checkout(f.input());
    assert.equal(anotherTab.orderId, recovered.orderId);
    assert.equal(f.created, 1);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM orders').first()).count, 1);
  } finally { f.close(); }
});

test('one-time lifetime payment delivered concurrently only issues 100 credits once', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input('lifetime_founder'));
    const session = await f.paid(result);
    await Promise.all([f.service.fulfill(session, 'stripe:evt_a'), f.service.fulfill(session, 'stripe:evt_a'), f.service.fulfill(session, 'stripe:evt_b')]);
    const ent = await f.db.prepare('SELECT * FROM user_entitlements').first();
    assert.equal(ent.project_credits_total, 100); assert.equal(ent.project_credits_used, 1); assert.equal(ent.lifetime, 1);
    assert.equal((await f.db.prepare('SELECT generation_budget_total FROM project_entitlements WHERE project_id = ?').bind('project').first()).generation_budget_total, 8);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_grants').first()).count, 1);
  } finally { f.close(); }
});

test('full refund is exactly once, preserves a separately paid project, and cannot be undone by late success', async () => {
  const f = await fixture();
  try {
    const single = await f.service.checkout(f.input('single_home_launch', 'second')); await f.service.fulfill(await f.paid(single), 'stripe:paid_single');
    const life = await f.service.checkout(f.input('lifetime_founder')); const session = await f.paid(life); await f.service.fulfill(session, 'stripe:paid_life');
    const charge = f.charges.get(`ch_${session.id}`); Object.assign(charge, { refunded: true, amount_refunded: 9900 });
    const event = { id: 'evt_refund', type: 'charge.refunded', livemode: false, data: { object: { id: charge.id } } };
    await Promise.all([f.service.webhook(event), f.service.webhook(event)]);
    await f.service.fulfill(session, 'stripe:late_success');
    const user = await f.db.prepare('SELECT * FROM user_entitlements').first();
    assert.equal(user.project_credits_total, 0); assert.equal(user.project_credits_used, 1); assert.equal(user.lifetime, 0);
    assert.equal((await f.db.prepare('SELECT status FROM orders WHERE id = ?').bind(life.orderId).first()).status, 'refunded');
    assert.equal((await f.db.prepare('SELECT generation_budget_total FROM project_entitlements WHERE project_id = ?').bind('second').first()).generation_budget_total, 8);
    assert.equal((await f.db.prepare('SELECT generation_budget_total FROM project_entitlements WHERE project_id = ?').bind('project').first()).generation_budget_total, 1);
  } finally { f.close(); }
});

test('refund-before-success remains a tombstone and never adds or subtracts unissued credits', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input('lifetime_founder')), session = await f.paid(result);
    const order = await f.db.prepare('SELECT * FROM orders WHERE id = ?').bind(result.orderId).first();
    await applyOrderPayment(f.db, order, 'stripe:early_refund', 'refunded');
    await f.service.fulfill(session, 'stripe:late_payment');
    assert.equal((await f.db.prepare('SELECT project_credits_total FROM user_entitlements').first()).project_credits_total, 0);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
  } finally { f.close(); }
});

test('invalid amount, currency, owner, project and environment never grant rights; unpaid completion stays pending', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result);
    for (const change of [{ amount_total: 1 }, { currency: 'hkd' }, { livemode: true }, { metadata: { ...session.metadata, userId: 'other' } }, { metadata: { ...session.metadata, projectId: 'other' } }, { id: 'cs_other' }]) await assert.rejects(f.service.fulfill({ ...session, ...change }, 'stripe:bad'));
    assert.deepEqual(await f.service.fulfill({ ...session, payment_status: 'unpaid' }, 'stripe:pending'), { pending: true });
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_grants').first()).count, 0);
    await assert.rejects(f.service.checkout({ ...f.input(), userId: 'other' }), /belong/);
  } finally { f.close(); }
});

test('a storage error rolls back the event, grant and order; retry can fulfill safely', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result);
    const failing = { ...f.db, batch: (statements) => f.db.batch([...statements, f.db.prepare('INSERT INTO missing_table VALUES(1)')]) };
    const order = await f.db.prepare('SELECT * FROM orders').first();
    await assert.rejects(applyOrderPayment(failing, order, 'stripe:rollback', 'paid'));
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'pending');
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_grants').first()).count, 0);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_events').first()).count, 0);
    await f.service.fulfill(session, 'stripe:retry');
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
  } finally { f.close(); }
});

test('SDK webhook verification rejects altered bodies, wrong signatures and stale timestamps', async () => {
  const stripe = new Stripe(config.key);
  const raw = JSON.stringify({ id: 'evt_unit', type: 'checkout.session.completed', livemode: false, data: { object: {} } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload: raw, secret: config.webhookSecret });
  assert.equal((await verifyStripeEvent(raw, signature, config)).id, 'evt_unit');
  await assert.rejects(verifyStripeEvent(raw + ' ', signature, config));
  await assert.rejects(verifyStripeEvent(raw, 't=1,v1=invalid', config));
  const old = stripe.webhooks.generateTestHeaderString({ payload: raw, secret: config.webhookSecret, timestamp: Math.floor(Date.now() / 1000) - 600 });
  await assert.rejects(verifyStripeEvent(raw, old, config));
});

test('refund after account deletion updates financial records without recreating account rights', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result);
    await f.service.fulfill(session, 'stripe:paid_before_deletion');
    await f.db.prepare('UPDATE orders SET user_id = NULL WHERE id = ?').bind(result.orderId).run();
    await f.db.prepare('DELETE FROM user_entitlements').run();
    const charge = f.charges.get(`ch_${session.id}`); Object.assign(charge, { refunded: true, amount_refunded: 1500 });
    await f.service.webhook({ id: 'evt_deleted_refund', type: 'charge.refunded', livemode: false, data: { object: { id: charge.id } } });
    await f.service.reconcile(result.orderId);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM user_entitlements').first()).count, 0);
  } finally { f.close(); }
});

test('partial refunds create a durable, deduplicated review without guessing an entitlement policy', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input('lifetime_founder')), session = await f.paid(result);
    await f.service.fulfill(session, 'paid');
    const charge = f.charges.get(`ch_${session.id}`); charge.amount_refunded = 3000;
    const event = { id: 'partial', type: 'charge.refunded', livemode: false, data: { object: { id: charge.id } } };
    await Promise.all([f.service.webhook(event), f.service.webhook(event)]);
    let review = await f.db.prepare('SELECT * FROM payment_reviews').first();
    assert.equal(review.amount_cents, 3000); assert.equal(review.currency, 'USD'); assert.equal(review.state, 'open');
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_reviews').first()).count, 1);
    assert.equal((await f.db.prepare('SELECT project_credits_total FROM user_entitlements').first()).project_credits_total, 100);
    const results = await Promise.all([resolvePaymentReview(f.db, { id: review.id, fingerprint: review.fingerprint, actorId: 'admin', note: 'Verified in merchant dashboard; partial-refund treatment recorded.' }), resolvePaymentReview(f.db, { id: review.id, fingerprint: review.fingerprint, actorId: 'admin', note: 'Duplicate acknowledgement must not create another audit entry.' })]);
    assert.equal(results.filter(Boolean).length, 1);
    await f.service.webhook(event);
    assert.equal((await f.db.prepare('SELECT state FROM payment_reviews').first()).state, 'resolved');
    charge.amount_refunded = 4000; await f.service.webhook({ ...event, id: 'partial_changed' });
    assert.equal((await f.db.prepare('SELECT state FROM payment_reviews').first()).state, 'open');
    assert.equal(await resolvePaymentReview(f.db, { id: review.id, fingerprint: review.fingerprint, actorId: 'admin', note: 'This is a stale browser view.' }), false);
    charge.refunded = true; charge.amount_refunded = 9900; await f.service.webhook({ ...event, id: 'fully_refunded' });
    review = await f.db.prepare('SELECT * FROM payment_reviews').first();
    assert.equal(review.provider_status, 'fully_refunded');
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
    assert.equal((await f.db.prepare('SELECT project_credits_total FROM user_entitlements').first()).project_credits_total, 0);
  } finally { f.close(); }
});

test('dispute events retrieve current provider status, preserve benefits, and reject mismatched currency', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result); await f.service.fulfill(session, 'paid');
    const dispute = { id: 'dp_fixture', charge: `ch_${session.id}`, status: 'won', livemode: false, amount: 1500, currency: 'usd', evidence_details: { due_by: 1900000000 } };
    f.disputes.set(dispute.id, dispute);
    await f.service.webhook({ id: 'old_dispute_event', type: 'charge.dispute.created', livemode: false, data: { object: { id: dispute.id, status: 'needs_response' } } });
    const review = await f.db.prepare('SELECT * FROM payment_reviews').first();
    assert.equal(review.provider_status, 'won'); assert.equal(review.due_at, 1900000000000);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
    assert.equal((await f.db.prepare('SELECT generation_budget_total FROM project_entitlements LIMIT 1').first()).generation_budget_total, 8);
    dispute.currency = 'hkd';
    await assert.rejects(f.service.webhook({ id: 'bad_dispute', type: 'charge.dispute.updated', livemode: false, data: { object: { id: dispute.id } } }), /match/);
    assert.equal((await f.db.prepare('SELECT currency FROM payment_reviews').first()).currency, 'USD');
  } finally { f.close(); }
});

test('failed refunds remain a review, not a false full refund; later success reverses exactly once', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result); await f.service.fulfill(session, 'paid');
    const charge = f.charges.get(`ch_${session.id}`), refund = { id: 're_fixture', charge: charge.id, amount: 1500, currency: 'usd', status: 'failed' };
    f.refunds.set(refund.id, refund);
    const event = { id: 'refund_failed', type: 'refund.failed', livemode: false, data: { object: { id: refund.id } } };
    await f.service.webhook(event);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
    assert.equal((await f.db.prepare('SELECT provider_status FROM payment_reviews').first()).provider_status, 'failed');
    refund.status = 'succeeded'; charge.refunded = true; charge.amount_refunded = 1500;
    await f.service.webhook({ ...event, id: 'refund_success', type: 'refund.updated' });
    await f.service.webhook(event);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
    assert.equal((await f.db.prepare('SELECT provider_status FROM payment_reviews').first()).provider_status, 'succeeded');
  } finally { f.close(); }
});

test('read-only reconciliation recovers missing success and refund notifications', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input('lifetime_founder')), session = await f.paid(result);
    await f.service.reconcile(result.orderId);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
    const charge = f.charges.get(`ch_${session.id}`); charge.amount_refunded = 1200;
    await f.service.reconcile(result.orderId);
    assert.equal((await f.db.prepare('SELECT kind FROM payment_reviews').first()).kind, 'partial_refund');
    charge.amount_refunded = 9900; charge.refunded = true;
    await f.service.reconcile(result.orderId); await f.service.reconcile(result.orderId);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
    assert.equal((await f.db.prepare('SELECT project_credits_total FROM user_entitlements').first()).project_credits_total, 0);
    assert.equal(f.created, 1);
  } finally { f.close(); }
});

test('a lost Checkout response is recovered by session lookup, never another create request', async () => {
  const f = await fixture();
  try {
    f.loseResponse(); await assert.rejects(f.service.checkout(f.input()), /response loss/);
    const order = await f.db.prepare('SELECT id FROM orders').first(); await f.paid({ orderId: order.id });
    f.stripe.checkout.sessions.create = async () => { throw new Error('Reconciliation must never create Checkout'); };
    await f.service.reconcile(order.id);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
    assert.equal(f.created, 1);
  } finally { f.close(); }
});

test('an old ambiguous pending Checkout keeps its lock and cannot be replaced with a second charge', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input());
    await f.db.prepare('UPDATE checkout_locks SET expires_at = 0').run();
    await f.db.prepare('UPDATE orders SET created_at = ?').bind(new Date(Date.now() - 25 * 3600000).toISOString()).run();
    await f.db.prepare('UPDATE stripe_orders SET session_id = NULL').run();
    f.stripe.checkout.sessions.list = async () => ({ data: [], has_more: false });
    await f.service.reconcile(result.orderId);
    assert.equal((await f.db.prepare('SELECT kind FROM payment_reviews').first()).kind, 'missing_session');
    await assert.rejects(f.service.checkout(f.input('lifetime_founder')), /already open/);
    assert.equal(f.created, 1);
    f.stripe.checkout.sessions.list = async () => ({ data: [], has_more: true });
    await assert.rejects(f.service.reconcile(result.orderId), /manual review/);
  } finally { f.close(); }
});

test('scheduled reconciliation leases serialize concurrent ticks and back off provider outages', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result);
    let now = Date.now(); const runner = new PaymentReconciliation(f.db, f.service, () => now);
    const retrieve = f.stripe.checkout.sessions.retrieve;
    f.stripe.checkout.sessions.retrieve = async () => { throw new Error('Provider offline'); };
    const results = await Promise.all(Array.from({ length: 5 }, () => runner.runOne()));
    assert.equal(results.filter((item) => item.processed).length, 1);
    assert.equal((await f.db.prepare('SELECT failure_count FROM payment_reconciliation').first()).failure_count, 1);
    assert.equal((await runner.runOne()).processed, false);
    f.stripe.checkout.sessions.retrieve = retrieve; now += 60001;
    const recovered = await runner.runOne(); assert.equal(recovered.status, 'paid');
    assert.equal((await f.db.prepare('SELECT provider_status FROM payment_reviews').first()).provider_status, 'healthy');
    assert.equal((await f.db.prepare('SELECT state FROM payment_reviews').first()).state, 'resolved');
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_grants').first()).count, 1);
    assert.equal(f.sessions.get(session.id).payment_status, 'paid');
  } finally { f.close(); }
});

test('older provider observations and stale operator forms cannot overwrite a newer review', async () => {
  const f = await fixture();
  try {
    const input = { orderId: 'order', kind: 'dispute', objectId: 'dp', status: 'needs_response', amount: 1500, currency: 'USD', observedAt: 100 };
    const { reviewId } = await recordPaymentReview(f.db, input);
    const old = await f.db.prepare('SELECT fingerprint FROM payment_reviews').first();
    await recordPaymentReview(f.db, { ...input, status: 'won', observedAt: 200 });
    await recordPaymentReview(f.db, { ...input, observedAt: 150 });
    assert.equal((await f.db.prepare('SELECT provider_status FROM payment_reviews').first()).provider_status, 'won');
    assert.equal(await resolvePaymentReview(f.db, { id: reviewId, fingerprint: old.fingerprint, actorId: 'admin', note: 'Obsolete observation.' }), false);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM payment_review_actions').first()).count, 0);
  } finally { f.close(); }
});

test('reconciliation has its own switch and does not depend on keeping new sales open', () => {
  const env = { STRIPE_RECONCILIATION_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_fixture', CRON_SECRET: 'a'.repeat(32), STRIPE_CHECKOUT_ENABLED: 'false' };
  assert.equal(paymentReconciliationReady(env), true);
  assert.equal(paymentReconciliationReady({ ...env, CRON_SECRET: 'short' }), false);
  assert.equal(paymentReconciliationReady({ ...env, STRIPE_RECONCILIATION_ENABLED: 'false' }), false);
});

test('a full refund still pending at Stripe is not recorded as completed or used to revoke benefits', async () => {
  const f = await fixture();
  try {
    const result = await f.service.checkout(f.input()), session = await f.paid(result); await f.service.fulfill(session, 'paid');
    const charge = f.charges.get(`ch_${session.id}`); charge.refunded = true; charge.amount_refunded = 1500;
    const refund = { id: 're_pending_full', charge: charge.id, amount: 1500, currency: 'usd', status: 'pending' }; f.refunds.set(refund.id, refund);
    const event = { id: 'pending_full', type: 'charge.refunded', livemode: false, data: { object: { id: charge.id } } };
    await f.service.webhook(event);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'paid');
    assert.equal((await f.db.prepare("SELECT generation_budget_total FROM project_entitlements WHERE project_id = 'project'").first()).generation_budget_total, 8);
    refund.status = 'succeeded'; await f.service.webhook(event);
    assert.equal((await f.db.prepare('SELECT status FROM orders').first()).status, 'refunded');
  } finally { f.close(); }
});
