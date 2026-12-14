import assert from "node:assert/strict";
import test from "node:test";

import { pricingPlans } from "../lib/catalog.ts";
import { isPaymentProvider, isSafePaymentUrl, PAYMENT_PROVIDERS, ALL_PAYMENT_PROVIDERS } from "../lib/payment-policy.ts";

test("consumer catalogue contains per-project and lifetime purchase only", () => {
  assert.deepEqual(pricingPlans.map((plan) => plan.billingMode), ["per_project", "lifetime"]);
  assert.equal(pricingPlans.some((plan) => /month|monthly|subscription/i.test(`${plan.code} ${plan.billingMode} ${plan.title}`)), false);
  assert.equal(new Set(pricingPlans.map((plan) => plan.code)).size, pricingPlans.length);
  for (const plan of pricingPlans) {
    assert.ok(plan.salePriceCents > 0);
    assert.ok(plan.listPriceCents >= plan.salePriceCents);
    assert.ok(plan.renderCredits > 0);
  }
});

test("domestic methods remain available and overseas checkout uses the explicit Stripe provider", () => {
  assert.deepEqual(PAYMENT_PROVIDERS, ["wechat", "alipay"]);
  assert.equal(isPaymentProvider("wechat"), true);
  assert.equal(isPaymentProvider("alipay"), true);
  assert.equal(isPaymentProvider("stripe"), true);
  assert.deepEqual(ALL_PAYMENT_PROVIDERS, ["wechat", "alipay", "stripe"]);
  assert.equal(isPaymentProvider("card"), false);
});

test("payment endpoints and checkout redirects must be secure", () => {
  assert.equal(isSafePaymentUrl("https://pay.example.com/checkout/1"), true);
  assert.equal(isSafePaymentUrl("http://localhost:8787/mock"), true);
  assert.equal(isSafePaymentUrl("http://127.0.0.1:8787/mock"), true);
  assert.equal(isSafePaymentUrl("http://pay.example.com/checkout/1"), false);
  assert.equal(isSafePaymentUrl("javascript:alert(1)"), false);
  assert.equal(isSafePaymentUrl("not-a-url"), false);
});
