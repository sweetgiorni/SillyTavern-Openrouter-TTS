import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenRouterClient, formatPricePer1kChars, OpenRouterError } from '../openrouter-client.js';

/**
 * Fake fetch that records calls and replies with the given Response.
 * @param {() => Response} reply
 */
function fakeFetch(reply) {
    const calls = [];
    const fetch = async (url, init) => {
        calls.push({ url, init });
        return reply();
    };
    return { fetch, calls };
}

/**
 * JSON response helper.
 * @param {any} body
 * @param {number} [status]
 */
const json = (body, status = 200) => () => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
});

// Handwritten excerpt in the shape of the live /models?output_modalities=speech response.
const catalogue = {
    data: [
        {
            id: 'hexgrad/kokoro-82m',
            name: 'Kokoro 82M',
            pricing: { prompt: '0.000004', completion: '0' },
            architecture: { output_modalities: ['speech'] },
            supported_voices: ['af_alloy', 'af_bella', 'am_adam'],
        },
        {
            id: 'deepgram/flux-tts:free',
            name: 'Deepgram: Flux TTS (free)',
            pricing: { prompt: '0.00003', completion: '0' },
            architecture: { output_modalities: ['speech'] },
            supported_voices: ['aura-2-thalia-en', 'aura-2-agathe-fr'],
        },
        {
            id: 'fishaudio/s1',
            name: 'Fish Audio: S1',
            pricing: { prompt: '0.000015', completion: '0' },
            architecture: { output_modalities: ['speech'] },
            supported_voices: null,
        },
        {
            id: 'canopylabs/orpheus-3b',
            name: 'Orpheus 3B',
            pricing: { prompt: '0', completion: '0' },
            architecture: { output_modalities: ['speech'] },
            supported_voices: ['tara', 'leo'],
        },
    ],
};

describe('listSpeechModels', () => {
    it('fetches the public speech catalogue without auth', async () => {
        const { fetch, calls } = fakeFetch(json(catalogue));
        const client = createOpenRouterClient({ fetch });

        await client.listSpeechModels();

        assert.equal(calls.length, 1);
        const [{ url, init }] = calls;
        assert.equal(url, 'https://openrouter.ai/api/v1/models?output_modalities=speech');
        assert.equal(init.method, 'GET');
        const headerNames = Object.keys(init.headers ?? {}).map(name => name.toLowerCase());
        assert.equal(headerNames.includes('authorization'), false);
    });

    it('honours a custom base URL', async () => {
        const { fetch, calls } = fakeFetch(json(catalogue));
        const client = createOpenRouterClient({ fetch, baseUrl: 'http://localhost:9999/v1/' });

        await client.listSpeechModels();

        assert.equal(calls[0].url, 'http://localhost:9999/v1/models?output_modalities=speech');
    });

    it('returns models sorted by id', async () => {
        const client = createOpenRouterClient(fakeFetch(json(catalogue)));

        const models = await client.listSpeechModels();

        assert.deepEqual(models.map(model => model.id), [
            'canopylabs/orpheus-3b',
            'deepgram/flux-tts:free',
            'fishaudio/s1',
            'hexgrad/kokoro-82m',
        ]);
    });

    it('maps name, price per character and voices', async () => {
        const client = createOpenRouterClient(fakeFetch(json(catalogue)));

        const models = await client.listSpeechModels();

        assert.deepEqual(models.find(model => model.id === 'hexgrad/kokoro-82m'), {
            id: 'hexgrad/kokoro-82m',
            name: 'Kokoro 82M',
            pricePerChar: 0.000004,
            isFree: false,
            voices: ['af_alloy', 'af_bella', 'am_adam'],
        });
    });

    it('marks zero-priced and :free models as free', async () => {
        const client = createOpenRouterClient(fakeFetch(json(catalogue)));

        const models = await client.listSpeechModels();
        const free = Object.fromEntries(models.map(model => [model.id, model.isFree]));

        assert.deepEqual(free, {
            'canopylabs/orpheus-3b': true,
            'deepgram/flux-tts:free': true,
            'fishaudio/s1': false,
            'hexgrad/kokoro-82m': false,
        });
    });

    it('reports null voices when the model lists none', async () => {
        const client = createOpenRouterClient(fakeFetch(json({
            data: [
                { id: 'fishaudio/s1', supported_voices: null },
                { id: 'a/empty', supported_voices: [] },
                { id: 'b/missing' },
            ],
        })));

        const models = await client.listSpeechModels();

        assert.deepEqual(models.map(model => model.voices), [null, null, null]);
    });

    it('tolerates missing fields', async () => {
        const client = createOpenRouterClient(fakeFetch(json({
            data: [
                { id: 'x/bare' },
                { id: 'y/bad-price', name: '', pricing: { prompt: 'n/a' }, supported_voices: ['v1', '', 7, 'v1'] },
                { name: 'No id, skipped' },
                null,
            ],
        })));

        const models = await client.listSpeechModels();

        assert.deepEqual(models, [
            { id: 'x/bare', name: 'x/bare', pricePerChar: null, isFree: false, voices: null },
            { id: 'y/bad-price', name: 'y/bad-price', pricePerChar: null, isFree: false, voices: ['v1'] },
        ]);
    });

    it('returns an empty list when data is missing', async () => {
        const client = createOpenRouterClient(fakeFetch(json({})));

        assert.deepEqual(await client.listSpeechModels(), []);
    });

    it('throws an OpenRouterError on a non-2xx response', async () => {
        const client = createOpenRouterClient(fakeFetch(json({ error: { code: 503, message: 'Service unavailable' } }, 503)));

        await assert.rejects(client.listSpeechModels(), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.status, 503);
            assert.equal(error.message, 'Service unavailable');
            return true;
        });
    });

    it('throws an OpenRouterError when the body is not JSON', async () => {
        const client = createOpenRouterClient(fakeFetch(() => new Response('<html>oops</html>', { status: 200 })));

        await assert.rejects(client.listSpeechModels(), OpenRouterError);
    });

    it('passes an abort signal through to fetch', async () => {
        const { fetch, calls } = fakeFetch(json(catalogue));
        const client = createOpenRouterClient({ fetch });
        const controller = new AbortController();

        await client.listSpeechModels({ signal: controller.signal });

        assert.equal(calls[0].init.signal, controller.signal);
    });
});

describe('formatPricePer1kChars', () => {
    it('formats the price per 1,000 characters', () => {
        assert.equal(formatPricePer1kChars({ pricePerChar: 0.000004, isFree: false }), '$0.004 / 1K chars');
        assert.equal(formatPricePer1kChars({ pricePerChar: 0.000015, isFree: false }), '$0.015 / 1K chars');
    });

    it('says free for free models', () => {
        assert.equal(formatPricePer1kChars({ pricePerChar: 0.00003, isFree: true }), 'free');
        assert.equal(formatPricePer1kChars({ pricePerChar: 0, isFree: true }), 'free');
    });

    it('says the price is unknown when missing', () => {
        assert.equal(formatPricePer1kChars({ pricePerChar: null, isFree: false }), 'price unknown');
    });
});
