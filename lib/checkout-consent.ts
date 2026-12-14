import type { Database } from "./runtime/storage";

// Bump whenever the linked purchase policies or their translations change.
// This identifies the bundle, not legal approval or a waiver of statutory rights.
export const CHECKOUT_POLICY_VERSION = "2026-10-20.1";
export type CheckoutConsent = { accepted: true; version: string };
export function validCheckoutConsent(value: unknown): value is CheckoutConsent {
  if (!value || typeof value !== "object") return false;
  const consent = value as Record<string, unknown>;
  return consent.accepted === true && consent.version === CHECKOUT_POLICY_VERSION;
}
export function requireCheckoutConsent(value: unknown): asserts value is CheckoutConsent {
  if (!validCheckoutConsent(value)) throw new Error("Review and accept the current purchase policies before continuing.");
}
export function checkoutConsentReceipt(db: Database, orderId: string, locale: string | undefined, acceptedAt: string) {
  // SELECT prevents orphan receipts when another checkout wins the order lock.
  // Never overwrite the original confirmation on retries or another device.
  return db.prepare(`INSERT INTO checkout_consents (order_id,policy_version,locale,accepted_at)
    SELECT id,?,?,? FROM orders WHERE id=? ON CONFLICT(order_id) DO NOTHING`)
    .bind(CHECKOUT_POLICY_VERSION, locale === "zh" ? "zh" : "en", acceptedAt, orderId);
}
