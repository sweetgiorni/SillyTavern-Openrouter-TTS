# Spec: SillyTavern OpenRouter TTS extension

Labels: `ready-for-agent`

## Problem Statement

I use SillyTavern and I already pay for OpenRouter. OpenRouter now serves many speech models (Gemini TTS, MiniMax Speech, Deepgram Aura, Kokoro, Orpheus, Voxtral, Grok Voice, MAI-Voice and more) through one OpenAI-compatible `POST /api/v1/audio/speech` endpoint. SillyTavern's built-in TTS extension has no OpenRouter provider. The closest option, the built-in "OpenAI Compatible" provider, makes me type the model ID and a comma-separated voice list by hand. It can't discover which models speak, which voices each model has, or which audio output formats each model returns, and it shares one secret slot with any other OpenAI-compatible TTS server I use. The third-party Voicebox TTS extension (willasaywhat/SillyTavern-Voicebox-TTS) shows how a drop-in provider for the built-in TTS extension should feel. I want the same for OpenRouter.

## Solution

A standalone third-party SillyTavern extension, installable from its Git URL, that registers an **OpenRouter** provider with SillyTavern's built-in TTS extension. In the TTS settings I pick "OpenRouter", paste my OpenRouter API key, choose a speech model from a dropdown filled from OpenRouter's live model catalogue, and the voice map fills with that model's voices. A plain dropdown lets me pick the output format (mp3, wav, pcm, opus, aac, flac). Support varies by model and OpenRouter doesn't publish it, so if I pick one the model doesn't support, OpenRouter's 400 error shows up in a toast and I pick another. Every format, including headerless PCM, plays in the browser. Narration, per-character voice mapping and voice preview then work like any other TTS provider. The browser talks to OpenRouter directly (OpenRouter's CORS allows any origin), so the extension needs no server plugin and no changes to SillyTavern.

## User Stories

1. As a SillyTavern user, I want to install the extension from its GitHub URL through Extensions → Install extension, so that I don't have to copy files by hand.
2. As a SillyTavern user, I want "OpenRouter" to appear in the TTS extension's provider dropdown, so that I can choose it like any built-in provider.
3. As a SillyTavern user, I want the provider to register only after the app is ready, so that it never races the TTS extension's own startup.
4. As a SillyTavern user, I want a hot reload or double activation to skip re-registration and log a warning instead of breaking, so that reloading extensions is harmless.
5. As an OpenRouter customer, I want a password-style field for my OpenRouter API key, so that I can authenticate TTS requests.
6. As an OpenRouter customer, I want the settings to warn that the key is stored in plain text in my SillyTavern settings, so that I understand the trade-off.
7. As an OpenRouter customer, I want a model dropdown with only speech-output models, so that I can't pick a chat model by mistake.
8. As an OpenRouter customer, I want each model in the dropdown to show its name and per-character price, so that I can choose a model with cost in mind.
9. As an OpenRouter customer, I want free models (e.g. `:free` variants) to be clearly marked, so that I can try TTS without spending credits.
10. As an OpenRouter customer, I want the model list to load even before I enter a key, so that I can browse models first (the models catalogue is public).
11. As an OpenRouter customer, I want my chosen model saved and restored across reloads, so that I don't pick it again every session.
12. As an OpenRouter customer, I want a saved model that OpenRouter has since removed to stay selected, with a visible "not in catalogue" note, so that my config isn't silently changed.
13. As a SillyTavern user, I want the voice list to hold the selected model's `supported_voices` from OpenRouter, so that I can assign real voices to characters.
14. As a SillyTavern user, I want the voice list to refresh when I change the model, so that the voice map shows voices the new model accepts.
15. As a SillyTavern user, I want the TTS refresh button to reload both the model catalogue and the voice list, so that newly added models and voices show up.
16. As a SillyTavern user, I want a "custom voices" field (comma-separated) added to the voice list, so that I can use voice IDs that OpenRouter's metadata omits.
17. As a SillyTavern user using a model that reports no voices (e.g. Fish Audio), I want to be told the model reports no voices and to enter one in "custom voices", with a "default" entry that sends no `voice` field offered only as a best-effort fallback (OpenRouter treats `voice` as required unless the provider documents a default), so that I understand why a request might fail.
18. As a SillyTavern user, I want to assign different voices to different characters through the standard voice map, so that each character sounds distinct.
19. As a SillyTavern user, I want to preview a voice with the standard preview button, so that I can hear it before assigning it.
20. As a SillyTavern user, I want the preview text to use a language guessed from the voice ID where one is present (e.g. `en-US-…`, `…-fr`, `es_…`), falling back to English, so that previews sound natural.
21. As a SillyTavern user, I want a speed setting (default 1.0), so that I can make narration faster or slower on models that support it.
22. As a SillyTavern user, I want the settings to say that some providers ignore speed, so that I'm not confused when it has no effect.
23. As a SillyTavern user, I want a response format dropdown with mp3, wav, pcm, opus, aac and flac (default mp3), so that I can choose the output format a model works best with.
24. As a SillyTavern user, I want a format error (400) to name the format I chose and suggest trying another one, such as mp3, so that I can fix it without guessing.
25. As a SillyTavern user, I want PCM output to play in the browser, so that I can use models or providers where PCM is the only or best format.
26. As a SillyTavern user, I want a PCM sample-rate setting (default 24000 Hz) used whenever the response doesn't state a rate, so that PCM plays at the right pitch and speed.
27. As a SillyTavern user, I want a clear message when my browser can't play a returned format (e.g. AAC or Opus in some browsers), so that I know to pick another format.
28. As a SillyTavern user, I want a one-line summary under the model dropdown (voice count · price per 1K characters), so that I can compare models at a glance.
29. As a power user, I want an optional "provider options" JSON field sent as the request's `provider` object, so that I can pass things like OpenAI `instructions` or Azure `style`/`styledegree`.
30. As a power user, I want invalid JSON in that field flagged inline and left out of requests, so that a typo doesn't break narration.
31. As a SillyTavern user, I want a clear toast when my key is missing, so that I know why nothing plays.
32. As a SillyTavern user, I want OpenRouter's JSON error message (e.g. insufficient credits, invalid key, unknown voice, rate limit) shown in a toast, so that I can fix the actual problem.
33. As a SillyTavern user, I want requests to time out after a sensible limit, so that a stuck request doesn't hang the TTS queue forever.
34. As a SillyTavern user, I want requests to carry SillyTavern-style attribution headers (`HTTP-Referer`, `X-Title`), so that usage shows up sensibly in my OpenRouter activity log.
35. As a SillyTavern user, I want settings edits to save immediately, so that nothing is lost on reload.
36. As a SillyTavern user, I want unknown or stale keys in saved provider settings dropped with a warning instead of throwing, so that an upgrade that renames a setting doesn't brick the provider.
37. As a SillyTavern user, I want the settings panel to match SillyTavern's look (text_pole inputs, labels, muted help text) in light and dark themes, so that it feels native.
38. As a SillyTavern user, I want the README to cover install, setup, key storage, pricing and troubleshooting, so that I can fix common problems myself.
39. As a maintainer, I want all OpenRouter HTTP handling in one client module with no SillyTavern imports, so that API changes are fixed in one place and are testable.
40. As a maintainer, I want the extension to auto-update from its repo, so that users get fixes without reinstalling.

## Implementation Decisions

**Shape (mirrors the Voicebox extension):** a manifest, an entry module, a provider module, a stylesheet, and one new module, the OpenRouter client.

- **Manifest:** display name "OpenRouter TTS", `hooks.activate` → `init`, `auto_update: true`, loading order after the built-in TTS extension.
- **Entry module:** `init()` waits for `APP_READY` (an auto-fire event) with `eventSource.once`, then calls `registerTtsProvider('OpenRouter', OpenRouterTtsProvider)`. A registration error from a duplicate name is caught and logged.
- **OpenRouter client module (the one test seam):** a plain ES module with no SillyTavern, jQuery or DOM imports. It is built with an injected `fetch` (defaults to `globalThis.fetch`), a base URL (default `https://openrouter.ai/api/v1`) and a timeout. Interface:
  - `listSpeechModels()` → `GET /models?output_modalities=speech`. Returns a sorted list of `{ id, name, pricePerChar, isFree, voices: string[] | null }`. `voices` comes from the model's `supported_voices`, and `null` means none are reported. Price comes from `pricing.prompt`. `isFree` means a price of zero or an id ending in `:free`. No auth header is needed, because the catalogue is public.
  - `synthesize({ apiKey, model, input, format, voice?, speed?, providerOptions?, pcmSampleRate? })` → `POST /audio/speech` with `Authorization: Bearer`, `Content-Type: application/json`, `HTTP-Referer` and `X-Title`. The body has `model`, `input`, `response_format: format` (always sent, because OpenRouter defaults to `pcm`), `speed` only when it isn't 1, `voice` only when one is given, and `provider` only when valid options are given. On 2xx it returns a `Response` that an `<audio>` element can play, because the TTS extension consumes a `Response`. The upstream response passes through unchanged, except that PCM bodies are wrapped as WAV (see `pcmToWav`) and the `Content-Type` is fixed up from the sniffed format. On non-2xx it throws an `OpenRouterError` carrying `status` and the message parsed from OpenRouter's JSON error (`error.message`), falling back to the response text. A timeout throws an `OpenRouterError` flagged as a timeout.
  - *Response validation* (from OpenRouter's TTS tutorial): a 2xx with an empty body throws. A 2xx whose `Content-Type` and sniffed bytes both disagree with the requested format throws a `mismatch` `OpenRouterError`. When they disagree with each other, the sniffed bytes win. The `X-Generation-Id` is logged at debug level with the model, voice and format.
  - *Retries:* 429, 502, 503, 524 and 529 are retried up to 2 times with exponential backoff and jitter, honouring `Retry-After` when present. 400, 401, 402 and 403 are never retried.
  - `sniffAudioFormat(bytes)` → `'mp3' | 'wav' | 'ogg' | 'flac' | 'aac' | 'pcm'`. It works from magic bytes: `ID3` or an MPEG frame sync for mp3, `RIFF….WAVE` for wav, `OggS` for opus/ogg, `fLaC` for flac, an ADTS sync (`0xFFF`, layer 0) for aac, and anything else is treated as headerless PCM. The `Content-Type` header (`audio/mpeg`, `audio/pcm`, …) is checked as well. When it disagrees with the bytes, the bytes win and a warning is logged.
  - `pcmToWav(bytes, { sampleRate, channels = 1, bitsPerSample = 16 })` → WAV bytes with a 44-byte RIFF header. OpenRouter returns PCM as `audio/pcm`, optionally with `rate` and `channels` parameters (e.g. `audio/pcm; rate=24000; channels=1`). `parseAudioContentType(header)` → `{ mime, rate?, channels? }` reads them. `pcmToWav` uses those values when present, and otherwise falls back to the configured `pcmSampleRate` and mono.
  - `guessLanguage(voiceId)` → a BCP-47-ish language tag or `'en'`. It is a pure helper for preview text.
- **Provider module** (`OpenRouterTtsProvider`) implements the built-in TTS provider contract: `settings`, `voices`, `settingsHtml`, `loadSettings`, `onSettingsChange`, `checkReady`, `onRefreshClick`, `getVoice`, `fetchTtsVoiceObjects`, `generateTts`, `previewTtsVoice`, and `dispose` to pause and clear the preview audio element. It is thin glue: it maps settings to client calls and client errors to `toastr`.
- **Settings schema** (provider settings object, persisted by the TTS extension):
  ```
  { apiKey: string, model: string, speed: number (0.25–4, default 1),
    responseFormat: 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac' (default 'mp3'),
    pcmSampleRate: number (default 24000),
    customVoices: string (comma-separated), providerOptions: string (raw JSON text, default ""),
    voiceMap: {} }
  ```
  Default model: `hexgrad/kokoro-82m`, which is cheap and has many voices. `loadSettings` merges saved values over defaults. It drops unknown keys with a `console.warn` rather than throwing as Voicebox does, and it copies the defaults instead of aliasing `defaultSettings`.
- **Voice objects:** `{ name, voice_id, preview_url: false, lang }`. The voice ID is the raw OpenRouter voice string, and the name is the same string. The list is the model's `supported_voices` plus the custom voices, deduplicated. When that list would be empty, it holds a single `default` entry, and the provider omits `voice` from the request for it.
- **Model change** clears cached voices and repopulates them. Voice-map entries that point at voices the new model lacks are left as they are. The TTS extension already reports missing voices at speak time.
- **Model catalogue** is cached in memory per session and re-fetched on refresh. A failed catalogue fetch leaves the saved model selectable as free text, so a catalogue outage doesn't block synthesis.
- **Key storage:** the key sits in the extension's provider settings, in plain text in `settings.json`, and is sent from the browser straight to OpenRouter. I checked the alternatives in SillyTavern: secrets can't be read back by the browser unless `allowKeysExposure` is on, and the only generic server proxy (`/api/openai/custom/generate-voice`) uses a single secret slot shared with the built-in OpenAI-compatible provider and fixes the request body, so provider options can't be sent through it.
- **No SillyTavern key-manager modal (decided 2026-09-23).** The "OpenAI Compatible" provider's key button opens SillyTavern's key manager, which only accepts built-in secret names and keeps keys on the server. The browser can read a key back only when `allowKeysExposure` is on (it is off by default). Three ways to use the modal were considered and rejected:
  - A companion server plugin: a second install for users.
  - SillyTavern's `/api/openai/custom/generate-voice` proxy: drops provider options, turns every error into a 500, breaks PCM, always sends speed, and shares its secret slot with the OpenAI Compatible provider.
  - Reading the key back with `allowKeysExposure`: exposes every stored key.

  The key stays in the provider settings field.
- **Output format: a plain dropdown.**
  - *Source of truth.* OpenRouter publishes no per-model format metadata. The model catalogue and the `/models/{id}/endpoints` API have no format field, and the OpenAPI enum is only `mp3 | pcm`, with unknown values allowed. So the dropdown always lists the same six options, `mp3`, `wav`, `pcm`, `opus`, `aac` and `flac`, in that order, with `mp3` as the default. Nothing is detected or cached per model.
  - *Choosing a format.* The chosen format is a single global setting and doesn't change when the model changes.
  - *Playback.* The provider checks `audioElement.canPlayType` for each format's MIME type and adds "(browser can't play)" to options the browser can't play. WAV-wrapped PCM always plays.
  - *Format failures.* When a synthesis request fails with a 400 and the chosen format isn't `mp3`, the toast shows OpenRouter's message plus "This model may not support <format>. Try mp3."
  - *Mislabelled audio.* A 2xx response whose sniffed format differs from the one requested is still played, and a warning is logged.
- **Provider options:** the field is parsed on change. A non-object or invalid JSON value marks the field invalid and is left out of requests. The parsed object goes into the request `provider` field as-is.
- **Text handling:** no provider-specific `processText`. SillyTavern's generic TTS text handling is used.

## Testing Decisions

- **One seam: the OpenRouter client module.** Tests exercise only its public functions, with a fake `fetch` standing in for the OpenRouter HTTP boundary. They assert on observable behaviour: the request URL, method, headers and JSON body sent, and the values or errors returned. They never touch private helpers or internal state.
- **Cases to cover:**
  - catalogue parsing: sorting, free detection, `null` voices, tolerance of missing fields, and not sending auth
  - the synthesize request body: optional fields omitted or included, speed passthrough, provider options
  - `Response` passthrough on success
  - error mapping for JSON errors (401, 402, 429, 400 unknown voice) and non-JSON errors
  - timeout
  - retry policy: 429/5xx retried with `Retry-After` honoured; 400/401/402 not retried
  - empty-body rejection
  - format handling:
    - `response_format` is always sent
    - `sniffAudioFormat` on minimal byte fixtures for each format
    - `pcmToWav` header fields: sizes, sample rate and channels, with `rate`/`channels` parsed from `audio/pcm; rate=…; channels=…`
    - PCM responses come back WAV-wrapped with a corrected `Content-Type`
    - the cost estimate
  - `guessLanguage` on the voice-ID styles seen in the live catalogue: `en-US-Harper:MAI-Voice-2`, `aura-2-agathe-fr`, `English_radiant_girl`, `af_bella`, `Zephyr`
- **Test runner:** Node's built-in `node:test` with `node:assert`, run by `npm test`, with no dependencies beyond a `package.json` for the script. The extension ships no build step. SillyTavern itself uses Jest (`tests/*.test.js`) and Playwright e2e (`tests/frontend`). Those are prior art for style, but pulling in Jest for one module isn't worth it.
- **Not tested automatically:** the provider class and the entry module. SillyTavern's relative imports and jQuery make them impractical to load outside SillyTavern. They get a manual smoke checklist in the README, run against the dev install at `~/devel/SillyTavern`: install, select provider, load models, switch model, play each format on a `:free` model including PCM, pick a format the model rejects → toast, preview, narrate a message, bad key → toast, invalid provider JSON → inline error.
- Keep fixtures small, handwritten excerpts of the real `/models?output_modalities=speech` response shape: `supported_voices`, `pricing.prompt`, `architecture.output_modalities`.

## Out of Scope

- Voice cloning via `input_references` (upload and storage of reference audio).
- Using different models for different characters. The voice map is scoped to the one selected model.
- Streaming or chunked playback. PCM is fully downloaded, then wrapped and played.
- PCM bit depths other than 16-bit LE, the only depth OpenRouter documents.
- Detecting or caching which formats each model supports, and bundling a static table of them.
- Splitting long text into segments. The tutorial recommends it, but SillyTavern's TTS extension already splits narration.
- Keeping the key server-side, whether through a SillyTavern server plugin, a new secret key, or reusing SillyTavern's existing OpenRouter secret.
- Changes to SillyTavern core, including upstreaming this as a built-in provider.
- A per-message cost display or credit balance readout.
- Provider routing controls (order, fallbacks) beyond the free-form provider options JSON.

## Further Notes

- API facts checked on 2026-09-23. `GET /api/v1/models?output_modalities=speech` returned 18 models, each with a `supported_voices` array (or `null`, as for the Fish Audio models). A CORS preflight to `/api/v1/audio/speech` returned `access-control-allow-origin: *` and allows `Authorization`, `HTTP-Referer` and `X-Title`. It also exposes `X-Generation-Id`, which is worth logging at debug level.
- Output formats: OpenRouter's OpenAPI spec (`https://openrouter.ai/openapi.json`, `SpeechRequest.response_format`) lists `enum: ["mp3", "pcm"]` with `x-speakeasy-unknown-values: allow` and defaults to `pcm`. The operation's description says "e.g. mp3, pcm, wav". The 200 response documents PCM as "16-bit little-endian" with no sample rate. OpenRouter's [TTS tutorial](https://openrouter.ai/blog/tutorials/text-to-speech/) confirms: format support varies by model; an unsupported format returns a 400 (Voxtral Mini TTS is MP3-only); MP3 comes back as `audio/mpeg`; and PCM comes back as `audio/pcm`, optionally with `rate` and `channels` parameters. MAI-Voice-2 accepts speed 0.5–2.0. Support for wav, opus, aac and flac on each model was **not** checked live, because no API key was available while writing this spec. Worth a manual check against the two `:free` models during implementation.
- `supported_parameters` is empty for every speech model, so the extension can't detect speed support and should always offer the setting.
- OpenRouter docs: [TTS guide](https://openrouter.ai/docs/guides/overview/multimodal/tts), [Create speech API reference](https://openrouter.ai/docs/api/api-reference/tts/create-audio-speech), [announcement](https://openrouter.ai/blog/announcements/announcing-audio-apis/).
- Reference implementation: willasaywhat/SillyTavern-Voicebox-TTS (MIT). Reuse its entry-point pattern, provider skeleton and README layout. It has no async job polling to copy, because OpenRouter returns audio synchronously.
- A natural follow-up is cross-model voices: voice IDs encoded as `model|voice`, so that one chat can mix models.
