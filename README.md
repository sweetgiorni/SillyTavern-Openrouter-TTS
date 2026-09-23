# SillyTavern OpenRouter TTS

A third-party [SillyTavern](https://github.com/SillyTavern/SillyTavern) extension that adds
[OpenRouter](https://openrouter.ai) as a Text-to-Speech provider.

One OpenRouter API key gives you every speech model OpenRouter serves: Gemini TTS, MiniMax
Speech, Deepgram Aura, Kokoro, Orpheus, Voxtral, Grok Voice, MAI-Voice and more. The extension
loads the model list and each model's voices live from OpenRouter, so new models show up without
an update.

## Requirements

- SillyTavern with the built-in **TTS** extension enabled (it ships with SillyTavern).
- An [OpenRouter API key](https://openrouter.ai/keys) with credits, or use a `:free` model.

## Installation

1. In SillyTavern, open **Extensions** → **Install extension**.
2. Paste this repository's URL:
   `https://github.com/0cyris/SillyTavern-Openrouter-TTS`
3. Click **Install**.

Alternatively, clone or copy this folder into your SillyTavern extensions directory, then reload
SillyTavern:

```
<SillyTavern>/data/<user-handle>/extensions/SillyTavern-Openrouter-TTS
```

## Setup

1. Open the **TTS** extension settings and set **TTS Provider** to **OpenRouter**.
2. Paste your key into **OpenRouter API Key**.
3. Pick a **Model**. Each entry shows its price per 1,000 characters, or "free". The line under
   the dropdown shows how many voices the model has. Expand **Model voices** to see them.
4. Assign voices to characters in the voice map, then enable narration.

Click the TTS **refresh** button to reload the model list and voices.

## Settings

| Setting | What it does |
|---|---|
| **OpenRouter API Key** | Your OpenRouter key. See [Key storage](#key-storage) below. |
| **Model** | Any OpenRouter model whose output is speech. If a saved model is no longer listed, it stays selected and is marked "not in catalogue". If the model list can't be loaded, the dropdown becomes a text box. |
| **Custom voices** | Comma-separated voice ids, *added to* the selected model's own voices. Use it for voices OpenRouter doesn't list, or for models that list none (e.g. Fish Audio). |
| **Output format** | `mp3` (default), `wav`, `pcm`, `opus`, `aac` or `flac`. Support varies by model. See [Output formats](#output-formats). |
| **PCM sample rate** | Used to play `pcm` output when OpenRouter doesn't say what rate it sent. Default 24000 Hz. |
| **Speed** | 0.25–4, default 1. Only sent when it isn't 1. Some models ignore it, and some accept a narrower range (MAI-Voice-2: 0.5–2.0). |
| **Provider options** | Advanced. A JSON object sent as the request's `provider` field. See [Provider options](#provider-options). |

### Models without voices

Some models (e.g. Fish Audio) don't list any voices. For these, the settings show a hint and the
voice map offers a **`default`** entry, which sends no voice at all. That only works if the
provider has its own default voice, so add the model's real voice ids under **Custom voices**
where you can.

### Output formats

OpenRouter doesn't publish which formats each model supports. If you pick one the model doesn't
support, OpenRouter rejects the request, and a toast suggests switching back to **mp3**.
For example, Voxtral Mini TTS only accepts MP3.

- **pcm** is raw 16-bit audio. The extension adds a WAV header so your browser can play it,
  using the sample rate and channel count OpenRouter sends. If OpenRouter doesn't send a rate,
  the **PCM sample rate** setting is used.
- Formats your browser can't play (often `aac` or `opus`, depending on the browser) are labelled
  **(browser can't play)** in the dropdown.

### Provider options

Extra settings for the upstream provider, passed through to OpenRouter unchanged. Examples:

```json
{ "options": { "openai": { "instructions": "Speak warmly and slowly" } } }
```

```json
{ "options": { "azure": { "style": "cheerful", "styledegree": 1.2 } } }
```

Invalid JSON, or anything that isn't a JSON object, is marked in red and not sent. Leave the field
empty to send nothing.

## Pricing

OpenRouter TTS is billed **per character of input text**, and the price depends on the model.
The model dropdown shows each model's price per 1,000 characters. Models whose id ends in
`:free` cost nothing. See OpenRouter's
[speech models](https://openrouter.ai/models?output_modalities=speech) for current prices.

## Key storage

Your API key is stored **in plain text** in SillyTavern's settings, and your browser sends it
directly to `openrouter.ai`. Anyone with access to your SillyTavern settings file, or to your
SillyTavern in a browser, can read it. Consider a dedicated OpenRouter key with a credit limit.

This extension doesn't use SillyTavern's API key manager. The manager keeps keys on the server,
where the browser can't read them unless `allowKeysExposure` is enabled, and SillyTavern has
no server route that forwards OpenRouter speech requests.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "Enter your OpenRouter API key" toast | The key field is empty. |
| "Your OpenRouter API key is invalid" (HTTP 401) | Check the key at [openrouter.ai/keys](https://openrouter.ai/keys). |
| "Out of credits" (HTTP 402) | Add credits at [openrouter.ai/credits](https://openrouter.ai/credits), or use a `:free` model. |
| "Rate limiting requests" (HTTP 429) | Wait and try again. The extension already retries rate limits and temporary server errors (429, 502, 503, 524, 529) twice with backoff, and follows `Retry-After` up to 30 s. |
| "This model may not support …. Try mp3." (HTTP 400) | The model rejected the chosen output format. Switch to mp3. |
| "Took too long to respond" | The request passed the 60 s timeout. Try again, or with shorter text. Timeouts are not retried. |
| A 400 mentioning the voice | The voice isn't valid for this model. It may be left over in the voice map from another model. Reassign it. |
| `default` voice fails | That provider needs an explicit voice. Add one under **Custom voices**. |
| PCM sounds too fast/slow or high/low | OpenRouter didn't say what sample rate it sent. Adjust **PCM sample rate** (common values: 24000, 22050, 16000, 44100). |
| Model dropdown turns into a text box | The model list couldn't be loaded. Synthesis still works with the saved model. Click refresh to retry. |

Each request's `X-Generation-Id` is logged to the browser console at debug level, which helps
when looking up a request in your OpenRouter activity log.

## Development

The OpenRouter client (`openrouter-client.js`) is a standalone module with no SillyTavern or DOM
dependencies, and is unit-tested with Node's built-in test runner (no dependencies; tested on Node 24):

```
npm test
```

The SillyTavern side (`openrouter.js`, `index.js`) is checked by hand. For development, link
the repo into a SillyTavern checkout so changes show up on reload:

```
ln -s "$PWD" <SillyTavern>/public/scripts/extensions/third-party/SillyTavern-Openrouter-TTS
```

### Manual smoke checklist

- [ ] Install the extension; **OpenRouter** appears in the TTS provider list.
- [ ] Select it; the model dropdown fills with speech models and prices.
- [ ] Switch model; the voice map, the summary line and **Model voices** update.
- [ ] Preview a voice; the preview text matches the voice's language (e.g. `bf_emma` → British English).
- [ ] Narrate a chat message.
- [ ] On a `:free` model, play each output format, including `pcm`.
- [ ] Pick a format the model rejects → toast suggesting mp3.
- [ ] Set a bogus key → "invalid key" toast.
- [ ] Enter invalid provider options JSON → red inline error, and requests still work.
- [ ] Pick a model with no voices (e.g. Fish Audio) → hint shown and `default` voice offered.

### Format support on free models

The results of a manual check of each output format on the two free models (✅ plays,
❌ rejected with 400, ➖ not checked):

| Model | mp3 | wav | pcm | opus | aac | flac |
|---|---|---|---|---|---|---|
| `deepgram/flux-tts:free` | ➖ | ➖ | ➖ | ➖ | ➖ | ➖ |
| `fish-audio/s2.1-pro-free:free` | ➖ | ➖ | ➖ | ➖ | ➖ | ➖ |

## License

MIT. See [LICENSE](LICENSE).

This project is not affiliated with OpenRouter or SillyTavern.
