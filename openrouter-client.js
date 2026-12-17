/**
 * OpenRouter TTS client.
 *
 * Plain ES module with no SillyTavern, jQuery or DOM dependencies, so it can be
 * unit-tested in Node with an injected fetch. All OpenRouter HTTP handling
 * lives here; the SillyTavern provider is thin glue on top.
 *
 * API: POST {baseUrl}/audio/speech -> raw audio bytes on 2xx, JSON error otherwise.
 * Docs: https://openrouter.ai/docs/guides/overview/multimodal/tts
 */

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

// App attribution, matching what SillyTavern itself sends to OpenRouter.
export const ATTRIBUTION_HEADERS = {
    'HTTP-Referer': 'https://sillytavern.app',
    'X-Title': 'SillyTavern',
};

/**
 * Error raised for any failed OpenRouter request.
 */
export class OpenRouterError extends Error {
    /**
     * @param {string} message Human-readable message (OpenRouter's own when available)
     * @param {object} [details]
     * @param {number} [details.status] HTTP status, if a response was received
     * @param {string} [details.code] Machine-readable reason, e.g. 'missing_key'
     */
    constructor(message, { status, code } = {}) {
        super(message);
        this.name = 'OpenRouterError';
        this.status = status;
        this.code = code;
    }
}

/**
 * Create an OpenRouter TTS client.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch] Fetch implementation (defaults to the global one)
 * @param {string} [options.baseUrl] API base URL
 * @param {number} [options.timeoutMs] Per-attempt timeout for speech requests, in milliseconds (0 disables it)
 * @param {number} [options.retries] How many times a retryable speech request failure is retried
 * @param {number} [options.retryBaseDelayMs] Backoff before the first retry; doubles on each retry
 * @param {number} [options.maxRetryAfterMs] Longest `Retry-After` worth waiting for; longer ones fail at once
 * @param {(ms: number) => Promise<void>} [options.sleep] Delay function used between retries
 * @param {() => number} [options.random] Random source in [0, 1) for backoff jitter
 * @param {() => number} [options.now] Clock in epoch milliseconds, for HTTP-date `Retry-After` values
 */
