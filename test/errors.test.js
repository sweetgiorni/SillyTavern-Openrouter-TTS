import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenRouterClient, OpenRouterError, parseRetryAfter } from '../openrouter-client.js';

const ascii = text => [...text].map(char => char.charCodeAt(0));

const MP3 = new Uint8Array([...ascii('ID3'), 0x04, 0x00, 0x00]);
const WAV = new Uint8Array([...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('WAVE'), ...ascii('fmt ')]);
const OGG = new Uint8Array([...ascii('OggS'), 0x00, 0x02]);
const PCM = new Uint8Array([0x01, 0x00, 0xFF, 0x7F, 0x00, 0x80, 0x10, 0x20]);

const baseRequest = { apiKey: 'sk-or-test', model: 'hexgrad/kokoro-82m', input: 'Hello there.', voice: 'af_heart' };

/**
 * @param {Uint8Array|string} body
 * @param {string} contentType
 * @param {Record<string, string>} [headers]
 */
const audio = (body, contentType, headers = {}) => new Response(body, {
    status: 200,
    headers: { 'Content-Type': contentType, ...headers },
});

/**
 * @param {number} status
 * @param {Record<string, string>} [headers]
 */
const failure = (status, headers = {}) => Response.json(
    { error: { code: status, message: `Upstream said ${status}` } },
    { status, headers },
);

/**
 * Client whose fake fetch plays the given replies in order (the last one repeats)
 * and whose sleep records delays instead of waiting.
 * @param {Array<Response | Error | (() => Response)>} replies
 * @param {object} [options] Extra client options
 */
function scriptedClient(replies, options = {}) {
    const calls = [];
    const delays = [];
    const fetch = async (url, init) => {
        calls.push({ url, init });
        const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
        if (reply instanceof Error) {
            throw reply;
        }
        return typeof reply === 'function' ? reply() : reply.clone();
    };
    const client = createOpenRouterClient({
        fetch,
        sleep: async ms => { delays.push(ms); },
        random: () => 0,
        ...options,
    });
    return { client, calls, delays };
}

/**
 * Silence and capture console output of the given level for one test.
 * @param {import('node:test').TestContext} t
 * @param {'warn' | 'debug'} level
 */
function captureConsole(t, level) {
    return t.mock.method(console, level, () => {});
}

describe('timeouts', () => {
    it('throws a timeout error when the response takes too long', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let signal;
        const client = createOpenRouterClient({
            fetch: (url, init) => {
                signal = init.signal;
                return new Promise(() => {});
            },
        });

        const pending = client.synthesize(baseRequest);
        await Promise.resolve();
        t.mock.timers.tick(60000);

        await assert.rejects(pending, error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.code, 'timeout');
            return true;
        });
        assert.equal(signal.aborted, true);
    });

    it('does not time out before the limit', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let respond;
        const client = createOpenRouterClient({
            fetch: () => new Promise(resolve => { respond = resolve; }),
            timeoutMs: 1000,
        });

        const pending = client.synthesize(baseRequest);
        await Promise.resolve();
        t.mock.timers.tick(999);
        respond(audio(MP3, 'audio/mpeg'));

        const response = await pending;
        assert.equal(response.status, 200);
    });

    it('does not retry a timeout', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let calls = 0;
        const client = createOpenRouterClient({
            fetch: () => { calls++; return new Promise(() => {}); },
            timeoutMs: 10,
            sleep: async () => {},
        });

        const pending = client.synthesize(baseRequest);
        await Promise.resolve();
        t.mock.timers.tick(10);

        await assert.rejects(pending, { code: 'timeout' });
        assert.equal(calls, 1);
    });

    it('maps a catalogue timeout signal to a timeout error', async () => {
        const client = createOpenRouterClient({
            fetch: async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); },
        });

        await assert.rejects(client.listSpeechModels({ signal: AbortSignal.timeout(15000) }), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.code, 'timeout');
            return true;
        });
    });
});

