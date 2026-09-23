# 01: Tracer bullet — speak one message through OpenRouter

**What to build:** A user installs the extension from its Git URL, picks **OpenRouter** in SillyTavern's TTS provider dropdown, pastes an OpenRouter API key, types a voice ID into the voice map, and hears narration and voice previews played as MP3. At this stage the model is a plain text field defaulting to `hexgrad/kokoro-82m`. This ticket also sets up the OpenRouter client module (the project's single test seam, with no SillyTavern, jQuery or DOM imports and an injected `fetch`) and the test harness. See SPEC.md → Implementation Decisions.

**Blocked by:** None (can start immediately).

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] The manifest registers the extension ("OpenRouter TTS", `hooks.activate` → `init`, loads after the built-in TTS extension).
- [x] `init` registers the `OpenRouter` provider on `APP_READY`. A duplicate registration (hot reload) is caught and logged, not thrown.
- [x] Settings panel: an API key field (password style) with a visible note that the key is stored in plain text in SillyTavern settings, and a model text field. Edits save immediately.
- [x] `loadSettings` merges saved values over a copy of the defaults. Unknown keys are dropped with `console.warn`, never thrown.
- [x] The client's `synthesize` sends `POST /audio/speech` with Bearer auth, `HTTP-Referer`/`X-Title`, `model`, `input`, `voice` (only when given) and `response_format: "mp3"`, and returns the `Response` on 2xx.
- [x] A non-2xx response throws an `OpenRouterError` carrying `status` and OpenRouter's `error.message` (falling back to the response text). The provider shows it in a toast.
- [x] A missing API key gives a clear toast before any request is sent.
- [x] Narration and the preview button both play audio in SillyTavern.
- [x] `npm test` runs `node:test` suites with no runtime dependencies. The client tests cover the request shape, optional-field omission, `Response` passthrough and error parsing.

**Implementation note:** SillyTavern's voice map is a dropdown filled from the provider, so there's nowhere to type a voice ID. This slice adds a comma-separated "Voices" setting (`customVoices`, defaulting to five Kokoro voices) that fills the dropdown. Ticket 03 turns it into the "custom voices" field and merges it with the catalogue voices.
