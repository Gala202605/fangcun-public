# Generation usage protection and safe pauses

Implemented and locally verified 2026-10-20. This is a runtime configuration safety change, not hosted/provider acceptance or a dollar spending guarantee. No real environment setting, model call, payment or deployment was changed in this pass.

## Configuration contract

`DAILY_GENERATION_COST_LIMIT` and `USER_DAILY_GENERATION_LIMIT` count the application's generation protection units. They do not measure every manifest, audit, correction, provider retry or currency charge.

- Missing (`undefined`) or exactly empty settings retain the existing defaults: platform 500, user 80. The example templates explicitly set the user limit to 10; that value is not the runtime default.
- Where runtime bindings and process settings coexist, empty/missing bindings retain the existing process-setting fallback before defaults. An explicit invalid binding, including numeric zero, is not bypassed by that fallback.
- Explicit positive whole numbers from 1 through 100000 are accepted. Numeric runtime bindings are also validated as safe integers in this range.
- Zero, negative/fractional/non-finite values, malformed strings, whitespace-only/padded strings, coercible booleans/arrays/objects and values above 100000 fail closed. They are not rounded, clamped upward or replaced with defaults.
- `GENERATION_WORKER_ENABLED=false` remains the intentional native-worker pause switch. These settings do not pause independent floor-plan recognition or promise to stop all provider spending.

The offline deployment preflight uses the same parser. It still does not verify credentials, provider-side budgets, permissions, merchant eligibility or hosted behavior. Actual host settings must be applied to the intended deployment before that deployment can use a corrected configuration.

## Runtime boundaries

1. Whole-home and edit submissions check protection only after authentication/project ownership, and before a new credit reservation, edit-input copy or upload-batch claim. Unavailable protection returns 503, a structured `generation_limits_unavailable` code and `charged:false` for **this rejected submission**. A previously queued job can still have its original reserved credit.
2. The queue also validates internal capacities/cost units before any transaction/hook. The valid-limit reservation transaction still enforces combined platform/user usage atomically; input validation is not a replacement for that transaction.
3. The authenticated native cron performs its independent analysis-receipt maintenance, then refuses to claim/execute a generation step if protection is invalid. It does not delete the dispatch, reset a lease, erase saved files, declare failure or compensate a paused job. Native retry entry points use the same readiness guard.
4. Authorized uncached status reads mark active durable jobs with `pauseReason: "usage_protection"`; completed/failed jobs keep their terminal meaning. No raw environment value or provider diagnostic is sent. The progress card preserves saved-view/progress values and explains the pause in English/Chinese. The studio keeps reading (at least 15 seconds between normal paused reads) and skips its retryable-job POST while paused; it does not submit replacement generation work. Read failures still display reconnecting, not confirmed failure.
5. Operations returns `dailyLimit:null` and an actionable configuration alert when either limit is invalid, rather than displaying a default 500 that is not actually permitted. The card labels these as protection units, not image counts or money.

A configuration change cannot retract a provider request already sent by a running invocation. An existing invocation may finish its current step. This feature does not introduce a process-wide emergency cancellation mechanism, change legacy Cloudflare worker execution already in flight, enforce real dollar budgets, change refund rules or turn a pause into a cash refund. Original uploads, checkpoints and reserved credits remain governed by their existing policies.

## Verification evidence

- Pure tests cover defaults, boundary numbers, invalid/coercible input, bad usage counters, shared preflight behavior, worker readiness and bilingual recovery text.
- Queue tests reject invalid limits/cost units before reservation or hooks; existing concurrency/transaction/lease/checkpoint tests remain in place.
- Real route-handler integration with isolated libSQL/files/auth verifies invalid whole-home submissions create no job/debit, cron preserves an existing checkpoint exactly, authorized status shows/removes the pause marker, operations returns an alert/null limit and corrected configuration reuses the same job without a second debit. No provider request is made in this scenario.
- The native edit fixture verifies invalid settings leave the upload batch unchanged, with no debit or generation-input records. After correction the same mask queues once and completes through a fake provider response, including protected outside-mask pixels. No real model is called.
- The actual GenerationStatus component/CSS was viewed at a 390×844 browser viewport in an isolated Vite harness, using snapshot props rather than a live job. English/Chinese pause, resumed snapshot and paused read-error states were captured, saved and reopened under `work/generation-protection-20261020/`. The harness buttons are test controls, not new production resume controls.

Hosted configuration application, actual cron scheduling, full native workspace outage/pause recovery, real-device/screen-reader behavior, provider cost/throughput and provider-side spending controls remain outstanding. A local green build is not permission to sell.

The final `npm run check:vercel` passed, including the configured unit suites, 27 recognition/route integration tests (including protection pause coverage), 9 native edit integration tests, 19 native HTTP integration tests and the Next production build. The separate retained Vinext build is also checked. An offline preview-profile inspection against the current process (without loading a secret env file) correctly reports missing preview settings; that result is not evidence about what is configured in an uninspected Vercel account.
