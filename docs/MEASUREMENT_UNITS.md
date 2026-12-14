# Workspace measurement units

Updated 2026-10-17. A workspace UI feature, not an assertion that every international home type or building practice is supported.

## Contract

Storage, API payloads, spatial validation, geometry locks, model inputs and 3D coordinates retain the existing metric contract: m² for floor area, m for home dimensions, mm for plan calibration, products and openings. No schema migration is needed.

The workspace offers Metric / Imperial independently of language and payment currency. Imperial uses square feet, decimal feet for home dimensions and total-plan calibration, and inches for product/opening dimensions. Explicit feet/inches notation and common proper inch fractions are accepted, including `8′ 6½″` and `36 1/2 in`. Explicit metric suffixes are accepted too. Comma-grouped thousands are accepted; ambiguous decimal commas, negative values, unknown suffixes, malformed fractions and out-of-range values are rejected rather than partially parsed.

The setting is a browser preference, not a project mutation or cross-device account preference. An unavailable browser store falls back to a session preference. Merely switching units, focusing/blurring an unchanged field, or submitting an untouched converted field does not round-trip the displayed approximation back into storage. Explicit edits convert once into the metric contract. Summaries are rounded display values, not survey-accurate measurements.

Covered UI: project area/height/width; plan-width/depth calibration; room size summaries; overall scene summary; product creation/edit dimensions, summaries and pin labels; opening width/sill fields and opening summaries. Room outline positions are percentages, and rotation is degrees, so they do not change with length units. FormData retains canonical metric field names and values. An invalid measurement draft blocks a unit change and stays available for correction. Form reset clears local product measurements correctly.

Shared-report summary and product dimensions now use the same browser preference via localized client presentation components; report interface text itself is rendered in its requested server language. The preference is viewer-local, not encoded into the public URL, and server HTML starts with metric values before hydration. Unknown/invalid dimensions show “Not confirmed” rather than a unit attached to an empty value. Existing arbitrary model-generated prose retains its original dimensions. Real printed PDF/pagination and mobile visual acceptance, broader international room assumptions, fully localized dynamic/model copy and legal/merchant acceptance remain outstanding.

## Current verification

`npm run test:measurements` covers conversions, explicit suffixes, foot/inch notation, fractions, bounds, invalid inputs and display-only formatting. `check:vercel` includes this suite.

Functional browser checks used the real native development UI and a separate database/file directory at `work/overseas-units-20261017/data`; no customer data was edited. A synthetic four-room fixture and the app's own public image exercised forms; this is not a real-house quality audit.

- Switching metric/imperial and focusing/blurring without typing left area `89`, height `2.75`, width `3.80` **and the project's updated timestamp** unchanged in SQLite.
- Entering `8′ 6½″` in the height field saved `2.6035` metres.
- Entering a 36-inch window width with zero sill saved `widthMm:914.4`, `sillHeightMm:0`. This also corrected the prior zero-to-900-mm fallback and post-await form-reset bug.
- Uploading a test product with 36 × 24 × 36 inches saved 914.4 × 609.6 × 914.4 mm via the actual local private-upload flow; the product form reset to empty afterward.
- Calibrating the total plan to 30 × 26 feet saved 9144 × 7924.8 mm and updated the displayed room/scene scale.
- `8ft 12in` remained an invalid draft and blocked switching to Metric; the selected system remained Imperial until correction.
- Browser reload and switching to Chinese preserved the Imperial preference; the Chinese unit selector could switch back to Metric. A 390 × 844 viewport reflowed the project measurement fields without horizontal overflow.

Local screenshots: `work/overseas-units-20261017/02-mobile-imperial.png`. The first desktop shot contains an intermediate validation notice and is not the final accepted state. These are ignored local verification artifacts, not deployed marketing assets. No real email, paid model request, Stripe transaction or deployment was performed.
