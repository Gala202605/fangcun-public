import assert from "node:assert/strict";
import test from "node:test";

import {
  GENERATION_STALE_AFTER_MS,
  generationRecoveryMessage,
  isGenerationJobStale,
  isGenerationQuotaUnavailable,
  isQualityReportPassed,
  shouldRetryGeneration,
} from "../lib/generation-policy.ts";

test("retries only transient generation failures while attempts remain", () => {
  for (const status of [0, 408, 409, 429, 500, 503]) {
    assert.equal(shouldRetryGeneration({ attempt: 1, maxAttempts: 3, status }), true);
  }
  for (const status of [400, 401, 403, 404, 422]) {
    assert.equal(shouldRetryGeneration({ attempt: 1, maxAttempts: 3, status }), false);
  }
  assert.equal(shouldRetryGeneration({ attempt: 3, maxAttempts: 3, status: 503 }), false);
});

test("quality pass count excludes failed and empty audit records", () => {
  assert.equal(isQualityReportPassed({ fidelity: { passed: true, singleView: true } }), true);
  assert.equal(isQualityReportPassed({ fidelity: { passed: false, singleView: true } }), false);
  assert.equal(isQualityReportPassed({ consistency: { passed: true, singleView: false } }), false);
  assert.equal(isQualityReportPassed({}), false);
});

test("quota failures are never retried and can be refunded immediately", () => {
  assert.equal(isGenerationQuotaUnavailable({ code: "credit_balance_exhausted" }), true);
  assert.equal(isGenerationQuotaUnavailable({ type: "insufficient_quota" }), true);
  assert.equal(shouldRetryGeneration({ attempt: 1, maxAttempts: 3, status: 429, code: "credit_balance_exhausted" }), false);
});

test("running jobs become resumable only after the eight minute safety window", () => {
  const now = new Date("2026-09-10T12:00:00.000Z").getTime();
  assert.equal(isGenerationJobStale(now - GENERATION_STALE_AFTER_MS, now), false);
  assert.equal(isGenerationJobStale(now - GENERATION_STALE_AFTER_MS - 1, now), true);
  assert.equal(isGenerationJobStale("not-a-date", now), false);
});

test("queued and running jobs recover after a worker interruption", () => {
  const now = new Date("2026-09-10T12:00:00.000Z").getTime();
  const old = now - GENERATION_STALE_AFTER_MS - 1;
  assert.match(generationRecoveryMessage({ status: "queued", updatedAt: old, attempt: 0, maxAttempts: 3, now }), /未启动/);
  assert.match(generationRecoveryMessage({ status: "running", updatedAt: old, attempt: 1, maxAttempts: 3, now }), /中断/);
  assert.equal(generationRecoveryMessage({ status: "complete", updatedAt: old, attempt: 1, maxAttempts: 3, now }), null);
  assert.equal(generationRecoveryMessage({ status: "queued", updatedAt: old, attempt: 3, maxAttempts: 3, now }), null);
});
