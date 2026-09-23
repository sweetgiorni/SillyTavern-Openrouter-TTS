# 04: Output format dropdown and playback

**What to build:** A plain dropdown picks the output format (mp3, wav, pcm, opus, aac, flac; default mp3), as one global setting. Every returned format plays in the browser: headerless PCM gets a WAV header, using the `rate`/`channels` from the `audio/pcm` Content-Type when present and otherwise a PCM sample-rate setting (default 24000 Hz, mono). There is no per-model format detection: OpenRouter doesn't publish it, and an unsupported format simply returns a 400.

**Blocked by:** 01.

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] The format dropdown and the PCM sample-rate setting persist. `response_format` is always sent, because OpenRouter defaults to `pcm`.
- [x] Formats the browser can't play (per `canPlayType`) get a "(browser can't play)" label.
- [x] The client's `sniffAudioFormat(bytes)` recognises mp3 (ID3 or frame sync), wav (`RIFF…WAVE`), ogg/opus (`OggS`), flac (`fLaC`) and aac (ADTS), and treats anything else as pcm.
- [x] The client's `parseAudioContentType` returns `{ mime, rate?, channels? }` from headers like `audio/pcm; rate=24000; channels=1`.
- [x] The client's `pcmToWav` writes a correct 44-byte RIFF header. `synthesize` returns PCM WAV-wrapped with a corrected Content-Type.
- [x] A 400 on a non-mp3 format shows OpenRouter's message plus "This model may not support <format>. Try mp3."
- [x] Client tests cover the sniffing fixtures for each format, `pcmToWav` header fields (sizes, rate, channels), Content-Type parsing, and PCM wrapping in `synthesize`.
