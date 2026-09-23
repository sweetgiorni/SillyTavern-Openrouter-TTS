import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenRouterClient, OpenRouterError } from '../openrouter-client.js';

/**
 * Fake fetch that records calls and replies with the given Response.
 * @param {() => Response} reply
 */
function fakeFetch(reply) {
    const calls = [];
    const fetch = async (url, init) => {
        calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined });
        return reply();
    };
    return { fetch, calls };
}

const audio = () => new Response(new Uint8Array([0x49, 0x44, 0x33]), {
    status: 200,
    headers: { 'Content-Type': 'audio/mpeg' },
});

const baseRequest = { apiKey: 'sk-or-test', model: 'hexgrad/kokoro-82m', input: 'Hello there.' };

describe('synthesize', () => {
    it('posts an OpenAI-style speech request to OpenRouter', async () => {
        const { fetch, calls } = fakeFetch(audio);
        const client = createOpenRouterClient({ fetch });

        await client.synthesize({ ...baseRequest, voice: 'af_heart' });

        assert.equal(calls.length, 1);
        const [{ url, init, body }] = calls;
        assert.equal(url, 'https://openrouter.ai/api/v1/audio/speech');
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['Authorization'], 'Bearer sk-or-test');
        assert.equal(init.headers['Content-Type'], 'application/json');
        assert.equal(init.headers['HTTP-Referer'], 'https://sillytavern.app');
        assert.equal(init.headers['X-Title'], 'SillyTavern');
        assert.deepEqual(body, {
            model: 'hexgrad/kokoro-82m',
            input: 'Hello there.',
            response_format: 'mp3',
            voice: 'af_heart',
        });
    });

    it('omits voice when none is given', async () => {
        const { fetch, calls } = fakeFetch(audio);
        const client = createOpenRouterClient({ fetch });

        await client.synthesize({ ...baseRequest, voice: '' });

        assert.equal('voice' in calls[0].body, false);
    });

    it('honours a custom base URL', async () => {
        const { fetch, calls } = fakeFetch(audio);
        const client = createOpenRouterClient({ fetch, baseUrl: 'http://localhost:9999/v1/' });

        await client.synthesize(baseRequest);

        assert.equal(calls[0].url, 'http://localhost:9999/v1/audio/speech');
    });

    it('returns the upstream audio response untouched on success', async () => {
        const upstream = audio();
        const client = createOpenRouterClient({ fetch: async () => upstream });

        const response = await client.synthesize(baseRequest);

        assert.equal(response, upstream);
        assert.equal(response.headers.get('Content-Type'), 'audio/mpeg');
    });

    it('rejects without a request when the API key is missing', async () => {
        const { fetch, calls } = fakeFetch(audio);
        const client = createOpenRouterClient({ fetch });

        await assert.rejects(
            client.synthesize({ ...baseRequest, apiKey: '' }),
            error => error instanceof OpenRouterError && error.code === 'missing_key',
        );
        assert.equal(calls.length, 0);
    });

    it('surfaces OpenRouter\'s JSON error message and status', async () => {
        const client = createOpenRouterClient({
            fetch: async () => Response.json(
                { error: { code: 402, message: 'Insufficient credits. Add more using https://openrouter.ai/credits' } },
                { status: 402 },
            ),
        });

        await assert.rejects(client.synthesize(baseRequest), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.status, 402);
            assert.match(error.message, /Insufficient credits/);
            return true;
        });
    });

    it('falls back to the response text for non-JSON errors', async () => {
        const client = createOpenRouterClient({
            fetch: async () => new Response('upstream exploded', { status: 502, statusText: 'Bad Gateway' }),
            sleep: async () => {},
        });

        await assert.rejects(client.synthesize(baseRequest), error => {
            assert.equal(error.status, 502);
            assert.equal(error.message, 'upstream exploded');
            return true;
        });
    });

    it('falls back to the status line when the error body is empty', async () => {
        const client = createOpenRouterClient({
            fetch: async () => new Response('', { status: 503, statusText: 'Service Unavailable' }),
            sleep: async () => {},
        });

        await assert.rejects(client.synthesize(baseRequest), error => {
            assert.equal(error.message, 'Service Unavailable');
            return true;
        });
    });
});
