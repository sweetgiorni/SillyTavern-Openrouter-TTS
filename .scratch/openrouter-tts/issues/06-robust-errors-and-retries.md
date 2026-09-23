# 06: Error handling and retries

**What to build:** Narration survives flaky upstreams and fails loudly and clearly on real errors, following OpenRouter's TTS tutorial guidance.

**Blocked by:** 04 (the wrong-format check needs the byte sniffing).

**Status:** done (verified by the user in their SillyTavern dev install, 2026-09-23)

- [x] Requests time out after a set limit and throw an `OpenRouterError` flagged as a timeout.
- [x] 429, 502, 503, 524 and 529 are retried up to 2 times with exponential backoff and jitter, honouring `Retry-After`. 400, 401, 402 and 403 are never retried.
- [x] A 2xx with an empty body throws.
- [x] A 2xx where both the Content-Type and the sniffed bytes disagree with the requested format throws a mismatch error. When the header and bytes disagree with each other, the bytes win and a warning is logged.
- [x] `X-Generation-Id` is logged at debug level with the model, voice and format.
- [x] Toasts give plain explanations for 401 (bad key), 402 (credits) and 429 (rate limit), including OpenRouter's message.
- [x] Client tests cover the timeout, the retry and no-retry sets, `Retry-After`, empty bodies and the mismatch rules, with no real waiting (injectable delay/clock).
