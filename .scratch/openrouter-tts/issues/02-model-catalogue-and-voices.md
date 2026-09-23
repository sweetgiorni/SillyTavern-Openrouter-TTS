# 02: Model catalogue dropdown with per-model voices

**What to build:** The model field becomes a dropdown of OpenRouter speech models loaded from the public catalogue (no key needed), each showing its name and per-character price, with free models marked. Choosing a model fills the voice map with that model's `supported_voices`, and a summary line (voice count · price per 1K characters) sits under the dropdown. The TTS refresh button reloads both the models and the voices.

**Blocked by:** 01.

**Status:** ready-for-agent

- [ ] The client's `listSpeechModels` calls `GET /models?output_modalities=speech` without auth and returns `{ id, name, pricePerChar, isFree, voices | null }` sorted by id. `isFree` means a price of zero or an id ending in `:free`. Missing fields are tolerated.
- [ ] The dropdown lists the models and the chosen model persists across reloads.
- [ ] Changing the model clears and repopulates the voices. Existing voice-map entries are left untouched.
- [ ] Refresh re-fetches the catalogue (cached in memory otherwise) and the voices.
- [ ] A saved model that's no longer in the catalogue stays selected with a "not in catalogue" note.
- [ ] If the catalogue fetch fails, the saved model still works (free-text fallback) and synthesis is not blocked.
- [ ] The summary line shows the voice count and the price per 1K characters, or "free".
- [ ] Client tests cover sorting, free detection, `null` voices, missing fields, and no auth header, using handwritten fixtures in the live response shape.
