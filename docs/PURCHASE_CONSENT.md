# Purchase policy confirmation

Implemented locally on 2026-10-17. Real sales remain disabled until merchant, policy and hosted acceptance requirements are met.

## Customer flow

For a signed-in project with available purchases, the plan section shows a separate purchase-confirmation card. Terms, refund policy and AI/building-safety links open in another tab so the project is not replaced. The checkbox starts unchecked, is scoped to the project and displayed language, and is not stored in browser storage. Returning to the same previously confirmed project/language within that mounted component can retain that confirmation. A new mount requires confirmation again. Unchecking disables checkout. The nearby notice distinguishes confirmation from payment and AI concepts from construction drawings.

The homepage without a project still offers the upload-first entry; closed purchases do not ask for an unusable confirmation. No privacy/marketing consent or waiver of statutory consumer rights is inferred from the checkbox.

## Server and order integrity

- The public orders route requires `consent: { accepted: true, version: CHECKOUT_POLICY_VERSION }`. Missing, false, string-valued or stale confirmation is rejected with HTTP 428 before checkout/order creation. Authentication and input checks still apply first. Malformed/null JSON is rejected without a server error.
- Both checkout services enforce the same confirmation check, not just the UI. A new order and its `checkout_consents` receipt are written in the same database transaction. A receipt failure prevents the provider Checkout request and rolls back the order/locks.
- Receipts contain only order ID, policy-bundle version, displayed language and server acceptance timestamp. They do not add names, email, IP address or browser fingerprints. The record is the client's explicit confirmation assertion; it cannot prove somebody actually read the documents.
- Retries, including response-loss recovery or another tab resuming an existing checkout, never overwrite the initial receipt. Price, language and provider idempotency snapshots retain their existing behavior. Old orders are not backfilled with invented historical acceptance.
- The receipt remains associated with the existing financial order after account anonymization; it adds no independent direct user identifier. Final financial-record retention policy still requires operator approval.
- A stale browser receives a localized reload/review instruction and the checkbox is cleared. This response creates no new checkout, but does not claim earlier uncertain purchases have been cancelled. The request key is retained for safe recovery.

## Version discipline and remaining acceptance

`lib/checkout-consent.ts` defines the shared bundle version shown on policy pages and recorded for purchases. Bump it whenever linked policies **or translations** change. Preserve the corresponding source/release in Git; this receipt table does not archive document text. Existing document dates remain dates of their content updates, not merchant approval dates.

The 2026-10-20 navigation/help release conservatively advanced the bundle to `2026-10-20.1` while preserving policy body wording and content-update dates. It does not rewrite older receipts or approve the generic policies for sales. See [policy reading](POLICY_READING.md).

Generic policies still need the real operator identity, contact, jurisdiction-appropriate review, accurate refund/delivery terms and a merchant-approved published release. Do not treat the checkbox as legal certification, a guarantee of enforceability or a substitute for Stripe merchant acceptance.

Local payment tests cover invalid/stale confirmation, receipt rollback, immutable retries and a simulated lost provider response. Real HTTP integration covers the 428 gate with actual authentication and confirms disabled sales cannot create an order. Browser checks use the actual purchase component/CSS in an isolated Vite fixture with mocked prices/responses and thin Next navigation/link shims: English/Chinese, unchecked/checked buttons, language scoping and stale-policy recovery. The 390px **container** screenshot is not a real mobile viewport/device or hosted checkout acceptance. No real merchant agreement or payment was submitted.

Local visual artifacts (ignored by Git): `work/consent-preview-20261017/01-english-confirmation.png` and `02-chinese-narrow.png`. End-to-end hosted keyboard/screen-reader, real mobile, policy navigation/return and actual merchant sandbox checkout remain required.
