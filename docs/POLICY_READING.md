# Policy reading and navigation

Implemented and audited locally on 2026-10-20, using the Product Design audit workflow and the actual native Next pages. Existing policy body wording, translations and their content-update dates were preserved. This is a navigation/rendering release, not legal or merchant approval.

## What changed

- Each of the four policy routes has its own localized browser/social title, description and English/Chinese canonical/alternate links. The generic English `Policies | Fangcun` title no longer hides which document a new tab contains.
- Related policies are accessible at the top with an explicit current-page indication. They wrap to two columns at the verified mobile breakpoint rather than requiring a scroll to the footer.
- A native collapsed table of contents offers optional section navigation without requiring client JavaScript. Stable section IDs are shared between languages. Anchor targets are focusable and have visible keyboard focus/scroll margins.
- A visible Find support link leads to an instruction card. It accurately distinguishes paid-order refund inquiries from other order questions, links to the existing studio and asks users to sign in with the original account. It does not claim to send a request or approve a refund.
- Body/interface text is now rendered directly in the request locale, following the existing shared-report pattern. Baseline raw HTML already contained English visible body text; this work must **not** be described as fixing an observed initial-Chinese flash. Serialized source-language RSC strings were not evidence of visible Chinese content.
- Document lookup now checks own keys. The previously observed `/en/legal/constructor` 500 becomes a normal unknown-document 404 rather than attempting to render an inherited JavaScript object property.

The purchase-policy bundle version is `2026-10-20.1`, conservatively advanced for the navigation/help release. Old order receipts are not rewritten or backfilled. Existing stale-client confirmation behavior applies. No refund terms, entitlement rules, statutory rights, legal jurisdiction, operator identity or merchant status were invented or approved.

## Numbered flow and evidence

1. **Read the English refund policy — healthy locally.** Initial English heading/body already worked. Actual desktop 1280×720 and mobile 390×844 screenshots confirmed readable reflow. Top policy navigation is now visible, while the established serif/palette/body spacing remains.
2. **Switch document or jump to a clause — improved and verified locally.** Clicking terms/refund preserves language and changes the document title. Keyboard Enter on a contents link changes the hash and moves focus to the matching section. Switching to Chinese preserves the section hash and shows the original Chinese clause text.
3. **Find support — instruction/navigation verified, signed-in outcome not accepted.** The help anchor shows a short numbered route to account support and a studio link. That link reaches `/en/studio`; in this deliberately unauthenticated environment it correctly reaches the sign-in-required screen. No email was sent and no authenticated ticket or refund was submitted in this audit.

All accepted screenshots were captured, saved and reopened in this run. The local full screenshot report is `work/legal-audit-20261020/report.md`; images are ignored local QA artifacts, not production assets. Baseline screenshots 01–03 and final screenshots 04–09 are not interchangeable. The audit found no reason to replace the product's visual system or rewrite policy substance.

## Automated verification and limits

Native HTTP integration checks all four documents in both languages: real first-response headings and English paragraphs, document-specific titles, canonical/current-page links, section/support anchors, locale preservation despite conflicting cookies/forged locale headers, the active bundle version and unknown-slug 404s. This supplements screenshots; screenshots alone do not prove SSR, authorization or semantics.

Verification completed in this pass: `npm run check:vercel` passed (including type checking, lint, unit suites, analysis/local-edit/native HTTP integration and the native production build); the native API suite reports 18 passing tests. The retained Vinext `npm run build` also passed. These are local checks with isolated/fake-provider integration fixtures, not hosted-service acceptance.

Keyboard anchor/focus behavior and one mobile browser viewport were observed, not full assistive-technology compliance. Screen readers, real devices, hosted language/navigation, actual sender delivery, operator contact/staffing and jurisdiction-appropriate policy/merchant review remain unaccepted. The original early policy drafts still need final actual business information before selling. No new deployment, domain, checkout, paid model call or real user-data deletion occurred.