describe('retries', () => {
    for (const status of [429, 502, 503, 524, 529]) {
        it(`retries HTTP ${status} and succeeds`, async t => {
            captureConsole(t, 'warn');
            const { client, calls } = scriptedClient([failure(status), audio(MP3, 'audio/mpeg')]);

            const response = await client.synthesize(baseRequest);

            assert.equal(response.status, 200);
            assert.equal(calls.length, 2);
        });
    }

    for (const status of [400, 401, 402, 403]) {
        it(`never retries HTTP ${status}`, async () => {
            const { client, calls, delays } = scriptedClient([failure(status), audio(MP3, 'audio/mpeg')]);

            await assert.rejects(client.synthesize(baseRequest), error => {
                assert.equal(error.status, status);
                assert.equal(error.message, `Upstream said ${status}`);
                return true;
            });
            assert.equal(calls.length, 1);
            assert.deepEqual(delays, []);
        });
    }

    it('gives up after 2 retries and throws the last error', async t => {
        captureConsole(t, 'warn');
        const { client, calls } = scriptedClient([failure(503)]);

        await assert.rejects(client.synthesize(baseRequest), { status: 503, message: 'Upstream said 503' });
        assert.equal(calls.length, 3);
    });

    it('backs off exponentially with jitter', async t => {
        captureConsole(t, 'warn');
        const { client, delays } = scriptedClient([failure(502)], { random: () => 0.5 });

        await assert.rejects(client.synthesize(baseRequest));
        assert.deepEqual(delays, [500 + 250, 1000 + 250]);
    });

    it('honours a Retry-After in seconds', async t => {
        captureConsole(t, 'warn');
        const { client, delays } = scriptedClient([failure(429, { 'Retry-After': '3' }), audio(MP3, 'audio/mpeg')]);

        await client.synthesize(baseRequest);
        assert.deepEqual(delays, [3000]);
    });

    it('honours a Retry-After HTTP-date', async t => {
        captureConsole(t, 'warn');
        const now = Date.parse('Wed, 23 Sep 2026 12:00:00 GMT');
        const { client, delays } = scriptedClient(
            [failure(503, { 'Retry-After': 'Wed, 23 Sep 2026 12:00:05 GMT' }), audio(MP3, 'audio/mpeg')],
            { now: () => now },
        );

        await client.synthesize(baseRequest);
        assert.deepEqual(delays, [5000]);
    });

    it('fails at once when Retry-After is longer than it will wait', async () => {
        const { client, calls, delays } = scriptedClient([failure(429, { 'Retry-After': '3600' })]);

        await assert.rejects(client.synthesize(baseRequest), { status: 429 });
        assert.equal(calls.length, 1);
        assert.deepEqual(delays, []);
    });

    it('retries network errors', async t => {
        captureConsole(t, 'warn');
        const { client, calls } = scriptedClient([new TypeError('fetch failed'), audio(MP3, 'audio/mpeg')]);

        const response = await client.synthesize(baseRequest);

        assert.equal(response.status, 200);
        assert.equal(calls.length, 2);
    });

    it('throws a network error when the network never recovers', async t => {
        captureConsole(t, 'warn');
        const { client, calls } = scriptedClient([new TypeError('fetch failed')]);

        await assert.rejects(client.synthesize(baseRequest), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.code, 'network');
            assert.match(error.message, /fetch failed/);
            return true;
        });
        assert.equal(calls.length, 3);
    });

    it('can be disabled with retries: 0', async () => {
        const { client, calls } = scriptedClient([failure(503)], { retries: 0 });

        await assert.rejects(client.synthesize(baseRequest), { status: 503 });
        assert.equal(calls.length, 1);
    });
});

describe('parseRetryAfter', () => {
    const now = () => Date.parse('Wed, 23 Sep 2026 12:00:00 GMT');

    it('reads delta seconds', () => {
        assert.equal(parseRetryAfter('0', now), 0);
        assert.equal(parseRetryAfter('2', now), 2000);
        assert.equal(parseRetryAfter(' 1.5 ', now), 1500);
    });

    it('reads an HTTP-date relative to the clock, never negative', () => {
        assert.equal(parseRetryAfter('Wed, 23 Sep 2026 12:00:10 GMT', now), 10000);
        assert.equal(parseRetryAfter('Wed, 23 Sep 2026 11:59:00 GMT', now), 0);
    });

    it('ignores missing or invalid values', () => {
        assert.equal(parseRetryAfter(null, now), undefined);
        assert.equal(parseRetryAfter('', now), undefined);
        assert.equal(parseRetryAfter('soon', now), undefined);
        assert.equal(parseRetryAfter('-5', now), undefined);
    });
});

