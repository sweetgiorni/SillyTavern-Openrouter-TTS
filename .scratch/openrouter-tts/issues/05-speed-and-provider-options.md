# 05: Speed and provider options

**What to build:** A speed setting (0.25–4, default 1) with a note that some providers ignore it (e.g. MAI-Voice-2 accepts only 0.5–2.0). An advanced "provider options" JSON field is passed as the request's `provider` object, e.g. `{ "options": { "openai": { "instructions": "Speak warmly" } } }`.

**Blocked by:** 01.

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] The speed setting persists and is clamped to 0.25–4. `speed` is sent only when it isn't 1.
- [x] The provider options field is parsed on change. Invalid JSON or a non-object value marks the field invalid inline and is left out of requests.
- [x] Valid options are sent unchanged as `provider`. Empty means the field is omitted.
- [x] Client tests cover speed included/omitted and provider options passthrough/omission.
