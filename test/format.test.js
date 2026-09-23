import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    createOpenRouterClient,
    parseAudioContentType,
    pcmToWav,
    sniffAudioFormat,
} from '../openrouter-client.js';

const ascii = text => [...text].map(char => char.charCodeAt(0));

// Minimal leading bytes for each container.
const FIXTURES = {
    mp3Id3: new Uint8Array([...ascii('ID3'), 0x04, 0x00, 0x00]),
    mp3FrameSync: new Uint8Array([0xFF, 0xFB, 0x90, 0x64]), // MPEG-1 Layer III
    wav: new Uint8Array([...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('WAVE'), ...ascii('fmt ')]),
    ogg: new Uint8Array([...ascii('OggS'), 0x00, 0x02]),
    flac: new Uint8Array([...ascii('fLaC'), 0x00, 0x00, 0x00, 0x22]),
    aac: new Uint8Array([0xFF, 0xF1, 0x50, 0x80]), // ADTS, MPEG-4, layer 0
    pcm: new Uint8Array([0x01, 0x00, 0xFF, 0x7F, 0x00, 0x80, 0x10, 0x20]),
};

/**
 * @param {Uint8Array} bytes
 * @param {string} contentType
 */
const audioResponse = (bytes, contentType) => new Response(bytes, {
    status: 200,
    headers: { 'Content-Type': contentType, 'X-Generation-Id': 'gen-123' },
});

const baseRequest = { apiKey: 'sk-or-test', model: 'hexgrad/kokoro-82m', input: 'Hello there.' };

/**
 * Client whose fake fetch records request bodies and returns the given response.
 * @param {() => Response} reply
 */
function clientReturning(reply) {
    const bodies = [];
    const client = createOpenRouterClient({
        fetch: async (_url, init) => {
            bodies.push(JSON.parse(init.body));
            return reply();
        },
    });
    return { client, bodies };
}

/**
 * Decode the WAV header fields that matter for playback.
 * @param {Uint8Array} wav
 */
function readWavHeader(wav) {
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const text = (offset, length) => String.fromCharCode(...wav.subarray(offset, offset + length));
    return {
        riff: text(0, 4),
        riffSize: view.getUint32(4, true),
        wave: text(8, 4),
        fmt: text(12, 4),
        fmtSize: view.getUint32(16, true),
        audioFormat: view.getUint16(20, true),
        channels: view.getUint16(22, true),
        sampleRate: view.getUint32(24, true),
        byteRate: view.getUint32(28, true),
        blockAlign: view.getUint16(32, true),
        bitsPerSample: view.getUint16(34, true),
        data: text(36, 4),
        dataSize: view.getUint32(40, true),
    };
}

describe('sniffAudioFormat', () => {
    const cases = [
        ['mp3 with an ID3 tag', FIXTURES.mp3Id3, 'mp3'],
        ['mp3 starting on a frame sync', FIXTURES.mp3FrameSync, 'mp3'],
        ['RIFF/WAVE', FIXTURES.wav, 'wav'],
        ['Ogg (opus)', FIXTURES.ogg, 'ogg'],
        ['FLAC', FIXTURES.flac, 'flac'],
        ['ADTS AAC', FIXTURES.aac, 'aac'],
        ['headerless PCM', FIXTURES.pcm, 'pcm'],
        ['an empty buffer', new Uint8Array(), 'pcm'],
    ];
    for (const [label, bytes, expected] of cases) {
        it(`recognises ${label}`, () => {
            assert.equal(sniffAudioFormat(bytes), expected);
        });
    }

    it('accepts an ArrayBuffer', () => {
        assert.equal(sniffAudioFormat(FIXTURES.flac.buffer), 'flac');
    });

    it('does not mistake a RIFF file of another type for WAV', () => {
        const avi = new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('AVI ')]);
        assert.equal(sniffAudioFormat(avi), 'pcm');
    });
});

describe('parseAudioContentType', () => {
    it('reads rate and channels from an audio/pcm header', () => {
        assert.deepEqual(parseAudioContentType('audio/pcm; rate=24000; channels=1'), {
            mime: 'audio/pcm',
            rate: 24000,
            channels: 1,
        });
    });

    it('returns just the MIME type when there are no parameters', () => {
        assert.deepEqual(parseAudioContentType('audio/mpeg'), { mime: 'audio/mpeg' });
    });

    it('is case- and whitespace-insensitive and ignores other or invalid parameters', () => {
        assert.deepEqual(parseAudioContentType(' Audio/PCM ;RATE=16000;channels=abc; codec=x '), {
            mime: 'audio/pcm',
            rate: 16000,
        });
    });

    it('tolerates a missing header', () => {
        assert.deepEqual(parseAudioContentType(null), { mime: '' });
        assert.deepEqual(parseAudioContentType(undefined), { mime: '' });
    });
});

