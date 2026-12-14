# Generation language — request, checkpoint and review notes

Updated 2026-10-17. Implemented and tested locally with fake provider responses; real output-language quality is not yet accepted.

## Contract

The studio sends `x-fangcun-locale` when requesting whole-home generation. Only exact `en` selects English; all other/missing values select Chinese for backwards compatibility. This is presentation configuration, not identity or authorization.

Native jobs persist `outputLocale` in their initial durable state and generated blueprint. Restored manifest/audit steps read the saved value, not the worker's environment or a later browser preference. Legacy jobs retain the same setting in their initial blueprint metadata and carry it into the completed blueprint. Old jobs without the field continue with Chinese defaults. No schema migration or rewrite of old jobs is needed.

The existing manifest, fidelity-audit and same-room consistency-audit requests use explicit language instructions. Model defaults remain `gpt-5.4` for these text/vision calls and `gpt-image-2` for images. JSON keys, room IDs, user names, stable furniture identifiers, metric geometry, score thresholds, boolean decisions, retry ceilings and credit policies are unchanged. No translation call or language-only retry has been added. Static internal structural constraints/fallback manifests can still contain Chinese; this is not a promise that every stored prompt or artifact is English.

The implementation follows the official OpenAI [instruction-priority guidance](https://developers.openai.com/api/docs/guides/prompt-engineering) and keeps output-schema validation distinct from semantic quality, as noted in [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses). Language instructions do not prove that real model responses will follow them; evaluate representative outputs before selling.

## Display and compatibility

Saved view reviews include the requested `outputLocale` as application metadata, not a model-attested language detection. Review notes render verbatim so translation fragments do not rewrite user-supplied names. When the selected UI language differs from that metadata, or old records have no language metadata, a note explains that historical reviews remain in their original language. Changing the interface does not rerun or translate a paid review.

This does not translate all legacy records, provider failures, technical manifests, edit instructions or exported documents. It does not introduce automatic language detection or guarantee that names in another script make a review invalid. These cases must not silently trigger additional paid calls or weaken quality checks.

## Verification

- Tests inspect exact language instructions, unchanged pinned model/store/schema settings, preservation of names/IDs and fail-closed localized parser fallbacks.
- The actual native executor is exercised with fake database/files/model responses through restored manifest and both audit paths. The saved locale and review metadata survive these steps; no external request is sent.
- The authenticated SQLite generation-route integration test queues an English two-room studio and verifies its persisted native state contains `outputLocale=en` without a provider call.
- Real hosted model language/recognition/render quality, historical-content UX and full bilingual paid-flow acceptance remain outstanding.