export function createOpenRouterClient({
    fetch: fetchImpl,
    baseUrl = OPENROUTER_BASE_URL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    maxRetryAfterMs = DEFAULT_MAX_RETRY_AFTER_MS,
    sleep = defaultSleep,
    random = Math.random,
    now = Date.now,
} = {}) {
    const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
    const base = baseUrl.replace(/\/+$/, '');
    const retryOptions = { retries, baseDelayMs: retryBaseDelayMs, maxRetryAfterMs, sleep, random };

    /**
     * Synthesize speech.
     * @param {object} request
     * @param {string} request.apiKey OpenRouter API key
     * @param {string} request.model Speech model id, e.g. 'hexgrad/kokoro-82m'
     * @param {string} request.input Text to speak
     * @param {string} [request.voice] Voice id; omitted from the request when empty
     * @param {number} [request.speed] Playback speed, clamped to 0.25–4; omitted when 1 or not a number
     * @param {object} [request.providerOptions] Parsed provider options, sent as `provider`; omitted unless a plain object
     * @param {string} [request.format] Output format sent as `response_format` (always sent; OpenRouter defaults to pcm)
     * @param {number} [request.pcmSampleRate] Sample rate for PCM responses whose Content-Type states none
     * @returns {Promise<Response>} The audio response (2xx only); PCM comes back wrapped as WAV
     * @throws {OpenRouterError} On HTTP errors (after retries), timeouts, network errors, empty audio or a format mismatch
     */
    async function synthesize({ apiKey, model, input, voice, speed, providerOptions, format = 'mp3', pcmSampleRate = DEFAULT_PCM_SAMPLE_RATE }) {
        if (!apiKey) {
            throw new OpenRouterError('No OpenRouter API key configured.', { code: 'missing_key' });
        }
        if (!model) {
            throw new OpenRouterError('No OpenRouter model selected.', { code: 'missing_model' });
        }

        const body = buildSpeechBody({ model, input, voice, speed, providerOptions, format });
        const init = buildInit(apiKey, body);

        return await withRetries(() => withTimeout(timeoutMs, async signal => {
            let response;
            try {
                response = await doFetch(`${base}/audio/speech`, { ...init, signal });
            } catch (error) {
                throw networkError(error);
            }

            if (!response.ok) {
                throw await httpError(response, now);
            }

            const generationId = response.headers.get('X-Generation-Id');
            if (generationId) {
                console.debug(`OpenRouter TTS: generation ${generationId} (model ${model}, voice ${voice || '(default)'}, format ${body.response_format})`);
            }

            return await toPlayableResponse(response, { format: body.response_format, pcmSampleRate });
        }), retryOptions);
    }

    /**
     * Synthesize speech as headerless PCM and hand it out while it is still being generated.
     * The HTTP response body is read incrementally; every ~`firstChunkMs` (first) / `chunkMs`
     * (later) of audio is wrapped as a WAV `Response`. Retries apply only until the response
     * headers arrive. If the server answers with a non-PCM container, the whole body is
     * buffered and yielded as one response instead.
     * @param {object} request Same fields as `synthesize`, minus `format` (always pcm)
     * @param {number} [request.firstChunkMs] Audio length of the first piece, in milliseconds
     * @param {number} [request.chunkMs] Audio length of later pieces, in milliseconds
     * @returns {Promise<AsyncGenerator<Response>>}
     * @throws {OpenRouterError} On HTTP errors (after retries), timeouts, network errors or empty audio
     */
    async function synthesizeStream({ apiKey, model, input, voice, speed, providerOptions, pcmSampleRate = DEFAULT_PCM_SAMPLE_RATE, firstChunkMs = DEFAULT_FIRST_STREAM_MS, chunkMs = DEFAULT_STREAM_CHUNK_MS }) {
        if (!apiKey) {
            throw new OpenRouterError('No OpenRouter API key configured.', { code: 'missing_key' });
        }
        if (!model) {
            throw new OpenRouterError('No OpenRouter model selected.', { code: 'missing_model' });
        }

        const body = buildSpeechBody({ model, input, voice, speed, providerOptions, format: 'pcm' });
        const init = buildInit(apiKey, body);
        const startedAt = Date.now();

        const response = await withRetries(() => withTimeout(timeoutMs, async signal => {
            let res;
            try {
                res = await doFetch(`${base}/audio/speech`, { ...init, signal });
            } catch (error) {
                throw networkError(error);
            }
            if (!res.ok) {
                throw await httpError(res, now);
            }
            return res;
        }), retryOptions);

        const contentType = parseAudioContentType(response.headers.get('Content-Type'));
        const declared = MIME_FORMAT[contentType.mime];
        console.debug(`OpenRouter TTS: stream headers after ${Date.now() - startedAt} ms (Content-Type "${contentType.mime || 'none'}")`);

        if (!response.body || (declared && declared !== 'pcm')) {
            // Not streamable PCM: fall back to one buffered, validated response.
            const playable = await toPlayableResponse(response, { format: undefined, pcmSampleRate });
            return (async function* () { yield playable; })();
        }

        const fallbackRate = Number(pcmSampleRate);
        const sampleRate = contentType.rate
            ?? (Number.isInteger(fallbackRate) && fallbackRate > 0 ? fallbackRate : DEFAULT_PCM_SAMPLE_RATE);
        const channels = contentType.channels ?? 1;
        const frameBytes = channels * 2;
        const bytesFor = ms => Math.max(frameBytes, Math.floor(sampleRate * ms / 1000) * frameBytes);

        return (async function* () {
            const reader = response.body.getReader();
            let pending = new Uint8Array(0);
            let emitted = 0;
            let first = true;
            let firstByteMs;
            const wav = bytes => new Response(pcmToWav(bytes, { sampleRate, channels }), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
            try {
                while (true) {
                    let result;
                    try {
                        result = await reader.read();
                    } catch (error) {
                        throw networkError(error);
                    }
                    if (result.done) {
                        break;
                    }
                    if (firstByteMs === undefined) {
                        firstByteMs = Date.now() - startedAt;
                        console.debug(`OpenRouter TTS: first audio bytes after ${firstByteMs} ms`);
                    }
                    pending = concatBytes(pending, result.value);
                    const target = bytesFor(first ? firstChunkMs : chunkMs);
                    if (pending.length >= target) {
                        const size = pending.length - (pending.length % frameBytes);
                        yield wav(pending.subarray(0, size));
                        emitted += size;
                        pending = pending.slice(size);
                        first = false;
                    }
                }
                const tail = pending.length - (pending.length % frameBytes);
                if (tail > 0) {
                    yield wav(pending.subarray(0, tail));
                    emitted += tail;
                }
                const audioSeconds = (emitted / frameBytes / sampleRate).toFixed(1);
                console.debug(`OpenRouter TTS: last audio bytes after ${Date.now() - startedAt} ms (first after ${firstByteMs} ms, ${audioSeconds} s of audio)`);
                if (emitted === 0) {
                    throw new OpenRouterError('OpenRouter returned no audio.', { status: response.status, code: 'empty_audio' });
                }
            } finally {
                reader.cancel().catch(() => { /* already closed */ });
            }
        })();
    }

    //#####################//
    //  Model catalogue    //
    //#####################//

    /**
     * List OpenRouter's speech-output models from the public catalogue.
     * No auth header is sent: the catalogue is public.
     * @param {object} [options]
     * @param {AbortSignal} [options.signal] Optional abort signal (e.g. a timeout)
     * @returns {Promise<SpeechModel[]>} Models sorted by id
     */
    async function listSpeechModels({ signal } = {}) {
        let response;
        try {
            response = await doFetch(`${base}/models?output_modalities=speech`, {
                method: 'GET',
                headers: { 'Accept': 'application/json' },
                signal,
            });
        } catch (error) {
            if (error?.name === 'TimeoutError') {
                throw new OpenRouterError('OpenRouter did not return the model catalogue in time.', { code: 'timeout' });
            }
            throw error;
        }

        if (!response.ok) {
            throw new OpenRouterError(await readErrorMessage(response), { status: response.status });
        }

        let json;
        try {
            json = await response.json();
        } catch {
            throw new OpenRouterError('OpenRouter returned an unreadable model catalogue.', { status: response.status, code: 'bad_catalogue' });
        }

        return parseSpeechModels(json);
    }

    return { synthesize, synthesizeStream, listSpeechModels };
}

/** Audio length of the first streamed piece: short, so playback starts quickly. */
export const DEFAULT_FIRST_STREAM_MS = 1000;

/** Audio length of later streamed pieces: longer, so there are fewer seams. */
export const DEFAULT_STREAM_CHUNK_MS = 4000;

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {Uint8Array} a followed by b
 */
function concatBytes(a, b) {
    if (a.length === 0) {
        return b;
    }
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
}

/**
 * Build the JSON body for POST /audio/speech.
 * @param {object} request
 * @param {string | Array<{ text: string, voice?: string }>} request.input Text, or a list of turns for multi-speaker models
 * @returns {object}
 */
function buildSpeechBody({ model, input, voice, speed, providerOptions, format }) {
    const body = {
        model,
        input: Array.isArray(input)
            ? input.map(turn => (turn.voice ? { text: turn.text, voice: turn.voice } : { text: turn.text }))
            : (input ?? ''),
        response_format: format || 'mp3',
    };
    if (voice) {
        body.voice = voice;
    }
    if (typeof speed === 'number' && Number.isFinite(speed) && speed !== 1) {
        body.speed = clampSpeed(speed);
    }
    if (isPlainObject(providerOptions)) {
        body.provider = providerOptions;
    }
    return body;
}

/**
 * @param {string} apiKey
 * @param {object} body
 * @returns {RequestInit}
 */
function buildInit(apiKey, body) {
    return {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            ...ATTRIBUTION_HEADERS,
        },
        body: JSON.stringify(body),
    };
}

