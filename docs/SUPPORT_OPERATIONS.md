# Support receipts and purchase inquiries

Implemented locally, 2026-10-17. This is a saved request/status workflow, not live chat, a staffing commitment, merchant onboarding or automatic refund processing.

## Customer flow

The account panel shows a dedicated, bilingual support section with a labelled topic/description form. It requests 5–2,000 characters and warns against passwords, card details or identity documents. Clicking an order's refund-inquiry button now links that order and focuses the description; it **does not immediately send a request or initiate a refund**. The user can remove the order link and must deliberately submit the description. Existing description text is not replaced when selecting an order.

On confirmed submission, the form shows the ticket reference and inserts that ticket in recent history. Only then is the description cleared. A failed or uncertain response keeps the text and order context and explains how to refresh history or retry. Repeating the same canonical project/order/topic/trimmed text uses the same request key until confirmation. The browser session store contains a payload digest and request key, not the description itself; blocked storage falls back to mounted-component memory. Reloading does **not** restore the draft. Persistence/replay across remounts depends on session storage being available and the same text/context being entered again. Changed text is a new request.

Read failures retain already displayed tickets, provide explicit retry and do not claim old tickets were deleted. Reads have a 15-second timeout; writes have a 20-second timeout. A late history response begun before a successful submission cannot replace the freshly confirmed ticket. Current-language feedback is derived from status codes, not raw provider/server diagnostics. User messages and reference IDs are rendered verbatim, not translated or treated as HTML.

History displays the latest 20 account-owned requests, original descriptions on expansion, creation time, linked order and open/closed status. Older requests remain stored but there is no pagination in this release. “Closed” only means an operator marked the request closed, not that it was resolved to the customer's satisfaction or that money moved. Actual payment state remains in purchase history.

## Server and operator behavior

- `GET /api/support` is authenticated, read-only, `no-store`, account-scoped and bounded. It never returns other owners' tickets, raw request keys or extra account details. Legacy tickets without request metadata remain readable.
- `POST /api/support` requires a valid request key and one of the four known categories. It rejects invalid shapes or overlong text rather than silently truncating it. Project ownership, order ownership, matching order/project context and a non-deleted account are checked. Archived project context can still be used for purchase inquiries.
- A composite account/key receipt and the ticket are inserted in one transaction. Concurrent same-key attempts return the original ticket. Reusing a key for changed content/context returns 409. Failed ticket writes roll back the key; retries after lost responses do not create a duplicate.
- The per-account cap is 20 new requests per UTC day, checked within the transaction. Replays still work after the cap. This basic control is not full bot protection; account deletion/new-account creation can bypass account-scoped counting.
- Operations summaries append verified ticket/order references for staff. The existing admin-only close endpoint changes the status seen by the owner. It does not call Stripe, issue/refuse a refund, grant/revoke credits or send an email. There are no staff message replies or automated response promises in this release.
- Account deletion removes that account's ticket descriptions and request-key metadata, while preserving other accounts' tickets. Financial-order anonymization/retention remains separate. A transaction-time active-account check fences late ticket insertion after deletion.

## Verification and launch limits

`npm run test:support` covers validation, feedback localization, concurrent deduplication, immutable receipts, context ownership, transactional rollback, deletion fencing, UTC caps, owner isolation, legacy records and bounded response parsing. It is included in `check:vercel`. Native HTTP integration exercises authentication/origin rejection, submit/replay/conflict, another account's isolation, operator closure, unchanged orders and account-deletion cleanup.

Browser QA renders the real support component/CSS in an isolated Vite fixture with mocked responses and a thin Next link/navigation shim. It covers order linking without submission, text preservation after simulated save/response loss, history refresh without draft loss, retry with two POSTs/one ticket, history outage/recovery and English/Chinese feedback. The 390px container is not a true mobile viewport or device acceptance. Screenshots are ignored local artifacts under `work/support-preview-20261017/`.

Before selling, the owner must approve an actual support contact/staff workflow, response expectations, retention policy and how staff communicate outcomes. Hosted sessions/storage, keyboard/screen-reader testing in the complete account modal, real mobile behavior and real merchant payment/refund handling still need acceptance. No external support message, email, payment or refund was sent by these tests.
