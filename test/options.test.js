import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clampSpeed, createOpenRouterClient, parseProviderOptions } from '../openrouter-client.js';

/**
 * Fake fetch that records request bodies and replies with a small MP3-ish response.
 */
function fakeFetch() {
    const calls = [];
    const fetch = async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
        });
    };
    return { fetch, calls };
}

const baseRequest = { apiKey: 'sk-or-test', model: 'hexgrad/kokoro-82m', input: 'Hello there.' };

/**
 * Run one synthesize call and return the posted JSON body.
 * @param {object} extra Extra request fields
 */
async function bodyFor(extra) {
    const { fetch, calls } = fakeFetch();
    await createOpenRouterClient({ fetch }).synthesize({ ...baseRequest, ...extra });
    return calls[0].body;
}

describe('synthesize speed', () => {
    it('sends speed when it is not 1', async () => {
        assert.equal((await bodyFor({ speed: 1.5 })).speed, 1.5);
        assert.equal((await bodyFor({ speed: 0.5 })).speed, 0.5);
    });

    it('omits speed when it is 1 or missing', async () => {
        assert.equal('speed' in await bodyFor({ speed: 1 }), false);
        assert.equal('speed' in await bodyFor({}), false);
        assert.equal('speed' in await bodyFor({ speed: NaN }), false);
    });

    it('clamps out-of-range speed', async () => {
        assert.equal((await bodyFor({ speed: 10 })).speed, 4);
        assert.equal((await bodyFor({ speed: 0.1 })).speed, 0.25);
    });
});

describe('synthesize provider options', () => {
    it('sends provider options unchanged as provider', async () => {
        const providerOptions = { options: { openai: { instructions: 'Speak warmly' } } };
        const body = await bodyFor({ providerOptions });
        assert.deepEqual(body.provider, providerOptions);
    });

    it('omits provider when options are missing or not an object', async () => {
        assert.equal('provider' in await bodyFor({}), false);
        assert.equal('provider' in await bodyFor({ providerOptions: undefined }), false);
        assert.equal('provider' in await bodyFor({ providerOptions: null }), false);
        assert.equal('provider' in await bodyFor({ providerOptions: [1, 2] }), false);
        assert.equal('provider' in await bodyFor({ providerOptions: 'text' }), false);
    });
});

describe('clampSpeed', () => {
    it('clamps to 0.25–4 and defaults non-numbers to 1', () => {
        assert.equal(clampSpeed(2), 2);
        assert.equal(clampSpeed('1.25'), 1.25);
        assert.equal(clampSpeed(0), 0.25);
        assert.equal(clampSpeed(99), 4);
        assert.equal(clampSpeed('fast'), 1);
        assert.equal(clampSpeed(''), 1);
        assert.equal(clampSpeed(undefined), 1);
    });
});

describe('parseProviderOptions', () => {
    it('parses a JSON object', () => {
        const result = parseProviderOptions('{ "options": { "openai": { "instructions": "Speak warmly" } } }');
        assert.deepEqual(result, { ok: true, value: { options: { openai: { instructions: 'Speak warmly' } } } });
    });

    it('treats empty or whitespace text as valid with no value', () => {
        assert.deepEqual(parseProviderOptions(''), { ok: true, value: undefined });
        assert.deepEqual(parseProviderOptions('   \n'), { ok: true, value: undefined });
        assert.deepEqual(parseProviderOptions(undefined), { ok: true, value: undefined });
    });

    it('rejects invalid JSON', () => {
        const result = parseProviderOptions('{ "options": ');
        assert.equal(result.ok, false);
        assert.match(result.error, /Invalid JSON/);
    });

    it('rejects non-object JSON values', () => {
        const cases = [['[1, 2]', 'an array'], ['42', 'a number'], ['null', 'null'], ['"hi"', 'a string'], ['true', 'a boolean']];
        for (const [text, kind] of cases) {
            const result = parseProviderOptions(text);
            assert.equal(result.ok, false, text);
            assert.match(result.error, new RegExp(`not ${kind}`), text);
        }
    });
});