//##########################################//
//  Narrator / character turns (multi-speaker) //
//##########################################//

const QUOTE_PAIRS = /"[^"]*"|“[^”]*”|«[^»]*»|「[^」]*」|『[^』]*』|＂[^＂]*＂/g;

/**
 * Split a message into quoted speech (character voice) and everything else (narrator voice).
 * Quote marks are dropped from dialogue turns; adjacent turns with the same voice are merged
 * and empty ones removed.
 * @param {string} text
 * @param {string | undefined} characterVoice Voice for quoted speech
 * @param {string | undefined} narratorVoice Voice for the rest
 * @returns {Array<{ text: string, voice: string | undefined }>}
 */
export function splitNarration(text, characterVoice, narratorVoice) {
    const source = String(text ?? '');
    const turns = [];
    const push = (part, voice) => {
        const clean = part.trim();
        if (!clean || !/[\p{L}\p{N}]/u.test(clean)) {
            return;
        }
        const last = turns[turns.length - 1];
        if (last && last.voice === voice) {
            last.text += ` ${clean}`;
        } else {
            turns.push({ text: clean, voice });
        }
    };

    let index = 0;
    for (const match of source.matchAll(QUOTE_PAIRS)) {
        push(source.slice(index, match.index), narratorVoice);
        push(match[0].slice(1, -1), characterVoice);
        index = match.index + match[0].length;
    }
    push(source.slice(index), narratorVoice);
    return turns;
}

/**
 * Cut turns into request-sized groups for sentence-chunk mode: each turn's text is split into
 * sentence chunks, then consecutive chunks are packed into groups of up to `maxChars`.
 * @param {Array<{ text: string, voice?: string }>} turns
 * @param {object} [options] Same as `splitIntoChunks`
 * @returns {Array<Array<{ text: string, voice?: string }>>}
 */
export function groupTurns(turns, { firstChars = DEFAULT_FIRST_CHUNK_CHARS, maxChars = DEFAULT_MAX_CHUNK_CHARS } = {}) {
    const groups = [];
    let current = [];
    let size = 0;
    for (const turn of turns) {
        for (const text of splitIntoChunks(turn.text, { firstChars, maxChars })) {
            const limit = groups.length === 0 ? firstChars : maxChars;
            if (current.length > 0 && size + text.length > limit) {
                groups.push(current);
                current = [];
                size = 0;
            }
            current.push({ text, voice: turn.voice });
            size += text.length;
        }
    }
    if (current.length > 0) {
        groups.push(current);
    }
    return groups;
}

/**
 * Extract the most useful message from a failed response: OpenRouter's
 * `error.message` JSON if present, else the raw text, else the status text.
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readErrorMessage(response) {
    let text = '';
    try {
        text = await response.text();
    } catch {
        // Body unreadable — fall through to the status line.
    }

    try {
        const json = JSON.parse(text);
        const message = json?.error?.message ?? json?.message;
        if (message) {
            return String(message);
        }
    } catch {
        // Not JSON.
    }

    return text.trim() || response.statusText || `HTTP ${response.status}`;
}

//#################################//
//  Speed and provider options     //
//#################################//

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const DEFAULT_SPEED = 1;

/**
 * Clamp a speed value to the supported range. Non-numeric input falls back to the default.
 * @param {unknown} value Speed as a number or numeric string
 * @returns {number}
 */
export function clampSpeed(value) {
    const speed = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    if (!Number.isFinite(speed)) {
        return DEFAULT_SPEED;
    }
    return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

/**
 * Parse the raw "provider options" JSON text. Empty text is valid and yields `undefined`
 * (the `provider` field is then omitted). Anything but a JSON object is rejected.
 * @param {string} text Raw JSON text
 * @returns {{ ok: true, value: object | undefined } | { ok: false, error: string }}
 */
export function parseProviderOptions(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) {
        return { ok: true, value: undefined };
    }

    let value;
    try {
        value = JSON.parse(trimmed);
    } catch (error) {
        return { ok: false, error: `Invalid JSON: ${error.message}` };
    }

    if (!isPlainObject(value)) {
        const kind = value === null ? 'null' : Array.isArray(value) ? 'an array' : `a ${typeof value}`;
        return { ok: false, error: `Provider options must be a JSON object, not ${kind}.` };
    }
    return { ok: true, value };
}

