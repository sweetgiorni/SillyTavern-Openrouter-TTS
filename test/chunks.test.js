import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitIntoChunks, mapOrdered } from '../openrouter-client.js';

test('cue stays with its sentence', () => {
    const out = splitIntoChunks('[softly] Hey. [laughs]\nOkay then. Bye.', { firstChars: 1, maxChars: 20 });
    assert.deepEqual(out, ['[softly] Hey.', '[laughs] Okay then.', 'Bye.']);
});

test('punctuation inside a cue does not split it', () => {
    const out = splitIntoChunks('[sighs. softly] Fine. Done.', { firstChars: 1, maxChars: 40 });
    assert.equal(out[0], '[sighs. softly] Fine.');
});

test('trailing cue joins previous chunk', () => {
    assert.deepEqual(splitIntoChunks('Hello. [laughs]'), ['Hello. [laughs]']);
});

test('mapOrdered keeps order', async () => {
    const out = [];
    for await (const r of mapOrdered([1, 2, 3], async x => { await new Promise(r => setTimeout(r, 40 - x * 10)); return x; }, 2)) out.push(r);
    assert.deepEqual(out, [1, 2, 3]);
});
