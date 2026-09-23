# 03: Custom voices, models without voices, and preview language

**What to build:** A "custom voices" field (comma-separated) adds voice IDs the catalogue omits. Models that report no voices (e.g. Fish Audio) tell the user to enter one there. A best-effort "default" entry that sends no `voice` field is also offered, flagged as possibly failing, since OpenRouter treats `voice` as required unless the provider documents a default. Voice previews use a language guessed from the voice ID.

**Blocked by:** 02.

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] Custom voices are merged with the model's voices and deduplicated, and the merged list persists.
- [x] For a model with no voices, the settings show a hint to add custom voices. The voice list holds the custom voices plus the `default` entry, and `default` omits `voice` from the request.
- [x] The client's `guessLanguage(voiceId)` handles `en-US-Harper:MAI-Voice-2`, `aura-2-agathe-fr`, `English_radiant_girl`, `af_bella` and `Zephyr`, falling back to `en-US` (a key getPreviewString knows, rather than bare `en`).
- [x] Preview uses SillyTavern's preview string for the guessed language.
- [x] Client tests cover `guessLanguage` on the cases above.

**User feedback (2026-09-23, after 02):** the comma-separated "Voices" field was confusing. It holds only the custom voices (defaulting to five Kokoro voices) and doesn't change when the model changes, although the voice map does. This ticket should:
- [x] Rename it to "Custom voices" and add help text saying these are *added to* the selected model's voices.
- [x] Default it to empty. Kokoro's voices come from the catalogue now, so the five default Kokoro voices no longer leak into every model's list.
- [x] Show the selected model's catalogue voices read-only (e.g. a collapsed list or a count with a tooltip under the summary line), so it's clear where the voice map entries come from.
- [x] Migrate existing settings: if `customVoices` still equals the old Kokoro default string, clear it on load.