/**
 * @param {unknown} value
 * @returns {value is object} True for non-null, non-array objects
 */
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

//################################//
//  Output formats and PCM -> WAV  //
//################################//

/** Output formats offered to the user, in display order. */
export const OUTPUT_FORMATS = ['mp3', 'wav', 'pcm', 'opus', 'aac', 'flac'];

/** Sample rate assumed for PCM when the response doesn't state one. */
export const DEFAULT_PCM_SAMPLE_RATE = 24000;

/** Canonical MIME type for each sniffed container format. */
const FORMAT_MIME = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    aac: 'audio/aac',
    pcm: 'audio/pcm',
};

/** Requested output format mapped to the container the sniffer reports for it. */
const REQUESTED_FORMAT_SNIFF = {
    mp3: 'mp3',
    wav: 'wav',
    opus: 'ogg',
    flac: 'flac',
    aac: 'aac',
    pcm: 'pcm',
};

/** Content-Type MIME types (lowercase) mapped to the sniffed format they denote. */
const MIME_FORMAT = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mpeg3': 'mp3',
    'audio/wav': 'wav',
    'audio/wave': 'wav',
    'audio/x-wav': 'wav',
    'audio/vnd.wave': 'wav',
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'application/ogg': 'ogg',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
    'audio/aac': 'aac',
    'audio/x-aac': 'aac',
    'audio/aacp': 'aac',
    'audio/pcm': 'pcm',
    'audio/l16': 'pcm',
};

/**
 * Identify an audio container from its leading magic bytes.
 * Anything unrecognised is treated as headerless PCM.
 * @param {Uint8Array|ArrayBuffer} bytes Audio bytes (only the first dozen are inspected)
 * @returns {'mp3'|'wav'|'ogg'|'flac'|'aac'|'pcm'}
 */
export function sniffAudioFormat(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    const ascii = (offset, text) => b.length >= offset + text.length
        && [...text].every((char, i) => b[offset + i] === char.charCodeAt(0));

    if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) {
        return 'wav';
    }
    if (ascii(0, 'OggS')) {
        return 'ogg';
    }
    if (ascii(0, 'fLaC')) {
        return 'flac';
    }
    if (ascii(0, 'ID3')) {
        return 'mp3';
    }
    if (b.length >= 2 && b[0] === 0xFF) {
        const layer = (b[1] >> 1) & 0b11;
        // ADTS: 12-bit sync (0xFFF) with layer 0.
        if ((b[1] & 0xF0) === 0xF0 && layer === 0) {
            return 'aac';
        }
        // MPEG audio frame: 11-bit sync with a non-reserved layer.
        if ((b[1] & 0xE0) === 0xE0 && layer !== 0) {
            return 'mp3';
        }
    }
    return 'pcm';
}

/**
 * Parse an audio Content-Type header such as `audio/pcm; rate=24000; channels=1`.
 * @param {string|null|undefined} header
 * @returns {{ mime: string, rate?: number, channels?: number }} Lowercase MIME type plus any valid rate/channels
 */
export function parseAudioContentType(header) {
    const [mimePart, ...params] = String(header ?? '').split(';');
    const result = { mime: mimePart.trim().toLowerCase() };
    for (const param of params) {
        const [rawKey, ...rawValue] = param.split('=');
        const key = rawKey.trim().toLowerCase();
        const value = Number(rawValue.join('=').trim().replace(/^"|"$/g, ''));
        if (!Number.isInteger(value) || value <= 0) {
            continue;
        }
        if (key === 'rate') {
            result.rate = value;
        } else if (key === 'channels') {
            result.channels = value;
        }
    }
    return result;
}

/**
 * Wrap headerless little-endian PCM in a 44-byte RIFF/WAVE header.
 * A trailing partial sample frame is dropped.
 * @param {Uint8Array|ArrayBuffer} bytes Raw PCM samples
 * @param {object} options
 * @param {number} options.sampleRate Samples per second
 * @param {number} [options.channels] Channel count
 * @param {number} [options.bitsPerSample] Bits per sample
 * @returns {Uint8Array} WAV file bytes
 */
export function pcmToWav(bytes, { sampleRate, channels = 1, bitsPerSample = 16 }) {
    const pcm = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const blockAlign = channels * (bitsPerSample / 8);
    const dataSize = pcm.length - (pcm.length % blockAlign);

    const wav = new Uint8Array(44 + dataSize);
    const view = new DataView(wav.buffer);
    const writeAscii = (offset, text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true); // fmt chunk size
    view.setUint16(20, 1, true); // audio format: integer PCM
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true); // byte rate
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(36, 'data');
    view.setUint32(40, dataSize, true);
    wav.set(pcm.subarray(0, dataSize), 44);
    return wav;
}

/**
 * Validate a successful speech response and make it playable by an `<audio>`
 * element: PCM is wrapped as WAV, and a Content-Type that disagrees with the
 * sniffed container is corrected. Otherwise the upstream response is returned as is.
 * @param {Response} response Successful upstream response
 * @param {object} options
 * @param {string} [options.format] Requested output format, checked against the header and bytes
 * @param {number} [options.pcmSampleRate] Fallback PCM sample rate
 * @returns {Promise<Response>}
 * @throws {OpenRouterError} 'empty_audio' for an empty body; 'mismatch' when both the
 *   Content-Type and the bytes disagree with the requested format
 */
