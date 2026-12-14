# Studios and shared living spaces

Updated 2026-10-17. Implemented locally; real recognition/render quality is not yet accepted.

## Model and behavior

`lib/room-program.ts` declares stable room kinds: `studio` (living + sleeping), `studio_kitchen` (living + sleeping + visible kitchen), `living_kitchen`, and `living_dining_kitchen`. Each is one physical `RoomZone`. Language-independent kind values are saved in the existing schema; no extra polygons or schema migration are needed.

Coverage still requires living, cooking, bathroom and sleeping **functions**, but not four independent rooms. A studio with kitchenette plus a bathroom can cover a home in two physical rooms. A studio without a kitchenette still needs evidence of a kitchen elsewhere; its name cannot silently supply that missing function. This is not a partial-room renovation mode or support for homes with externally shared facilities, multiple floors or every international dwelling type.

Manual add/edit selectors expose the new kinds. Recognition instructions explicitly allow shared physical spaces, disallow invented missing functions, and request English user-facing names/notes when the English UI sends its locale header. This verifies the request contract, not the model's real recognition rate. Existing models remain unchanged.

Room labels now allow 64 characters instead of 20, with suffix-preserving deduplication so longer English labels remain meaningful and unique.

## Geometry and generation

- Furniture hints for multiple uses occupy provisional subareas, but those subareas never become graph rooms or walls. Source geometry remains authoritative. Hints outside a subarea or the real room are omitted; adult bed hints do not shrink below 0.9 × 1.9 m to force a fit. This does not certify a complete feasible furniture layout; omitted hints and actual circulation still need owner review.
- Standard/fallback generation share one camera policy. A studio-with-kitchenette fixture gets six views across two physical IDs: three shared-space views, cooking, sleeping and bathroom. Only a physically separate dining room adds a dining-room view.
- Shared views use different sampled positions within representative source polygons. This is not a guarantee of a valid unobstructed camera for every irregular outline or rendered output. Real imagery, occlusions and quality gates must be accepted separately.
- All views for a shared room retain its one ID and use the existing same-room anchor/checkpoint path. Generation, scene-manifest and fidelity prompts explicitly preserve the shared outline and forbid invented separating walls/doors. Source-confirmed dimensions replace assumptions about typical Chinese commodity housing.
- Shared-room lock fingerprints include a program version, so locks created under earlier unsupported semantics require confirmation. Ordinary-room fingerprints remain compatible. The daily attempt/output limits, credit reservation and quality thresholds are not relaxed.

This adapts the [official OpenAI structured spatial-planning example](https://developers.openai.com/cookbook/examples/multimodal/grounded_spatial_reasoning_layouts): semantics and numeric geometry are explicit inputs, and structured validity remains distinct from a plausible-looking render. It is our residential implementation, not an OpenAI certification or a model upgrade.

## Verification and outstanding work

`npm run test:shared-rooms` covers functional coverage/missing uses, no invented walls, role-specific hints, bed-size safeguards, representative camera positions/counts, frozen/fallback target agreement, prompt preservation constraints, localization and lock compatibility.

The real-auth/SQLite/private-file integration suite now freezes and queues a two-room studio through actual route handlers, then checks the saved native state has six targets and only two room IDs. The queue test sends no provider request. English recognition tests use a fake model response and inspect language/shared-space instructions plus preservation of longer names.

A real development browser run on the isolated local fixture showed two labeled spaces, the new kind selectors, and “Your rooms are ready” with Continue enabled. Local screenshot `work/overseas-shared-20261017/01-studio-covered.png` uses a synthetic plan fixture, not a real-house design-quality sample. No customer data or paid provider was used.

Remaining: real model recognition/render/audit acceptance on representative small/irregular studios and open-plan homes; feasible function layouts and unobstructed camera checks; broader dwelling scopes; remaining Chinese dynamic/model-generated text; public report localization and full paid-flow acceptance. Deployment, domain, merchant onboarding and owner authorization are still outstanding.
