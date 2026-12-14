# Completed generation — temporary-copy cleanup

Updated 2026-10-17. Implemented locally; default OFF. No real project files were deleted in development. Enable only after the owner accepts the temporary-copy policy and a real isolated storage test passes.

## Exact scope

Eligibility requires both `generation_jobs.status=complete` and `generation_dispatch.status=complete`, with a non-archived project still present. Running/queued/retryable, failed, manual-review, abandoned preparation and archived/deleted projects do not qualify. Failure/review retention and orphan-input policy remain unresolved; this feature must not be described as complete storage retention management.

Only these redundant copies are targeted, from existing job-owned database receipts:

- `generation-checkpoints/<job-id>/<revision>.json`, with an exact revision/key match.
- `generation-inputs/<job-id>/source.png`, `mask.png` and `reference.bin`, with a matching project receipt.

No object listing, recursive deletion, arbitrary key or prefix deletion is used. Invalid IDs, mismatched paths or keys referenced by any asset block the job's cleanup for review. Original uploads, product reference assets, final full-resolution images, previews, project versions, quality reports, payment records and step-call metadata remain. In particular, published images under `projects/.../steps/` are not temporary cleanup targets merely because their names contain “steps”.

Do not apply a bucket-wide age policy to `generation-checkpoints/` or `generation-inputs/`: active or manually reviewed tasks may still need those files. The separate `uploads-staging/` lifecycle policy is unaffected.

## Operation and recovery

`GET /api/internal/generation/cleanup` requires the existing strong `CRON_SECRET`, the native runtime and explicit `GENERATION_TEMP_CLEANUP_ENABLED=true`. Authentication is checked before configuration/storage access. Disabled requests return 503; ordinary user/admin sessions do not authorize the endpoint. It does not require or call an AI provider, Checkout or the generation worker.

`vercel.json` declares an independent five-minute cleanup schedule, so deletion work does not consume a paid-generation tick. Vercel schedules apply to production deployments, not automatic Preview runs; see the [official cron setup guide](https://vercel.com/docs/cron-jobs/quickstart). Existing plan eligibility and function usage requirements still apply. No deployment or plan purchase has been performed.

Each invocation claims one eligible job with a two-minute lease, attempts at most ten object deletions and stops starting new work after forty seconds. The route duration is sixty seconds; an individual storage operation may still time out. Cursors advance only after storage deletion succeeds and the lease is still valid. Recovery relies on idempotent storage deletion, including already-missing objects; real R2 behavior still requires acceptance. A deletion followed by a lost cursor write is retried idempotently; no model call is repeated. Storage/database failures back off. Completion is recorded only after no targeted receipts remain beyond the saved cursors. A timeout/crash can leave the lease for takeover; it must not be treated as proof all files were removed.

The `generation_temp_cleanup` table preserves job-level state/cursors without deleting call receipts. Account deletion removes these cleanup rows with that account's jobs. Operations summary returns status counts, unregistered completed jobs and the enabled flag; blocked jobs and pending/running jobs with prior failures produce operator alerts. Investigate corrupt receipts before manually changing any cursor/status. There is no automatic override that widens the deletion scope.

## Acceptance still required

Real R2 idempotent deletes, failure/timeouts, cron authentication/cadence, backlog throughput and operator alert handling are not proven by local tests. The default batch size may be insufficient for production volume; measure it alongside generation throughput and storage cost. Confirm backups and the temporary-copy policy before enabling this flag in a real environment. Keep it false in non-selling previews.

Local tests use isolated in-memory SQLite and fake file maps. They cover eligibility, exact key scope, asset protection, concurrency, bounded work, retry/backoff, lost cursor confirmation and changes in job eligibility before deletion. Authenticated route tests confirm the flag/secret gates and that housekeeping works with the model key and generation worker disabled; account-deletion integration covers cleanup metadata removal.
