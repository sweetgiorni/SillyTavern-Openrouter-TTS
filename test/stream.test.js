import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenRouterClient, splitNarration, groupTurns } from '../openrouter-client.js';

const pcmStream = (pieces, headers = { 'Content-Type': 'audio/pcm; rate=1000; channels=1' }) => {
    const body = new ReadableStream({
        start(controller) {
            for (const p of pieces) controller.enqueue(new Uint8Array(p));
            controller.close();
        },
    });
    return new Response(body, { status: 200, headers });
};

test('synthesizeStream yields WAV pieces in order and requests pcm', async () => {
    let sent;
    const client = createOpenRouterClient({
        fetch: async (_url, init) => { sent = JSON.parse(init.body); return pcmStream([new Array(1001).fill(1), new Array(3000).fill(2), new Array(500).fill(3)]); },
    });
    const stream = await client.synthesizeStream({ apiKey: 'k', model: 'm', input: 'hi', voice: 'v', firstChunkMs: 500, chunkMs: 1000 });
    const sizes = [];
    for await (const res of stream) {
        assert.equal(res.headers.get('Content-Type'), 'audio/wav');
        sizes.push((await res.arrayBuffer()).byteLength - 44);
    }
    assert.equal(sent.response_format, 'pcm');
    assert.equal(sizes.reduce((a, b) => a + b, 0), 4500); // 4501 bytes in, trailing odd byte dropped
    assert.ok(sizes.length >= 2);
});

test('synthesizeStream falls back to buffering a non-pcm response', async () => {
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 1, 2, 3]);
    const client = createOpenRouterClient({ fetch: async () => new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } }) });
    const out = [];
    for await (const res of await client.synthesizeStream({ apiKey: 'k', model: 'm', input: 'hi' })) out.push(res);
    assert.equal(out.length, 1);
});

test('turn lists are sent as input array with per-turn voices', async () => {
    let sent;
    const client = createOpenRouterClient({ fetch: async (_u, init) => { sent = JSON.parse(init.body); return new Response(new Uint8Array([0xFF, 0xFB, 0x90, 0, 1, 2]), { headers: { 'Content-Type': 'audio/mpeg' } }); } });
    await client.synthesize({ apiKey: 'k', model: 'm', voice: 'char', input: [{ text: 'a', voice: 'nar' }, { text: 'b' }] });
    assert.deepEqual(sent.input, [{ text: 'a', voice: 'nar' }, { text: 'b' }]);
    assert.equal(sent.voice, 'char');
});

test('splitNarration separates quotes from narration', () => {
    const turns = splitNarration('She smiled. "Hello there." He nodded. \u201CBye.\u201D', 'C', 'N');
    assert.deepEqual(turns, [
        { text: 'She smiled.', voice: 'N' },
        { text: 'Hello there.', voice: 'C' },
        { text: 'He nodded.', voice: 'N' },
        { text: 'Bye.', voice: 'C' },
    ]);
});

test('splitNarration merges adjacent same-voice turns and drops punctuation-only ones', () => {
    assert.deepEqual(splitNarration('"..." Plain text.', 'C', 'N'), [{ text: 'Plain text.', voice: 'N' }]);
    assert.deepEqual(splitNarration('No quotes at all', 'C', 'N'), [{ text: 'No quotes at all', voice: 'N' }]);
});

test('groupTurns packs turns into groups', () => {
    const turns = [{ text: 'Short one.', voice: 'N' }, { text: 'Reply here.', voice: 'C' }, { text: 'Another long narration sentence follows.', voice: 'N' }];
    const groups = groupTurns(turns, { firstChars: 10, maxChars: 60 });
    assert.equal(groups.flat().length, 3);
    assert.ok(groups.length >= 2);
});
