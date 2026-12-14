# Room recognition safeguards

Updated 2026-10-17. This is implemented and tested locally, not acceptance of a real paid model or deployed Vercel function.

## User-facing behavior

- Upload persistence and recognition are separate operations. Recognition errors do not remove the uploaded file or existing manual rooms.
- A missing AI key returns a structured unavailable response; the user can continue manually. Invalid provider authorization, depleted credits and provider spend/usage limits are not described as transient throttling.
- Generic failures use a bounded, translatable recovery message rather than returning a raw provider error, SQL error, file identifier or diagnostic to the customer. Internal diagnostics remain in the existing restricted error log.
- English and Chinese recovery text is covered by localization tests. This does not yet localize arbitrary model-generated evidence or notes; that remains a separate launch requirement.

## Applying a result

The original owner/session and project credential are required. An active whole-home generation rejects recognition before sending a provider request. A project-wide conditional SQL reservation prevents two fresh recognition attempts from starting concurrently. The route has a 120-second function allowance, while its existing provider timeout remains 75 seconds; actual host configuration and large-file timing must still be accepted.

On a later attempt, running records older than two minutes are marked failed in the same transaction that reserves the next attempt. Old responses can no longer commit, even if they arrive after the new attempt. This is bounded concurrency control, not a guarantee that an expired/aborted external call was never billed. A user-initiated later retry may incur another provider charge. There is no automatic paid request retry loop.

Before publishing either a successful room extraction or a rejected-document assessment, a single database transaction requires all of:

- Original owner, project access token, source asset and project `updated_at` still match.
- Project is not archived or generating.
- Attempt is still running.
- Rooms, products and wall edits still match their original serialized snapshot, protecting structural edits even when timestamps coincide.

The transaction updates the analysis record and design together. The `floorplan_analyses.result NOT NULL` invariant, present in both runtime and Drizzle schemas, fences a stale transaction by rejecting its conditional result. A constraint failure rolls back all design writes. Do not change that column to nullable or weaken atomic batch semantics without replacing this guard. Deletion before the pre-read returns a conflict; deletion after the pre-read is fenced in the write transaction.

A stale result returns `analysis_project_changed` / HTTP 409 and does not send an old project snapshot to the browser. The user should refresh and review current work before choosing to recognize again. General multi-tab editing is not fully conflict-resolved by this change; only delayed recognition publication is fenced.

## Verification

`npm run test:analysis` runs real route handlers, email identity, project ownership, schema, libSQL transactions and private local file storage in an isolated temporary directory. Only the provider response is injected, with a dummy key and a network destination that is never called. The parent runner removes the fixture only after native SQLite handles exit.

Covered cases: unauthenticated/other-owner denial; successful application without generation-credit debit; immediate duplicate suppression; expired-attempt fencing; manual edits during a request; source replacement; same-timestamp structural edits; rejected documents preserving rooms; archive during recognition; private diagnostic filtering; transactional rollback on design-write failure; quota versus transient failure classification.

`npm run check:vercel` now includes this suite. These tests do not prove actual provider quality/availability/cost, Vercel timeout behavior, production R2 transport, or the complete manual room-labeling UX. Recognition still has no durable background-result recovery. The separate attempt limits below are implemented, but are not dollar-denominated spend limits; calibrate actual costs and provider-side controls before public sales.

## Separate request-cost protection

Defaults, per UTC day: `ANALYSIS_PROJECT_DAILY_LIMIT=5`, `ANALYSIS_USER_DAILY_LIMIT=10`, `ANALYSIS_PLATFORM_DAILY_LIMIT=100`. These conservative development defaults need owner review against pricing and real usage before sales. Zero in any scope pauses recognition; malformed/negative/out-of-range settings fail closed. Supported maxima are project 100, account 1,000, platform 10,000. Existing accepted attempts still count after lowering a limit.

After reading the private source, before calling the provider, one conditional SQL INSERT reserves an attempt against all three scopes. A named CHECK constraint rejects the entire insert if any scope is exhausted. Concurrent requests cannot all pass a stale in-memory count. A repeated reservation of the same attempt returns `created:false`, which does not authorize another model call. Database errors also prevent model calls.

No reservation is returned for failed extraction, provider rejection, unknown outcome, stale publication, archival or account deletion. These calls may still consume provider resources. New projects do not reset the account/platform allowance; deleting and re-registering the same email cannot reset the stable account's UTC-day allowance. Multiple different accounts remain a wider abuse risk; do not mistake this for complete bot protection.

HTTP 429 includes `Retry-After` until the next UTC midnight and a bilingual message allowing manual work. Provider billing quotas remain a different error category. A request count does not cap input pages/tokens, output/reasoning tokens, elapsed storage cost or actual currency spend. It also does not cover whole-home generation and edits, which have their own policy. Provider-level budgets and observed unit economics remain required.

The small receipt table stores a day-salted hash of account/project identifiers, random analysis ID and reservation time, not raw email, raw account/project ID or image contents. This is pseudonymous operational data, not a claim of irreversible anonymity. Today's receipts intentionally survive account deletion; the public privacy draft discloses these counters. Keep current and previous two UTC days; older rows are pruned on reservation attempts and by the authenticated generation cron even with paid generation disabled. Maintenance does not require the file store or an AI key. Actual cleanup cadence depends on deploying the configured cron and a healthy database and must be accepted before launch.

Integration coverage includes project/account/global caps, concurrent competition for the final platform slot, failed requests, invalid/zero settings, UTC rollover, same-attempt replay, account deletion/re-registration, unavailable usage storage, pseudonymous keys and authenticated maintenance without enabling paid generation. Migration: `drizzle/0019_tan_chat.sql`; the runtime schema matches the same table and indexes.

Error classification follows [official OpenAI error guidance](https://developers.openai.com/api/docs/guides/error-codes), which distinguishes temporary request throttling from credit/spend/usage failures that retries cannot resolve. No provider model or model-selection policy changed in this pass.
