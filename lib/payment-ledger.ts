import type { Database } from "./runtime/storage";
import { paymentReviewSchema } from "./payment-reviews";

export const paymentSchema = [
  ...paymentReviewSchema,
  `CREATE TABLE IF NOT EXISTS checkout_consents (order_id TEXT PRIMARY KEY, policy_version TEXT NOT NULL, locale TEXT NOT NULL, accepted_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS payment_events (event_key TEXT PRIMARY KEY, order_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS payment_grants (order_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, lifetime INTEGER NOT NULL, account_credits INTEGER NOT NULL, state TEXT NOT NULL, claim TEXT NOT NULL, created_at TEXT NOT NULL, reversed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS stripe_orders (order_id TEXT PRIMARY KEY, price_id TEXT NOT NULL, session_id TEXT UNIQUE, payment_intent_id TEXT UNIQUE, mode TEXT NOT NULL, locale TEXT NOT NULL, site_origin TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS checkout_locks (scope TEXT PRIMARY KEY, order_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
];

export type PaymentOrder = { id: string; project_id: string; user_id: string | null; plan_code: string; amount_cents: number; currency: string; status: string; payment_provider: string; checkout_url: string | null; created_at: string };

/** A conditional grant claim guards every mutation in the same transaction.
 * Duplicate events, concurrent delivery and post-refund late payments cannot
 * issue additional credits. Events are recorded only if all writes commit. */
export async function applyOrderPayment(db: Database, order: PaymentOrder, eventKey: string, action: "paid" | "refunded") {
  if (!order.user_id && action === "refunded") {
    const now = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE orders SET status = 'refunded', refunded_at = COALESCE(refunded_at, ?), updated_at = ? WHERE id = ?").bind(now, now, order.id),
      db.prepare("UPDATE payment_grants SET state = 'reversed', reversed_at = COALESCE(reversed_at, ?) WHERE order_id = ?").bind(now, order.id),
      db.prepare("DELETE FROM checkout_locks WHERE order_id = ?").bind(order.id),
      db.prepare("INSERT INTO payment_events (event_key, order_id, action, created_at) VALUES (?, ?, 'refunded', ?) ON CONFLICT(event_key) DO NOTHING").bind(eventKey, order.id, now),
    ]);
    return { orderId: order.id, status: "refunded" };
  }
  if (!order.user_id) throw new Error("Payment needs review: account was deleted.");
  if (!["single_home_launch", "lifetime_founder"].includes(order.plan_code)) throw new Error("Unknown entitlement plan.");
  const life = order.plan_code === "lifetime_founder" ? 1 : 0;
  const now = new Date().toISOString(), claim = crypto.randomUUID();
  const mutations = [];
  if (action === "paid") {
    mutations.push(
      db.prepare(`INSERT INTO payment_grants (order_id, project_id, user_id, lifetime, account_credits, state, claim, created_at)
        SELECT id, project_id, user_id, ?, ?, 'active', ?, ? FROM orders WHERE id = ? AND status != 'refunded'
        ON CONFLICT(order_id) DO NOTHING`).bind(life, life ? 100 : 0, claim, now, order.id),
      db.prepare(`UPDATE project_entitlements SET generation_budget_total = MAX(generation_budget_total, 8),
        plan_code = CASE WHEN lifetime = 1 OR ? = 1 THEN 'lifetime_founder' ELSE 'single_home_launch' END,
        lifetime = MAX(lifetime, ?), updated_at = ?
        WHERE project_id = ? AND EXISTS (SELECT 1 FROM payment_grants WHERE order_id = ? AND claim = ? AND state = 'active')`).bind(life, life, now, order.project_id, order.id, claim),
      db.prepare(`UPDATE user_entitlements SET lifetime = MAX(lifetime, ?), project_credits_total = project_credits_total + ?,
        project_credits_used = project_credits_used + ?, updated_at = ? WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM payment_grants WHERE order_id = ? AND claim = ? AND state = 'active')`).bind(life, life ? 100 : 0, life, now, order.user_id, order.id, claim),
      db.prepare("UPDATE orders SET status = 'paid', paid_at = COALESCE(paid_at, ?), updated_at = ? WHERE id = ? AND status != 'refunded'").bind(now, now, order.id),
    );
  } else {
    mutations.push(
      db.prepare("UPDATE payment_grants SET state = 'reversed', claim = ?, reversed_at = ? WHERE order_id = ? AND state = 'active'").bind(claim, now, order.id),
      db.prepare(`UPDATE user_entitlements SET project_credits_total = project_credits_total - ?, updated_at = ? WHERE user_id = ?
        AND EXISTS (SELECT 1 FROM payment_grants WHERE order_id = ? AND claim = ? AND state = 'reversed')`).bind(life ? 100 : 0, now, order.user_id, order.id, claim),
      // A refund received before the successful-payment event is a tombstone.
      db.prepare(`INSERT INTO payment_grants (order_id, project_id, user_id, lifetime, account_credits, state, claim, created_at, reversed_at)
        VALUES (?, ?, ?, ?, ?, 'reversed', ?, ?, ?) ON CONFLICT(order_id) DO NOTHING`).bind(order.id, order.project_id, order.user_id, life, life ? 100 : 0, `tombstone:${claim}`, now, now),
      db.prepare("UPDATE orders SET status = 'refunded', refunded_at = COALESCE(refunded_at, ?), updated_at = ? WHERE id = ?").bind(now, now, order.id),
      db.prepare(`UPDATE user_entitlements SET lifetime = CASE WHEN EXISTS (SELECT 1 FROM orders WHERE user_id = ? AND plan_code = 'lifetime_founder' AND status = 'paid') THEN 1 ELSE 0 END, updated_at = ? WHERE user_id = ?`).bind(order.user_id, now, order.user_id),
      // Preserve separately purchased projects; revoke only uncovered lifetime
      // projects when the user's last lifetime purchase is fully refunded.
      db.prepare(`UPDATE project_entitlements SET generation_budget_total = 1, lifetime = 0, plan_code = 'preview', updated_at = ?
        WHERE (project_id = ? OR (lifetime = 1 AND project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)))
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.project_id = project_entitlements.project_id AND o.status = 'paid')
        AND NOT EXISTS (SELECT 1 FROM user_entitlements u WHERE u.user_id = ? AND u.lifetime = 1 AND project_entitlements.lifetime = 1)`).bind(now, order.project_id, order.user_id, order.user_id),
      db.prepare(`UPDATE project_entitlements SET lifetime = 0, plan_code = 'single_home_launch', updated_at = ?
        WHERE lifetime = 1 AND project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)
        AND EXISTS (SELECT 1 FROM orders o WHERE o.project_id = project_entitlements.project_id AND o.status = 'paid' AND o.plan_code = 'single_home_launch')
        AND NOT EXISTS (SELECT 1 FROM user_entitlements WHERE user_id = ? AND lifetime = 1)`).bind(now, order.user_id, order.user_id),
    );
  }
  mutations.push(
    db.prepare("DELETE FROM checkout_locks WHERE order_id = ?").bind(order.id),
    db.prepare("INSERT INTO payment_events (event_key, order_id, action, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_key) DO NOTHING").bind(eventKey, order.id, action, now),
  );
  await db.batch(mutations);
  const latest = await db.prepare("SELECT status FROM orders WHERE id = ?").bind(order.id).first<{ status: string }>();
  return { orderId: order.id, status: latest?.status || action };
}