describe('pcmToWav', () => {
    it('writes a 44-byte RIFF header for mono 16-bit PCM', () => {
        const wav = pcmToWav(FIXTURES.pcm, { sampleRate: 24000 });

        assert.equal(wav.length, 44 + FIXTURES.pcm.length);
        assert.deepEqual(readWavHeader(wav), {
            riff: 'RIFF',
            riffSize: 36 + FIXTURES.pcm.length,
            wave: 'WAVE',
            fmt: 'fmt ',
            fmtSize: 16,
            audioFormat: 1,
            channels: 1,
            sampleRate: 24000,
            byteRate: 48000,
            blockAlign: 2,
            bitsPerSample: 16,
            data: 'data',
            dataSize: FIXTURES.pcm.length,
        });
        assert.deepEqual(wav.subarray(44), FIXTURES.pcm);
    });

    it('computes byte rate and block align for stereo', () => {
        const header = readWavHeader(pcmToWav(FIXTURES.pcm, { sampleRate: 44100, channels: 2 }));

        assert.equal(header.channels, 2);
        assert.equal(header.sampleRate, 44100);
        assert.equal(header.byteRate, 44100 * 4);
        assert.equal(header.blockAlign, 4);
    });

    it('drops a trailing partial sample frame', () => {
        const wav = pcmToWav(new Uint8Array([1, 2, 3]), { sampleRate: 8000 });
        const header = readWavHeader(wav);

        assert.equal(wav.length, 46);
        assert.equal(header.dataSize, 2);
        assert.equal(header.riffSize, 38);
    });
});

describe('synthesize output formats', () => {
    it('sends response_format mp3 by default', async () => {
        const { client, bodies } = clientReturning(() => audioResponse(FIXTURES.mp3Id3, 'audio/mpeg'));

        await client.synthesize(baseRequest);

        assert.equal(bodies[0].response_format, 'mp3');
    });

    it('sends the requested format', async () => {
        const { client, bodies } = clientReturning(() => audioResponse(FIXTURES.flac, 'audio/flac'));

        await client.synthesize({ ...baseRequest, format: 'flac' });

        assert.equal(bodies[0].response_format, 'flac');
    });

    it('wraps audio/pcm as WAV using the rate and channels from the Content-Type', async () => {
        const { client } = clientReturning(() => audioResponse(FIXTURES.pcm, 'audio/pcm; rate=16000; channels=2'));

        const response = await client.synthesize({ ...baseRequest, format: 'pcm', pcmSampleRate: 48000 });

        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Content-Type'), 'audio/wav');
        assert.equal(response.headers.get('X-Generation-Id'), 'gen-123');
        const wav = new Uint8Array(await response.arrayBuffer());
        const header = readWavHeader(wav);
        assert.equal(header.sampleRate, 16000);
        assert.equal(header.channels, 2);
        assert.equal(header.byteRate, 64000);
        assert.deepEqual(wav.subarray(44), FIXTURES.pcm);
    });

    it('falls back to the configured PCM sample rate and mono', async () => {
        const { client } = clientReturning(() => audioResponse(FIXTURES.pcm, 'audio/pcm'));

        const response = await client.synthesize({ ...baseRequest, format: 'pcm', pcmSampleRate: 22050 });

        const header = readWavHeader(new Uint8Array(await response.arrayBuffer()));
        assert.equal(header.sampleRate, 22050);
        assert.equal(header.channels, 1);
    });

    it('defaults to 24000 Hz when no PCM sample rate is configured', async () => {
        const { client } = clientReturning(() => audioResponse(FIXTURES.pcm, 'audio/pcm'));

        const response = await client.synthesize({ ...baseRequest, format: 'pcm' });

        const header = readWavHeader(new Uint8Array(await response.arrayBuffer()));
        assert.equal(header.sampleRate, 24000);
    });

    it('wraps sniffed PCM when the Content-Type names no known audio format', async () => {
        const { client } = clientReturning(() => audioResponse(FIXTURES.pcm, 'application/octet-stream'));

        const response = await client.synthesize({ ...baseRequest, format: 'pcm' });

        assert.equal(response.headers.get('Content-Type'), 'audio/wav');
        assert.equal(readWavHeader(new Uint8Array(await response.arrayBuffer())).riff, 'RIFF');
    });

    it('passes through a correctly labelled compressed format untouched', async () => {
        const upstream = audioResponse(FIXTURES.ogg, 'audio/ogg');
        const client = createOpenRouterClient({ fetch: async () => upstream });

        const response = await client.synthesize({ ...baseRequest, format: 'opus' });

        assert.equal(response, upstream);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), FIXTURES.ogg);
    });

    it('fixes the Content-Type from the sniffed bytes when they disagree', async () => {
        const { client } = clientReturning(() => audioResponse(FIXTURES.mp3FrameSync, 'audio/pcm'));

        const response = await client.synthesize({ ...baseRequest, format: 'pcm' });

        assert.equal(response.headers.get('Content-Type'), 'audio/mpeg');
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), FIXTURES.mp3FrameSync);
    });
});
