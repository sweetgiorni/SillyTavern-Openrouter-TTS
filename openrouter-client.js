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
     * @returns {Promise<Response>} The audio response (2xx only)
     */
    async function synthesize({ apiKey, model, input, voice }) {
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
        const response = await doFetch(`${base}/models?output_modalities=speech`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal,
        });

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

    return { synthesize, listSpeechModels };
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
