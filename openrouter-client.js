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
 */
export function createOpenRouterClient({ fetch: fetchImpl, baseUrl = OPENROUTER_BASE_URL } = {}) {
    const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
    const base = baseUrl.replace(/\/+$/, '');

    /**
     * Synthesize speech.
     * @param {object} request
     * @param {string} request.apiKey OpenRouter API key
     * @param {string} request.model Speech model id, e.g. 'hexgrad/kokoro-82m'
     * @param {string} request.input Text to speak
     * @param {string} [request.voice] Voice id; omitted from the request when empty
     * @param {number} [request.speed] Playback speed, clamped to 0.25–4; omitted when 1 or not a number
     * @param {object} [request.providerOptions] Parsed provider options, sent as `provider`; omitted unless a plain object
     * @returns {Promise<Response>} The audio response (2xx only)
     */
    async function synthesize({ apiKey, model, input, voice, speed, providerOptions }) {
        if (!apiKey) {
            throw new OpenRouterError('No OpenRouter API key configured.', { code: 'missing_key' });
        }
        if (!model) {
            throw new OpenRouterError('No OpenRouter model selected.', { code: 'missing_model' });
        }

        const body = {
            model,
            input: input ?? '',
            response_format: 'mp3',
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

        const response = await doFetch(`${base}/audio/speech`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                ...ATTRIBUTION_HEADERS,
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            throw new OpenRouterError(await readErrorMessage(response), { status: response.status });
        }

        return response;
    }

    return { synthesize };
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
