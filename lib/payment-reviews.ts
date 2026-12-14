import type { Database } from "./runtime/storage";

export const paymentReviewSchema = [
  `CREATE TABLE IF NOT EXISTS payment_reviews (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL, provider_object_id TEXT NOT NULL, provider_status TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, due_at INTEGER, observed_at INTEGER NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT, resolved_by TEXT, resolution_note TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_reviews_open_due ON payment_reviews(state, due_at, updated_at)`,
  `CREATE TABLE IF NOT EXISTS payment_review_actions (id TEXT PRIMARY KEY, review_id TEXT NOT NULL, actor_id TEXT NOT NULL, note TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS payment_reconciliation (order_id TEXT PRIMARY KEY, next_check_at INTEGER NOT NULL, last_checked_at INTEGER, failure_count INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until INTEGER, error_code TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_reconciliation_due ON payment_reconciliation(next_check_at, lease_until)`,
];
export type PaymentReview = { id: string; order_id: string; kind: string; provider_object_id: string; provider_status: string; amount_cents: number; currency: string; due_at: number | null; fingerprint: string; state: string; created_at: string; updated_at: string; resolved_at: string | null; resolution_note: string | null };
export async function recordPaymentReview(db: Database, input: { orderId: string; kind: string; objectId: string; status: string; amount: number; currency: string; dueAt?: number | null; observedAt?: number }) {
  const id = `${input.kind}:${input.orderId}:${input.objectId}`;
  const fingerprint = JSON.stringify([input.status, input.amount, input.currency, input.dueAt || null]);
  const now = new Date().toISOString();
  // Fetch fresh provider objects before recording. Duplicate/out-of-order events
  // with the same current facts must not reopen an acknowledged review.
  await db.prepare(`INSERT INTO payment_reviews (id, order_id, kind, provider_object_id, provider_status, amount_cents, currency, due_at, observed_at, fingerprint, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?) ON CONFLICT(id) DO UPDATE SET
    provider_status = excluded.provider_status, amount_cents = excluded.amount_cents, currency = excluded.currency,
    due_at = excluded.due_at, observed_at = excluded.observed_at, fingerprint = excluded.fingerprint,
    state = CASE WHEN payment_reviews.fingerprint != excluded.fingerprint THEN 'open' ELSE payment_reviews.state END,
    updated_at = CASE WHEN payment_reviews.fingerprint != excluded.fingerprint THEN excluded.updated_at ELSE payment_reviews.updated_at END,
    resolved_at = CASE WHEN payment_reviews.fingerprint != excluded.fingerprint THEN NULL ELSE payment_reviews.resolved_at END,
    resolved_by = CASE WHEN payment_reviews.fingerprint != excluded.fingerprint THEN NULL ELSE payment_reviews.resolved_by END,
    resolution_note = CASE WHEN payment_reviews.fingerprint != excluded.fingerprint THEN NULL ELSE payment_reviews.resolution_note END
    WHERE excluded.observed_at >= payment_reviews.observed_at`)
    .bind(id, input.orderId, input.kind, input.objectId, input.status, input.amount, input.currency, input.dueAt || null, input.observedAt ?? Date.now(), fingerprint, now, now).run();
  return { reviewId: id };
}
export async function resolvePaymentReview(db: Database, input: { id: string; fingerprint: string; actorId: string; note: string }) {
  const note = input.note.trim();
  if (note.length < 4 || note.length > 500) throw new Error("请填写 4–500 字的核实和处理记录；此操作不会向 Stripe 发起退款或改变权益。");
  const now = new Date().toISOString();
  const results = await db.batch([
    db.prepare("INSERT INTO payment_review_actions (id, review_id, actor_id, note, fingerprint, created_at) SELECT ?, id, ?, ?, fingerprint, ? FROM payment_reviews WHERE id = ? AND state = 'open' AND fingerprint = ?").bind(crypto.randomUUID(), input.actorId, note, now, input.id, input.fingerprint),
    db.prepare("UPDATE payment_reviews SET state = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = ?, updated_at = ? WHERE id = ? AND state = 'open' AND fingerprint = ?").bind(now, input.actorId, note, now, input.id, input.fingerprint),
  ]);
  return Boolean(results[0].meta.changes);
}
