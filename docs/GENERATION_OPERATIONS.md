# Native generation: deployment and recovery

Updated 2026-10-20. Local code and simulated tests are implemented; real Vercel/R2/provider acceptance is outstanding. Keep `GENERATION_WORKER_ENABLED=false` until acceptance. This does not enable Stripe or authorize any paid subscription/provider request.

## Configuration

Generation protection now fails closed on explicit zero/invalid limits instead of silently using defaults. Native submissions and cron steps are blocked before a new reservation/claim; saved jobs/checkpoints remain intact. The authorized status response exposes only a sanitized pause reason, and the bilingual progress card explains the pause without declaring failure or submitting a new job. Empty/missing defaults, configuration application, in-flight-call limits and verification scope are documented in [generation usage protection](GENERATION_USAGE_PROTECTION.md).

Completed-task temporary-copy cleanup is implemented separately and defaults off; it must not be enabled through broad R2 prefix expiry. See [exact scope, flags and remaining acceptance](GENERATION_TEMP_CLEANUP.md). Failed/review/preparation retention is not handled by this completed-job feature.

Browser observation is separate from generation execution. The studio now retries unavailable/malformed status reads with bounded 5–30s backoff (at least 15s in hidden tabs), a 15s read timeout and an explicit reconnecting notice; none of those read failures authorize a new generation or paid retry. 401 and inaccessible-project responses stop observation with different recovery instructions, not a claim that the job failed. Only a returned terminal job state is treated as job failure/completion. Saved-image refresh failures retain the monitor and last snapshot. Completion always refreshes the project even when its image count has not changed. Cancellation fences a response after switching projects/unmounting. The progress percentage represents workflow steps, not an ETA; saved and automated-check counts are reported separately, including zero checks passed.

Local tests cover the read decision/backoff policy. An isolated fake running job demonstrated desktop/mobile progress cards and the reconnecting notice when the development server stopped, with AI/payment workers disabled. The development hot-reload client subsequently navigated away; that experiment does not establish seamless reconnection in a production browser. Real hosted outage/recovery and assistive-technology acceptance remain outstanding.

`vercel.json` declares `/api/internal/generation/tick` every minute. This requires an eligible Vercel plan: Hobby's daily-only cron will reject this schedule. The owner must approve and activate hosting; no plan was purchased. See [cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

Create a unique random `CRON_SECRET` of at least 32 characters in the host's secrets. Vercel sends `Authorization: Bearer <secret>`. A user/admin cookie is not sufficient. With the worker disabled or no AI key, the endpoint returns 503 even with the correct secret. Set `GENERATION_WORKER_ENABLED=true` only in the accepted environment. Do not enable previews against production data.

The route has `maxDuration=300`. Each invocation advances one task by one checkpoint, making at most one provider call. After local preparation, the SDK timeout is at most 210s within a 240s budget, with automatic SDK retries disabled. A seven-minute lease includes a function shutdown margin. Storage can still fail/time out; the next eligible lease reconciles the call ledger and saved result. See [function limits](https://vercel.com/docs/functions/limitations).

Cron is a wake-up, not the source of truth. Pending state and availability persist in the database. Lease tokens/revisions fence overlapping/stale invocations. One task step runs per minute-level tick: full homes can take many minutes, especially with corrections or multiple queued homes. Measure waiting time and concurrency needs before advertising delivery times or scaling paid traffic. UI polling no longer stops with the old nine-minute error. Closing the tab does not own/cancel the queue. See [cron delivery and idempotency](https://vercel.com/docs/cron-jobs/manage-cron-jobs).

## Credit and external billing boundaries

- Generation, credit reservation, frozen scene and outbox creation commit together. An already-active project reuses its job. Attempted native jobs still count toward daily output-cost-unit limits after refund, so uncertain calls cannot reset the spend ceiling. These units are transactional but are not dollar accounting for every correction/audit. Calibrate unit economics and spend alerts before sales.
- The call ledger is written before a model call. Results go to private `generation-checkpoints/<job>/<revision>.json` before advancing state. Candidate images/frozen project details must never be public.
- A saved response whose DB commit fails can recover without another model call. Known HTTP 429/409 rejections use bounded backoff. SDK timeout/retry settings follow [official OpenAI documentation](https://developers.openai.com/api/reference/typescript).
- If a sent request's result cannot be recovered, dispatch becomes `manual_review`. The job becomes failed, retains completed views and returns one **Fangcun generation credit**. New generation requests for that project wait for an administrator to resolve the review or explicitly authorize retry. This is not a Stripe cash refund or a guarantee the provider charged nothing.
- Admin retry requires an available credit and no superseding/active generation. Unknown calls require investigation and explicit `confirmAmbiguous: true`; a new provider charge may result. Retry reserves a returned credit, not an additional fabricated total credit. Any saved response is reused.

## Acceptance after owner authorization

Scope: the native runner now handles both whole-home generation and masked local edits. Native edits use a separate private `edit_mask` upload purpose, prepare their inputs, atomically reserve one credit and enqueue, then checkpoint one model call before a separate compositing/publication step. The legacy Cloudflare edit path remains synchronous. Real Vercel/provider acceptance remains outstanding for both paths.

For edits, the client obtains original dimensions from an owner-authenticated metadata request, not from a potentially smaller watermarked preview. PNG masks must be smaller than 4,000,000 bytes, have the original dimensions and contain a fully transparent selection; these checks happen before credit reservation. Publication recomposites original pixels outside the alpha mask and rejects changed output dimensions. PNG processing caps dimensions/inflated data to prevent oversized allocations. These constraints follow the [official image edit API](https://developers.openai.com/api/reference/go/resources/images/methods/edit); the model remains `gpt-image-2`, with SDK retries disabled.

The edited asset stays grouped under its original whole-home generation. A separate local-edit history entry records the edit, while success or failure restores the previous project generation/status. Local edits do not masquerade as a newly quality-checked whole-home design. Copied source/mask/reference files live under private `generation-inputs/<job>/` keys and are registered before writes so account deletion can remove them; temporary preparations that never queued still need an approved retention/abandoned-input cleanup policy before commercial launch. Do not delete inputs belonging to active jobs.

Run `npm run test:local-edit` for real route-handler/auth/libSQL/private-file tests with an injected model fixture (no provider call). It covers owner-only dimensions, duplicate-submit credits, protected pixels, original generation grouping, invalid masks, lost DB commits, size-changed results and deletion isolation. This is not a real provider availability or quality test.

1. Deploy to isolated private storage/database. Check unauthorized cron gets 401; disabled generation reserves nothing. Confirm actual scheduled invocations in Vercel logs.
2. With explicit approval for a small paid test, observe manifest/image/audit/publication checkpoints. Never expose a simulated provider publicly.
3. Close the browser during generation and return. Confirm the same job, saved views, quality reports and credit reservation.
4. Simulate failure after persisting a result; verify recovery does not call the provider again. Separately verify an unknown result stops for review.
5. Validate quality failure, exhausted throttling, single compensation, private reads and deletion against real services. Checkpoints contain private inputs: remove with account deletion and define retention/backup policy. Do not expire checkpoints of active jobs.
6. Measure actual duration, cost, waiting and alerting. Validate support/refund procedures and backups before enabling sales. No production SLA or load-test claim is established by local tests.