async function toPlayableResponse(response, { format, pcmSampleRate }) {
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    if (bytes.length === 0) {
        throw new OpenRouterError('OpenRouter returned no audio.', { status: response.status, code: 'empty_audio' });
    }

    const contentType = parseAudioContentType(response.headers.get('Content-Type'));
    const declared = MIME_FORMAT[contentType.mime];
    const sniffed = sniffAudioFormat(bytes);

    // Only a disagreement from both sources is a mismatch. The sniffer's 'pcm'
    // means "no known header", so it can't contradict audio/pcm or a pcm request.
    const expected = REQUESTED_FORMAT_SNIFF[format];
    if (expected) {
        const headerDisagrees = declared !== expected;
        const bytesDisagree = sniffed !== expected && !(sniffed === 'pcm' && (declared === 'pcm' || expected === 'pcm'));
        if (headerDisagrees && bytesDisagree) {
            const got = sniffed === 'pcm' ? 'unrecognised data' : `${sniffed} audio`;
            throw new OpenRouterError(
                `OpenRouter returned ${got} (Content-Type "${contentType.mime || 'none'}") instead of the requested ${format}.`,
                { status: response.status, code: 'mismatch' },
            );
        }
    }

    // The sniffer's 'pcm' only means "no known header", so trust it only when
    // the Content-Type agrees or doesn't name a known container.
    if (sniffed === 'pcm' && (declared === 'pcm' || !declared)) {
        const fallbackRate = Number(pcmSampleRate);
        const sampleRate = contentType.rate
            ?? (Number.isInteger(fallbackRate) && fallbackRate > 0 ? fallbackRate : DEFAULT_PCM_SAMPLE_RATE);
        const wav = pcmToWav(bytes, { sampleRate, channels: contentType.channels ?? 1 });
        return rebuildResponse(response, wav, 'audio/wav');
    }

    if (sniffed !== 'pcm' && declared !== sniffed) {
        console.warn(`OpenRouter TTS: Content-Type "${contentType.mime}" disagrees with the ${sniffed} audio bytes; using ${FORMAT_MIME[sniffed]}.`);
        return rebuildResponse(response, bytes, FORMAT_MIME[sniffed]);
    }

    return response;
}

/**
 * Build a new Response with the given body and Content-Type, keeping the
 * upstream status and other headers.
 * @param {Response} response
 * @param {Uint8Array} body
 * @param {string} mime
 * @returns {Response}
 */
