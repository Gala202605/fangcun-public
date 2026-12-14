import type { Database } from "./runtime/storage";
import type { StripePayments } from "./stripe-payments";
import { recordPaymentReview, resolvePaymentReview } from "./payment-reviews";

export function paymentReconciliationReady(environment: Record<string, string | undefined> = process.env) {
  return environment.STRIPE_RECONCILIATION_ENABLED === "true" && (environment.CRON_SECRET?.length || 0) >= 32 && /^sk_(test|live)_/.test(environment.STRIPE_SECRET_KEY || "");
}
/** Read-only provider requests; local order changes still use the grant ledger. */
export class PaymentReconciliation {
  constructor(readonly db: Database, readonly payments: StripePayments, readonly clock = () => Date.now()) {}
  async runOne() {
    const now = this.clock();
    await this.db.prepare(`INSERT INTO payment_reconciliation (order_id, next_check_at)
      SELECT o.id, ? FROM orders o JOIN stripe_orders s ON s.order_id = o.id WHERE s.mode = ?
      AND NOT EXISTS (SELECT 1 FROM payment_reconciliation r WHERE r.order_id = o.id)
      ORDER BY o.created_at LIMIT 100 ON CONFLICT(order_id) DO NOTHING`).bind(now, this.payments.config.mode).run();
    const claim = crypto.randomUUID();
    const task = await this.db.prepare(`UPDATE payment_reconciliation SET lease_token = ?, lease_until = ? WHERE order_id = (
      SELECT r.order_id FROM payment_reconciliation r JOIN stripe_orders s ON s.order_id = r.order_id
      WHERE r.next_check_at <= ? AND (r.lease_until IS NULL OR r.lease_until <= ?) AND s.mode = ?
      ORDER BY r.next_check_at, r.order_id LIMIT 1) RETURNING order_id, failure_count`)
      .bind(claim, now + 120000, now, now, this.payments.config.mode).first<{ order_id: string; failure_count: number }>();
    if (!task) return { processed: false };
    const order = await this.db.prepare("SELECT status, currency FROM orders WHERE id = ?").bind(task.order_id).first<{ status: string; currency: string }>();
    try {
      await this.payments.reconcile(task.order_id);
      const fresh = await this.db.prepare("SELECT status FROM orders WHERE id = ?").bind(task.order_id).first<{ status: string }>();
      const interval = fresh?.status === "pending" ? 2 * 60000 : fresh?.status === "paid" ? 6 * 3600000 : 24 * 3600000;
      await this.db.prepare("UPDATE payment_reconciliation SET last_checked_at = ?, next_check_at = ?, failure_count = 0, error_code = NULL, lease_token = NULL, lease_until = NULL WHERE order_id = ? AND lease_token = ?")
        .bind(this.clock(), this.clock() + interval, task.order_id, claim).run();
      const prior = await this.db.prepare("SELECT id FROM payment_reviews WHERE id = ?").bind(`reconciliation_error:${task.order_id}:${task.order_id}`).first();
      if (prior) {
        const review = await recordPaymentReview(this.db, { orderId: task.order_id, kind: "reconciliation_error", objectId: task.order_id, status: "healthy", amount: 0, currency: order?.currency || "USD", observedAt: now });
        const current = await this.db.prepare("SELECT fingerprint FROM payment_reviews WHERE id = ? AND provider_status = 'healthy'").bind(review.reviewId).first<{ fingerprint: string }>();
        if (current) await resolvePaymentReview(this.db, { id: review.reviewId, fingerprint: current.fingerprint, actorId: "system:reconciliation", note: "A later scheduled provider read completed successfully; no cash action was initiated." });
      }
      return { processed: true, orderId: task.order_id, status: fresh?.status };
    } catch {
      const code = "reconciliation_failed";
      await recordPaymentReview(this.db, { orderId: task.order_id, kind: "reconciliation_error", objectId: task.order_id, status: code, amount: 0, currency: order?.currency || "USD", observedAt: now });
      await this.db.prepare("UPDATE payment_reconciliation SET last_checked_at = ?, next_check_at = ?, failure_count = failure_count + 1, error_code = ?, lease_token = NULL, lease_until = NULL WHERE order_id = ? AND lease_token = ?")
        .bind(this.clock(), this.clock() + Math.min(3600000, 60000 * 2 ** Math.min(task.failure_count, 6)), code, task.order_id, claim).run();
      return { processed: true, orderId: task.order_id, review: true };
    }
  }
}
