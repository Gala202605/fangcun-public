# Account action recovery

Verified locally 2026-10-20. No real user account, project or purchase was deleted or modified by this verification.

## Reads and identity

The account panel now provides an explicit account-record refresh. Reads are uncached, bounded to 15 seconds and validated before replacing project/order lists. Invalid JSON, malformed rows and transient failures do not become empty history or clear saved credentials. Already displayed records remain available with an out-of-date warning; counts are marked unavailable instead of claiming zero. A sequence fence and abort controller stop obsolete or unmounted reads from publishing results.

The response account ID must match the account for which the panel was opened. Session loss or a different account clears the displayed balance and project/order lists, the selected support order and deletion confirmation, disables those actions and offers the original-account login link. A mismatched response is never adopted as the new signed-in identity.

Account entitlements now refresh with the records. The client validates the complete response (including strict boolean lifetime/admin flags and safe nonnegative integer ledger counters) before replacing any balance or history. Unknown initial balances show a dash, not the workspace's potentially old zero/default. A confirmed response updates the panel and, through an identity-guarded callback, the workspace account summary. A stable close callback avoids resetting modal focus merely because the parent receives a refreshed account. The panel is keyed by account ID at the workspace boundary.

Opening the panel, pressing Refresh account records, or returning focus/visibility to the open panel performs an uncached, 15-second-bounded check. The common focus/visibility event pair is coalesced; active reads/account actions do not trigger an overlapping automatic check. There is no periodic background polling, automatic payment retry or generation request. The received-at time is labelled Last checked, not a guarantee that no later ledger update occurred. A failed/malformed read preserves the last confirmed snapshot and explicitly marks the balance unverified. Abort and unmount/sequence fences prevent delayed results from updating closed/replaced panels or the parent.

Ledger counters remain unchanged: a full lifetime refund may leave `used > total`; the displayed available project count is clamped at zero without rewriting either counter. Project credits cover home projects, not image counts or generation actions. Neither a refreshed account summary nor a displayed lifetime flag grants access locally; project entitlements and all spending/ownership checks remain server-authoritative. The existing account endpoint assembles several reads, not a newly transactional cross-resource ledger snapshot. This release does not implement push updates, change allocation/refund policies or refresh every project entitlement from the account panel.

`GET /api/account` explicitly returns `Cache-Control: no-store`. Its existing account-touch/last-seen behavior is unchanged; it should not be described as a strictly database-non-mutating endpoint.

## Mutations and cache cleanup

- Archive, restore, account deletion and logout use a 20-second request limit and require the exact positive acknowledgement (`archived`, `restored`, `deleted` or `signedOut`). A 2xx response with invalid/missing confirmation is still an uncertain outcome.
- There is no automatic mutation retry. Network failures, timeouts, unknown outcomes and unmounted panels do not trigger another delete, archive, restore or logout request. Synchronous busy guards prevent immediate duplicate clicks, and all paths release busy state.
- Unknown project-change outcomes keep credentials and direct users to refresh records before deciding to retry. Confirmed archive/restore and a failed subsequent list refresh remain distinct: the UI does not turn confirmed success into a mutation-failure claim.
- Pending-order and running-generation deletion gates retain their dedicated messages. Unknown deletion advises checking account status, not repeatedly submitting deletion. The input must exactly match the current language's confirmation before the button is enabled.
- Deletion also requires the panel's `accountId` to match the authenticated server user. Missing/mismatched IDs return 409 `account_changed` before data deletion, preventing a stale tab from deleting another account after a session switch. This intentionally rejects older clients without the new confirmation field; reload before using the updated delete flow.
- Local credential cleanup is best-effort and happens only after a positive server acknowledgement. Archive removes only the matching project; invalid/unreadable cache data does not cause wholesale deletion of unrelated projects. Confirmed logout/deletion is not misreported as a server failure merely because local storage is blocked. Server authentication/ownership remains the security boundary even if cached tokens cannot be removed.
- Feedback is localized from structured action/error state, not raw server diagnostics. It remains visible in the scrollable panel and is dismissible. Disabled form controls are excluded from the focus loop; Shift+Tab and Tab wrap inside the modal.

Malformed/null account-deletion and restore JSON now returns a validation error rather than dereferencing null. Existing authorization, archive semantics, paid-order gates and generation gates remain intact. This does not turn the multi-step account-data deletion procedure into a newly transactional/recoverable deletion job or prove hosted storage deletion/backups.

## Verification and limits

`npm run test:account` validates response parsing/identity, acknowledgement requirements, no automatic retries, best-effort/scoped cache cleanup and safe bilingual feedback. It is included in `check:vercel`. Native HTTP integration verifies account identity mismatch refusal, owner-only archive/restore, positive acknowledgements, explicit uncached reads, malformed JSON, pending-order deletion refusal and confirmed fixture deletion. Recognition/local-edit deletion fixtures now supply their actual authenticated account IDs, preserving the existing deletion and usage-cap assertions rather than bypassing the new guard.

Browser QA uses the real account component/CSS in an isolated Vite fixture, with mock fetch responses and thin Next link/navigation shims. It covers initial read failure/manual recovery, archive save/response loss, manual readback into archived history, restore failure, confirmed restore with failed list refresh, visible/dismissible feedback, blocked local storage with navigation after confirmed simulated logout, and modal keyboard wrapping. A 390×844 browser viewport verifies the English account layout and feedback at a mobile breakpoint; it is not real-device, hosted-session or screen-reader acceptance. Local ignored screenshots: `work/account-preview-20261017/01-archive-uncertain-20261020.png` and `02-mobile-restored-stale-20261020.png`.

Actual Vercel sessions, real storage failures/deletion, native mobile browsers, full English/Chinese account journeys and assistive-technology acceptance still require hosted testing. No paid model, payment, refund or external support message was sent.

Additional balance verification on 2026-10-20:

- Account unit checks cover strict snapshot validation, rejection of partial/failed responses, owner mismatch, uncached reads, cancellation and refund-counter display without modifying the ledger.
- Native authenticated HTTP integration uses an isolated database and direct fixture ledger transitions (not Stripe): lifetime grant/replay shows 99 available project credits, creating another project shows 98, full reversal shows zero available and lifetime false while preserving used=2. Other-account history/balance remains isolated. No real payment/refund occurred.
- The real AccountPanel/CSS in a separate Vite fixture (thin Next link/navigation shims; fake fetch only) verifies pending initial balance, 99→98 manual refresh and parent propagation, offline/malformed response retention, coalesced focus/visibility recovery, identity-loss hiding and delayed old-response rejection after unmount/reopen. English/Chinese screenshots at 390×844 were saved and reopened in `work/account-balance-20261020/`; they are ignored local QA artifacts and not production assets. This is functional browser QA, not hosted or real-device acceptance.

The full `npm run check:vercel` passed after these changes, including 6 account unit tests, 19 native API integration tests, the other configured regressions and the native Next production build. The retained Vinext `npm run build` also passed. The balance fixture server/tab were stopped and the browser viewport override reset after verification.