function rebuildResponse(response, body, mime) {
    const headers = new Headers(response.headers);
    headers.set('Content-Type', mime);
    headers.delete('Content-Length');
    headers.delete('Content-Encoding');
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

//#######################################//
//  Sentence chunking (pseudo-streaming)  //
//#######################################//

/** Default size of the first chunk: small, so playback starts quickly. */
export const DEFAULT_FIRST_CHUNK_CHARS = 60;

/** Default upper size of every later chunk. */
export const DEFAULT_MAX_CHUNK_CHARS = 300;

/**
 * Split text into sentence-aligned chunks. The first chunk is kept short so the
 * first audio arrives fast; later chunks are packed up to `maxChars`.
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.firstChars] Minimum size to reach before closing the first chunk
 * @param {number} [options.maxChars] Maximum size of later chunks (a single longer sentence is split at word breaks)
 * @returns {string[]}
 */
export function splitIntoChunks(text, { firstChars = DEFAULT_FIRST_CHUNK_CHARS, maxChars = DEFAULT_MAX_CHUNK_CHARS } = {}) {
    const source = String(text ?? '').trim();
    if (!source) {
        return [];
    }

    const sentences = keepCuesWithSentences(source
        .split(/(?<=[.!?…。！？]["'”’)*]*)\s+|\n+/u)
        .map(s => s.trim())
        .filter(Boolean));

    // Break any oversized sentence at word boundaries.
    const pieces = [];
    for (const sentence of sentences) {
        let rest = sentence;
        while (rest.length > maxChars) {
            let cut = rest.lastIndexOf(' ', maxChars);
            if (cut < maxChars / 2) {
                cut = maxChars;
            }
            pieces.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        if (rest) {
            pieces.push(rest);
        }
    }

    const chunks = [];
    let current = '';
    for (const piece of pieces) {
        const limit = chunks.length === 0 ? firstChars : maxChars;
        if (current && (current.length >= limit || (chunks.length > 0 && current.length + 1 + piece.length > maxChars))) {
            chunks.push(current);
            current = '';
        }
        current = current ? `${current} ${piece}` : piece;
    }
    if (current) {
        chunks.push(current);
    }
    return chunks;
}

/** A piece made only of delivery cues such as `[softly]` or `(excited)`. */
const CUE_ONLY = /^(?:\s*(?:\[[^\]]*\]|\([^)]*\)))+\s*$/;

/**
 * Rejoin sentence pieces so a delivery cue like `[softly] Hey.` is never separated
 * from its sentence: pieces with an unclosed bracket and cue-only pieces are merged
 * into the following piece (a trailing cue-only piece joins the previous one).
 * @param {string[]} pieces
 * @returns {string[]}
 */
function keepCuesWithSentences(pieces) {
    const unbalanced = s => (s.split('[').length !== s.split(']').length) || (s.split('(').length !== s.split(')').length);
    const merged = [];
    let carry = '';
    for (const piece of pieces) {
        const text = carry ? `${carry} ${piece}` : piece;
        if (CUE_ONLY.test(text) || unbalanced(text)) {
            carry = text;
        } else {
            merged.push(text);
            carry = '';
        }
    }
    if (carry) {
        if (merged.length > 0) {
            merged[merged.length - 1] += ` ${carry}`;
        } else {
            merged.push(carry);
        }
    }
    return merged;
}

/**
 * Run `task` over each item with up to `concurrency` requests in flight, yielding
 * results in the original order as soon as each is ready.
 * @template T, R
 * @param {T[]} items
 * @param {(item: T) => Promise<R>} task
 * @param {number} concurrency
 * @returns {AsyncGenerator<R>}
 */
export async function* mapOrdered(items, task, concurrency = 2) {
    const pending = [];
    let next = 0;
    const fill = () => {
        while (next < items.length && pending.length < concurrency) {
            const promise = task(items[next++]);
            promise.catch(() => { /* surfaced when awaited below */ });
            pending.push(promise);
        }
    };
    fill();
    while (pending.length > 0) {
        const result = await pending[0];
        pending.shift();
        fill();
        yield result;
    }
}

//#################################//
//  Timeouts and retries           //
//#################################//

/** Default per-attempt timeout for speech requests. */
export const DEFAULT_TIMEOUT_MS = 60000;

/** Default number of retries after the first attempt. */
export const DEFAULT_RETRIES = 2;

/** Default backoff before the first retry; doubled for each further retry. */
export const DEFAULT_RETRY_BASE_DELAY_MS = 500;

/** Default longest `Retry-After` the client will wait for. */
export const DEFAULT_MAX_RETRY_AFTER_MS = 30000;

/** HTTP statuses worth retrying: rate limits and transient upstream failures. */
export const RETRYABLE_STATUSES = new Set([429, 502, 503, 524, 529]);

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function defaultSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Parse a `Retry-After` header: delta seconds or an HTTP-date.
 * @param {string|null|undefined} header
 * @param {() => number} [now] Clock in epoch milliseconds
 * @returns {number | undefined} Delay in milliseconds (never negative), or undefined when absent or invalid
 */
export function parseRetryAfter(header, now = Date.now) {
    const text = String(header ?? '').trim();
    if (!text) {
        return undefined;
    }
    if (/^\d+(\.\d+)?$/.test(text)) {
        return Math.round(Number(text) * 1000);
    }
    // An HTTP-date always names a day and month; this also stops Date.parse reading '-5' as a year.
    const date = /[a-z]/i.test(text) ? Date.parse(text) : NaN;
    if (Number.isNaN(date)) {
        return undefined;
    }
    return Math.max(0, date - now());
}

/**
 * Build the error for a non-2xx response, remembering any `Retry-After`.
 * @param {Response} response
 * @param {() => number} now
 * @returns {Promise<OpenRouterError>}
 */
async function httpError(response, now) {
    const error = new OpenRouterError(await readErrorMessage(response), { status: response.status });
    error.retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'), now);
    return error;
}

/**
 * Wrap a fetch failure (no response at all) as a retryable network error.
 * @param {unknown} error
 * @returns {OpenRouterError}
 */
function networkError(error) {
    if (error instanceof OpenRouterError) {
        return error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    return new OpenRouterError(`Could not reach OpenRouter: ${reason}`, { code: 'network' });
}

/**
 * Run one request attempt with a deadline. The attempt's signal is aborted on
 * timeout, and the attempt is abandoned even if the fetch ignores the signal.
 * @template T
 * @param {number} timeoutMs Deadline in milliseconds; 0 or less disables it
 * @param {(signal: AbortSignal) => Promise<T>} attempt
 * @returns {Promise<T>}
 * @throws {OpenRouterError} 'timeout' when the deadline passes
 */
async function withTimeout(timeoutMs, attempt) {
    const controller = new AbortController();
    if (!(timeoutMs > 0)) {
        return await attempt(controller.signal);
    }

    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const error = new OpenRouterError(`OpenRouter did not respond within ${Math.round(timeoutMs / 1000)} s.`, { code: 'timeout' });
            controller.abort(error);
            reject(error);
        }, timeoutMs);
    });
    try {
        return await Promise.race([attempt(controller.signal), deadline]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * @param {unknown} error
 * @returns {boolean} True for retryable statuses and network errors
 */
function isRetryable(error) {
    return error instanceof OpenRouterError
        && (RETRYABLE_STATUSES.has(error.status) || error.code === 'network');
}

/**
 * Run an attempt, retrying retryable failures with exponential backoff plus
 * jitter, or after the server's `Retry-After` when it gives one.
 * @template T
 * @param {() => Promise<T>} attempt
 * @param {object} options
 * @param {number} options.retries Retries after the first attempt
 * @param {number} options.baseDelayMs Backoff before the first retry
 * @param {number} options.maxRetryAfterMs Longest `Retry-After` worth waiting for
 * @param {(ms: number) => Promise<void>} options.sleep
 * @param {() => number} options.random
 * @returns {Promise<T>}
 */
async function withRetries(attempt, { retries, baseDelayMs, maxRetryAfterMs, sleep, random }) {
    for (let retry = 0; ; retry++) {
        try {
            return await attempt();
        } catch (error) {
            if (retry >= retries || !isRetryable(error)) {
                throw error;
            }
            const retryAfter = error.retryAfterMs;
            if (retryAfter !== undefined && retryAfter > maxRetryAfterMs) {
                throw error;
            }
            const delay = retryAfter ?? baseDelayMs * 2 ** retry + Math.floor(random() * baseDelayMs);
            console.warn(`OpenRouter TTS: ${error.status ? `HTTP ${error.status}` : error.code}, retrying in ${delay} ms (${retry + 1}/${retries}).`);
            await sleep(delay);
        }
    }
}

//#####################//
//  Model catalogue    //
//#####################//

/**
 * @typedef {object} SpeechModel
 * @property {string} id Model id, e.g. 'hexgrad/kokoro-82m'
 * @property {string} name Display name (falls back to the id)
 * @property {number | null} pricePerChar Price in USD per input character, or null when unknown
 * @property {boolean} isFree True when the price is zero or the id ends in ':free'
 * @property {string[] | null} voices The model's `supported_voices`, or null when none are reported
 */

/**
 * Parse a `GET /models` response body into speech models, sorted by id.
 * Tolerates missing fields; entries without an id are skipped.
 * @param {any} json Response body, `{ data: [...] }`
 * @returns {SpeechModel[]}
 */
export function parseSpeechModels(json) {
    const entries = Array.isArray(json?.data) ? json.data : [];
    const models = [];
    for (const entry of entries) {
        const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
        if (!id) {
            continue;
        }
        const price = Number.parseFloat(entry?.pricing?.prompt);
        const pricePerChar = Number.isFinite(price) && price >= 0 ? price : null;
        const voices = Array.isArray(entry?.supported_voices)
            ? [...new Set(entry.supported_voices.filter(voice => typeof voice === 'string' && voice.trim()).map(voice => voice.trim()))]
            : [];
        models.push({
            id,
            name: typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id,
            pricePerChar,
            isFree: pricePerChar === 0 || id.endsWith(':free'),
            voices: voices.length > 0 ? voices : null,
        });
    }
    return models.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Format a model's price per 1,000 characters, e.g. '$0.004 / 1K chars' or 'free'.
 * @param {Pick<SpeechModel, 'pricePerChar' | 'isFree'>} model
 * @returns {string}
 */
export function formatPricePer1kChars(model) {
    if (model?.isFree) {
        return 'free';
    }
    if (typeof model?.pricePerChar !== 'number' || !Number.isFinite(model.pricePerChar)) {
        return 'price unknown';
    }
    const per1k = Number((model.pricePerChar * 1000).toPrecision(3));
    return `$${per1k} / 1K chars`;
}

//##################################//
//  Voices and preview language     //
//##################################//

/** Voice id offered for models that report no voices; synthesizing with it omits `voice`. */
export const DEFAULT_VOICE_ID = 'default';

/** Language tag used when a voice id gives no hint. */
export const FALLBACK_LANGUAGE = 'en-US';

/** Custom voices shipped as the default before ticket 03; cleared on load. */
export const LEGACY_DEFAULT_CUSTOM_VOICES = 'af_heart, af_bella, am_adam, bf_emma, bm_george';

/** Language subtags mapped to the tag SillyTavern's getPreviewString knows for them. */
const LANGUAGE_TAGS = {
    en: 'en-US',
    fr: 'fr-FR',
    de: 'de-DE',
    it: 'it-IT',
    es: 'es-ES',
    ru: 'ru-RU',
    pt: 'pt-BR',
    uk: 'uk-UA',
    pl: 'pl-PL',
    cs: 'cs-CZ',
    sk: 'sk-SK',
    hu: 'hu-HU',
    tr: 'tr-TR',
    nl: 'nl-NL',
    sv: 'sv-SE',
    da: 'da-DK',
    ja: 'ja-JP',
    ko: 'ko-KR',
    zh: 'zh-CN',
    ro: 'ro-RO',
    bg: 'bg-BG',
    el: 'el-GR',
    fi: 'fi-FI',
    he: 'he-IL',
    id: 'id-ID',
    ms: 'ms-MY',
    th: 'th-TH',
    vi: 'vi-VN',
    ar: 'ar-SA',
    hi: 'hi-IN',
};

/** Full tags SillyTavern has a preview string for, beyond each language's default region. */
const EXTRA_PREVIEW_TAGS = new Set(['en-GB', 'es-MX']);

/**
 * Whole tokens of a voice id (split on anything but letters and digits) that name a
 * language or region. Two-letter codes are limited to ones unlikely to be name parts.
 */
const TOKEN_TAGS = {
    en: 'en-US', us: 'en-US', american: 'en-US', english: 'en-US',
    gb: 'en-GB', british: 'en-GB',
    fr: 'fr-FR', french: 'fr-FR',
    de: 'de-DE', german: 'de-DE',
    it: 'it-IT', italian: 'it-IT',
    es: 'es-ES', spanish: 'es-ES',
    pt: 'pt-BR', portuguese: 'pt-BR',
    ru: 'ru-RU', russian: 'ru-RU',
    ja: 'ja-JP', jp: 'ja-JP', japanese: 'ja-JP',
    zh: 'zh-CN', cn: 'zh-CN', chinese: 'zh-CN', mandarin: 'zh-CN', cantonese: 'zh-CN',
    ko: 'ko-KR', kr: 'ko-KR', korean: 'ko-KR',
    hi: 'hi-IN', hindi: 'hi-IN',
    nl: 'nl-NL', dutch: 'nl-NL',
    pl: 'pl-PL', polish: 'pl-PL',
    tr: 'tr-TR', turkish: 'tr-TR',
    sv: 'sv-SE', swedish: 'sv-SE',
    da: 'da-DK', danish: 'da-DK',
    fi: 'fi-FI', finnish: 'fi-FI',
    cs: 'cs-CZ', czech: 'cs-CZ',
    ukrainian: 'uk-UA',
    hungarian: 'hu-HU',
    romanian: 'ro-RO',
    bulgarian: 'bg-BG',
    greek: 'el-GR',
    hebrew: 'he-IL',
    indonesian: 'id-ID',
    malay: 'ms-MY',
    thai: 'th-TH',
    vi: 'vi-VN', vietnamese: 'vi-VN',
    ar: 'ar-SA', arabic: 'ar-SA',
};

/** Kokoro's first voice-id letter (the `a` in `af_bella`) mapped to its language. */
const KOKORO_LANGUAGE_TAGS = {
    a: 'en-US',
    b: 'en-GB',
    e: 'es-ES',
    f: 'fr-FR',
    h: 'hi-IN',
    i: 'it-IT',
    j: 'ja-JP',
    p: 'pt-BR',
    z: 'zh-CN',
};

/**
 * Guess a voice's language from its id, as a tag SillyTavern's getPreviewString knows
 * (e.g. 'en-US', 'en-GB', 'fr-FR'). Pure; falls back to FALLBACK_LANGUAGE.
 *
 * Tries, in order: a leading BCP-47 tag ('en-US-Harper:MAI-Voice-2'), a Kokoro id
 * ('af_bella', 'bf_emma'), then any whole token naming a language or region
 * ('aura-2-agathe-fr', 'English_radiant_girl', 'flux-alexis-en', 'gb_oliver').
 * @param {string} voiceId Voice id
 * @returns {string} Language tag
 */
export function guessLanguage(voiceId) {
    const id = String(voiceId ?? '').trim();

    const bcp47 = /^([a-z]{2})[-_]([a-z]{2})(?![a-z])/i.exec(id);
    if (bcp47) {
        const language = bcp47[1].toLowerCase();
        const tag = `${language}-${bcp47[2].toUpperCase()}`;
        if (EXTRA_PREVIEW_TAGS.has(tag)) {
            return tag;
        }
        if (Object.hasOwn(LANGUAGE_TAGS, language)) {
            return LANGUAGE_TAGS[language];
        }
    }

    const kokoro = /^([abefhijpz])[fm]_/i.exec(id);
    if (kokoro) {
        return KOKORO_LANGUAGE_TAGS[kokoro[1].toLowerCase()];
    }

    for (const token of id.toLowerCase().split(/[^a-z0-9]+/)) {
        if (Object.hasOwn(TOKEN_TAGS, token)) {
            return TOKEN_TAGS[token];
        }
    }
    return FALLBACK_LANGUAGE;
}

/**
 * Split the comma-separated custom voices text into trimmed, non-empty, unique ids.
 * @param {string} text Raw custom voices text
 * @returns {string[]}
 */
export function parseCustomVoices(text) {
    const ids = String(text ?? '').split(',').map(voice => voice.trim()).filter(Boolean);
    return [...new Set(ids)];
}

/**
 * The voice ids offered for a model: its catalogue voices, then the custom voices,
 * deduplicated. When the model reports no voices (or isn't in the catalogue), the
 * best-effort DEFAULT_VOICE_ID entry is appended.
 * @param {string[] | null | undefined} catalogueVoices The model's catalogue voices, or null
 * @param {string} customVoices Raw comma-separated custom voices text
 * @returns {string[]}
 */
export function buildVoiceIds(catalogueVoices, customVoices) {
    const catalogue = Array.isArray(catalogueVoices) ? catalogueVoices : [];
    const ids = new Set([...catalogue, ...parseCustomVoices(customVoices)]);
    if (catalogue.length === 0) {
        ids.add(DEFAULT_VOICE_ID);
    }
    return [...ids];
}

/**
 * The `voice` to send for a chosen voice id: undefined (so `voice` is omitted) for the
 * best-effort DEFAULT_VOICE_ID entry, unless the model's catalogue has a voice by that name.
 * @param {string} voiceId Chosen voice id
 * @param {string[] | null | undefined} catalogueVoices The model's catalogue voices, or null
 * @returns {string | undefined}
 */
export function voiceForRequest(voiceId, catalogueVoices) {
    const catalogueHasDefault = Array.isArray(catalogueVoices) && catalogueVoices.includes(DEFAULT_VOICE_ID);
    if (voiceId === DEFAULT_VOICE_ID && !catalogueHasDefault) {
        return undefined;
    }
    return voiceId;
}

/**
 * Clear saved custom voices that still hold the pre-ticket-03 default.
 * @param {unknown} customVoices Saved custom voices
 * @returns {string} The custom voices to keep
 */
export function migrateCustomVoices(customVoices) {
    const text = String(customVoices ?? '');
    return text === LEGACY_DEFAULT_CUSTOM_VOICES ? '' : text;
}
