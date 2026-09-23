import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildVoiceIds,
    createOpenRouterClient,
    DEFAULT_VOICE_ID,
    guessLanguage,
    LEGACY_DEFAULT_CUSTOM_VOICES,
    migrateCustomVoices,
    parseCustomVoices,
    voiceForRequest,
} from '../openrouter-client.js';

describe('guessLanguage', () => {
    const cases = [
        ['en-US-Harper:MAI-Voice-2', 'en-US'],
        ['es-MX-Valeria:MAI-Voice-2', 'es-MX'],
        ['fr-CA-Sylvie', 'fr-FR'],
        ['en-GB-Ryan', 'en-GB'],
        ['en-AU-Natasha', 'en-US'],
        ['aura-2-agathe-fr', 'fr-FR'],
        ['aura-2-thalia-en', 'en-US'],
        ['English_radiant_girl', 'en-US'],
        ['Chinese (Mandarin)_Reliable_Executive', 'zh-CN'],
        ['Japanese_Whisper_Belle', 'ja-JP'],
        ['af_bella', 'en-US'],
        ['am_adam', 'en-US'],
        ['bf_emma', 'en-GB'],
        ['bm_george', 'en-GB'],
        ['ef_dora', 'es-ES'],
        ['ff_siwis', 'fr-FR'],
        ['hf_alpha', 'hi-IN'],
        ['if_sara', 'it-IT'],
        ['jf_alpha', 'ja-JP'],
        ['pf_dora', 'pt-BR'],
        ['zf_xiaobei', 'zh-CN'],
        ['flux-alexis-en', 'en-US'],
        ['en_paul_neutral', 'en-US'],
        ['gb_oliver_calm', 'en-GB'],
        ['Zephyr', 'en-US'],
        ['default', 'en-US'],
        ['', 'en-US'],
    ];
    for (const [voiceId, expected] of cases) {
        it(`guesses ${expected} for "${voiceId}"`, () => {
            assert.equal(guessLanguage(voiceId), expected);
        });
    }

    it('tolerates non-string input', () => {
        assert.equal(guessLanguage(undefined), 'en-US');
        assert.equal(guessLanguage(null), 'en-US');
    });
});

describe('parseCustomVoices', () => {
    it('trims, drops empties and deduplicates', () => {
        assert.deepEqual(parseCustomVoices(' a, b ,, a ,c '), ['a', 'b', 'c']);
    });

    it('returns an empty list for empty or missing text', () => {
        assert.deepEqual(parseCustomVoices(''), []);
        assert.deepEqual(parseCustomVoices(undefined), []);
    });
});

describe('buildVoiceIds', () => {
    it('lists catalogue voices first, then custom voices, deduplicated', () => {
        assert.deepEqual(buildVoiceIds(['af_bella', 'bf_emma'], 'my_voice, af_bella'), ['af_bella', 'bf_emma', 'my_voice']);
    });

    it('does not offer default when the model has voices', () => {
        assert.ok(!buildVoiceIds(['Zephyr'], '').includes(DEFAULT_VOICE_ID));
    });

    it('offers custom voices plus default for a model with no voices', () => {
        assert.deepEqual(buildVoiceIds(null, 'fish_voice_1, fish_voice_2'), ['fish_voice_1', 'fish_voice_2', DEFAULT_VOICE_ID]);
    });

    it('offers only default for a voiceless model with no custom voices', () => {
        assert.deepEqual(buildVoiceIds(null, ''), [DEFAULT_VOICE_ID]);
        assert.deepEqual(buildVoiceIds(undefined, ''), [DEFAULT_VOICE_ID]);
    });

    it('does not duplicate default when it is also a custom voice', () => {
        assert.deepEqual(buildVoiceIds(null, 'default'), [DEFAULT_VOICE_ID]);
    });
});

describe('voiceForRequest', () => {
    it('maps default to undefined for a voiceless model', () => {
        assert.equal(voiceForRequest(DEFAULT_VOICE_ID, null), undefined);
    });

    it('keeps default when the catalogue really has a voice called default', () => {
        assert.equal(voiceForRequest(DEFAULT_VOICE_ID, ['default', 'other']), 'default');
    });

    it('passes other voices through', () => {
        assert.equal(voiceForRequest('af_bella', null), 'af_bella');
    });

    it('omits voice from the request body for default', async () => {
        const bodies = [];
        const fetch = async (url, init) => {
            bodies.push(JSON.parse(init.body));
            return new Response(new Uint8Array([0x49, 0x44, 0x33]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
        };
        await createOpenRouterClient({ fetch }).synthesize({
            apiKey: 'sk-or-test',
            model: 'fishaudio/s1',
            input: 'Hi.',
            voice: voiceForRequest(DEFAULT_VOICE_ID, null),
        });
        assert.ok(!('voice' in bodies[0]));
    });
});

describe('migrateCustomVoices', () => {
    it('clears the old Kokoro default', () => {
        assert.equal(migrateCustomVoices(LEGACY_DEFAULT_CUSTOM_VOICES), '');
        assert.equal(migrateCustomVoices('af_heart, af_bella, am_adam, bf_emma, bm_george'), '');
    });

    it('keeps anything the user changed', () => {
        assert.equal(migrateCustomVoices('af_heart, af_bella'), 'af_heart, af_bella');
        assert.equal(migrateCustomVoices('my_voice'), 'my_voice');
    });

    it('normalises missing values to empty text', () => {
        assert.equal(migrateCustomVoices(undefined), '');
    });
});
