# Studio entry review — 2026-10-17

Scope: entering the English studio, first-upload guidance, editing project details, switching to Chinese, and unauthenticated recovery. This is a bounded review, not acceptance of the complete paid design journey.

The Product Design screenshot-first review retained the existing cream/green design, typography, collapsible instructions and responsive step selector. No new visual system or routes were introduced.

## Evidence and steps

Current-run screenshots are saved locally under `work/overseas-ux-20261017/` (ignored, not uploaded or published). Each saved image was opened and inspected. Normal viewport screenshots intentionally show only the current portion of the page, not the whole workflow.

1. **Desktop studio entry — needs clearer prioritization.** `01-desktop-entry.png`: upload is visible, but the next task prematurely asks to check rooms. The existing editor is visually coherent, though the empty room editor and four mandatory room types create competing demands. Fixed the top task; room-type assumptions remain to be reviewed for studio/open-plan homes.
2. **Mobile studio entry — usable, excessive initial instructions.** `02-mobile-entry.png`: 390 × 844 reflows without horizontal clipping; future tools are disabled. The same premature task and blanket save promise are visible. `03-mobile-improved.png` verifies the new upload-first task and accurate save guidance. Important controls and details further down the page still require scrolling; this does not prove a complete mobile journey.
3. **Edit and save — state feedback corrected.** `04-unsaved-mobile.png`: changing the project name displays “Unsaved changes” while the field is focused. On blur the live status became “Working…”, then “Saved” after the successful PATCH. A snapshot state, not a render-time ref read, tracks the server-confirmed version. The project metadata and requirements retain their existing save triggers; this is not continuous saving of every keystroke.
4. **Chinese switch — verified.** `05-chinese-entry.png`: the saved test project survives the switch; new guidance and saved status appear in Chinese. An initial attempt while an on-blur save was active correctly blocked navigation, but requiring a second click is friction to improve later.
5. **Unauthenticated entry — recovery verified.** `06-sign-in-recovery.png`: with the actual email-auth mode enabled and no session, `/api/account` returned 401. The studio shows an explanatory heading, account-recovery guidance, a localized sign-in link and home link. The sign-in link reached the actual login page. No email was sent. Non-authentication retry UI is implemented but not fault-injected visually in this run.

## Functional correction

Previously every project-restoration failure removed its local credential and could create an empty replacement project. Now only HTTP 404 removes the missing-project credential. Network, server and session failures retain it. Request errors carry their HTTP status; session failures offer sign-in. The source-regression check covers the 404-only boundary, but is not a network fault-injection E2E test.

## Accessibility and verification limits

- Entry loading uses `aria-busy` and a status region; entry errors use an alert and real links/buttons. Save state uses a status region.
- Screenshots verify visible hierarchy/reflow, not screen-reader behavior, complete keyboard reachability, measured contrast or WCAG compliance.
- Signed-in editing used the existing development-only Sites fallback in an isolated local SQLite/file directory. Public production still uses email identity and rejects the development identity boundary. No real customer project was edited.
- Email-auth 401 recovery used the actual runtime, not a mocked screenshot. Email delivery, real session sign-in, payment, private R2 transport and paid model output were not exercised.
- Remaining work includes full furnished/room-confirmation/generation/result journeys, international home-type and measurement expectations, upload/recognition recovery, save-on-blur/language-switch friction, and actual provider acceptance after owner authorization.

No deployment, DNS change, account registration, merchant application, real charge/refund or paid model call was performed.
