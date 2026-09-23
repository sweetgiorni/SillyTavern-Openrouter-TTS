# 02: Model catalogue dropdown with per-model voices

**What to build:** The model field becomes a dropdown of OpenRouter speech models loaded from the public catalogue (no key needed), each showing its name and per-character price, with free models marked. Choosing a model fills the voice map with that model's `supported_voices`, and a summary line (voice count · price per 1K characters) sits under the dropdown. The TTS refresh button reloads both the models and the voices.

**Blocked by:** 01.

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] The client's `listSpeechModels` calls `GET /models?output_modalities=speech` without auth and returns `{ id, name, pricePerChar, isFree, voices | null }` sorted by id. `isFree` means a price of zero or an id ending in `:free`. Missing fields are tolerated.
- [x] The dropdown lists the models and the chosen model persists across reloads.
- [x] Changing the model clears and repopulates the voices. Existing voice-map entries are left untouched.
- [x] Refresh re-fetches the catalogue (cached in memory otherwise) and the voices.
- [x] A saved model that's no longer in the catalogue stays selected with a "not in catalogue" note.
- [x] If the catalogue fetch fails, the saved model still works (free-text fallback) and synthesis is not blocked.
- [x] The summary line shows the voice count and the price per 1K characters, or "free".
- [x] Client tests cover sorting, free detection, `null` voices, missing fields, and no auth header, using handwritten fixtures in the live response shape.

**Implementation note:** The client adds `listSpeechModels({ signal? })` and two pure helpers, `parseSpeechModels(json)` and `formatPricePer1kChars(model)`. An empty `supported_voices` array is normalised to `null`, like a missing one. The provider caches the catalogue in memory, applies a 15 s timeout to the catalogue fetch, and swaps the dropdown for a free-text model field when the fetch fails. For now the voice list is the catalogue voices plus the custom voices, deduplicated. Ticket 03 refines that merge and adds the `default` entry.