describe('response validation', () => {
    it('throws on a 2xx with an empty body', async () => {
        const { client, calls } = scriptedClient([audio(new Uint8Array(), 'audio/mpeg')]);

        await assert.rejects(client.synthesize(baseRequest), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.code, 'empty_audio');
            return true;
        });
        assert.equal(calls.length, 1);
    });

    it('throws a mismatch when both the header and the bytes disagree with the request', async () => {
        const { client, calls } = scriptedClient([audio(MP3, 'audio/mpeg')]);

        await assert.rejects(client.synthesize({ ...baseRequest, format: 'wav' }), error => {
            assert.ok(error instanceof OpenRouterError);
            assert.equal(error.code, 'mismatch');
            assert.match(error.message, /mp3.*wav/);
            return true;
        });
        assert.equal(calls.length, 1);
    });

    it('throws a mismatch for a JSON body labelled as JSON', async () => {
        const { client } = scriptedClient([audio('{"error":"nope"}', 'application/json')]);

        await assert.rejects(client.synthesize({ ...baseRequest, format: 'mp3' }), { code: 'mismatch' });
    });

    it('maps opus to ogg: an Ogg response to an opus request is fine', async () => {
        const { client } = scriptedClient([audio(OGG, 'audio/ogg')]);

        const response = await client.synthesize({ ...baseRequest, format: 'opus' });

        assert.equal(response.headers.get('Content-Type'), 'audio/ogg');
    });

    it('throws a mismatch for mp3 audio returned to an opus request', async () => {
        const { client } = scriptedClient([audio(MP3, 'audio/mpeg')]);

        await assert.rejects(client.synthesize({ ...baseRequest, format: 'opus' }), { code: 'mismatch' });
    });

    it('lets the bytes win when only the header disagrees, and warns', async t => {
        const warn = captureConsole(t, 'warn');
        const { client } = scriptedClient([audio(WAV, 'audio/mpeg')]);

        const response = await client.synthesize({ ...baseRequest, format: 'wav' });

        assert.equal(response.headers.get('Content-Type'), 'audio/wav');
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), WAV);
        assert.equal(warn.mock.callCount(), 1);
    });

    it('lets the bytes win when only the bytes disagree, and warns', async t => {
        const warn = captureConsole(t, 'warn');
        const { client } = scriptedClient([audio(MP3, 'audio/wav')]);

        const response = await client.synthesize({ ...baseRequest, format: 'wav' });

        assert.equal(response.headers.get('Content-Type'), 'audio/mpeg');
        assert.equal(warn.mock.callCount(), 1);
    });

    it('does not call headerless bytes a mismatch when the header says audio/pcm', async () => {
        const { client } = scriptedClient([audio(PCM, 'audio/pcm')]);

        const response = await client.synthesize({ ...baseRequest, format: 'mp3' });

        assert.equal(response.headers.get('Content-Type'), 'audio/wav');
    });

    it('does not call headerless bytes a mismatch when pcm was requested', async () => {
        const { client } = scriptedClient([audio(PCM, 'application/octet-stream')]);

        const response = await client.synthesize({ ...baseRequest, format: 'pcm' });

        assert.equal(response.headers.get('Content-Type'), 'audio/wav');
    });

    it('throws a mismatch for a compressed container returned to a pcm request with a matching container header', async () => {
        const { client } = scriptedClient([audio(OGG, 'audio/ogg')]);

        await assert.rejects(client.synthesize({ ...baseRequest, format: 'pcm' }), { code: 'mismatch' });
    });
});

describe('generation id', () => {
    it('logs X-Generation-Id at debug level with the model, voice and format', async t => {
        const debug = captureConsole(t, 'debug');
        const { client } = scriptedClient([audio(MP3, 'audio/mpeg', { 'X-Generation-Id': 'gen-abc' })]);

        await client.synthesize({ ...baseRequest, format: 'mp3' });

        assert.equal(debug.mock.callCount(), 1);
        const [line] = debug.mock.calls[0].arguments;
        assert.match(line, /gen-abc/);
        assert.match(line, /hexgrad\/kokoro-82m/);
        assert.match(line, /af_heart/);
        assert.match(line, /mp3/);
    });

    it('logs nothing when there is no generation id', async t => {
        const debug = captureConsole(t, 'debug');
        const { client } = scriptedClient([audio(MP3, 'audio/mpeg')]);

        await client.synthesize(baseRequest);

        assert.equal(debug.mock.callCount(), 0);
    });
});
