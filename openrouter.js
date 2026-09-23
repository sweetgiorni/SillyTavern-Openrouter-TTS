import { getPreviewString, saveTtsProviderSettings } from '../../tts/index.js';
import { createOpenRouterClient, OpenRouterError } from './openrouter-client.js';

export { OpenRouterTtsProvider };

const LOG_PREFIX = 'OpenRouter TTS:';

/**
 * TTS provider for OpenRouter's speech models (POST /api/v1/audio/speech).
 * Thin glue between SillyTavern's TTS extension and the OpenRouter client.
 */
class OpenRouterTtsProvider {
    settings;
    voices = [];
    separator = ' . ';
    audioElement = document.createElement('audio');
    client = createOpenRouterClient();

    defaultSettings = {
        apiKey: '',
        model: 'hexgrad/kokoro-82m',
        customVoices: 'af_heart, af_bella, am_adam, bf_emma, bm_george',
        voiceMap: {},
    };

    get settingsHtml() {
        return `
        <div class="openrouter_tts_settings">
            <label for="openrouter_tts_api_key">OpenRouter API Key</label>
            <input id="openrouter_tts_api_key" type="password" class="text_pole" autocomplete="off" placeholder="sk-or-..."/>
            <small>Stored in plain text in your SillyTavern settings and sent from your browser directly to OpenRouter.</small>
            <label for="openrouter_tts_model">Model</label>
            <input id="openrouter_tts_model" type="text" class="text_pole" maxlength="200" placeholder="${this.defaultSettings.model}"/>
            <label for="openrouter_tts_voices">Voices (comma separated)</label>
            <input id="openrouter_tts_voices" type="text" class="text_pole" placeholder="${this.defaultSettings.customVoices}"/>
            <small>
                Speech models and their voices are listed on
                <a href="https://openrouter.ai/models?output_modalities=speech" target="_blank" rel="noopener noreferrer">OpenRouter</a>.
                Click the refresh button below after changing voices.
            </small>
        </div>`;
    }

    async loadSettings(settings) {
        // Copy defaults so the provider never aliases (and mutates) defaultSettings.
        this.settings = structuredClone(this.defaultSettings);
        for (const [key, value] of Object.entries(settings ?? {})) {
            if (key in this.settings) {
                this.settings[key] = value;
            } else {
                console.warn(`${LOG_PREFIX} dropping unknown setting "${key}"`);
            }
        }
        if (!this.settings.voiceMap || typeof this.settings.voiceMap !== 'object') {
            this.settings.voiceMap = {};
        }

        $('#openrouter_tts_api_key').val(this.settings.apiKey);
        $('#openrouter_tts_model').val(this.settings.model);
        $('#openrouter_tts_voices').val(this.settings.customVoices);
        $('#openrouter_tts_api_key, #openrouter_tts_model, #openrouter_tts_voices').on('input', () => this.onSettingsChange());

        await this.checkReady();
        console.debug(`${LOG_PREFIX} settings loaded`);
    }

    onSettingsChange() {
        this.settings.apiKey = String($('#openrouter_tts_api_key').val() ?? '').trim();
        this.settings.model = String($('#openrouter_tts_model').val() ?? '').trim() || this.defaultSettings.model;
        this.settings.customVoices = String($('#openrouter_tts_voices').val() ?? '');
        this.voices = [];
        saveTtsProviderSettings();
    }

    async checkReady() {
        this.voices = await this.fetchTtsVoiceObjects();
    }

    async onRefreshClick() {
        await this.checkReady();
    }

    dispose() {
        this.audioElement.pause();
        this.audioElement.removeAttribute('src');
    }

    //#################//
    //  TTS Interfaces //
    //#################//

    async fetchTtsVoiceObjects() {
        const ids = String(this.settings?.customVoices ?? '')
            .split(',')
            .map(voice => voice.trim())
            .filter(Boolean);
        return [...new Set(ids)].map(id => ({ name: id, voice_id: id, preview_url: false, lang: 'en-US' }));
    }

    async getVoice(voiceName) {
        if (this.voices.length === 0) {
            this.voices = await this.fetchTtsVoiceObjects();
        }
        const match = this.voices.find(voice => voice.name === voiceName || voice.voice_id === voiceName);
        if (!match) {
            throw `TTS Voice name ${voiceName} not found in OpenRouter voices`;
        }
        return match;
    }

    /**
     * @param {string} text Text to speak
     * @param {string} voiceId OpenRouter voice id
     * @returns {Promise<Response>} MP3 audio response
     */
    async generateTts(text, voiceId) {
        try {
            return await this.client.synthesize({
                apiKey: this.settings.apiKey,
                model: this.settings.model,
                input: text,
                voice: voiceId,
            });
        } catch (error) {
            this.reportError(error);
            throw error;
        }
    }

    async previewTtsVoice(voiceId) {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
        const voice = await this.getVoice(voiceId);
        const response = await this.generateTts(getPreviewString(voice.lang), voice.voice_id);
        const url = URL.createObjectURL(await response.blob());
        try {
            this.audioElement.src = url;
            await this.audioElement.play();
            await new Promise(resolve => { this.audioElement.onended = resolve; });
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    /**
     * Surface a client error to the user.
     * @param {unknown} error
     */
    reportError(error) {
        console.error(LOG_PREFIX, error);
        if (error instanceof OpenRouterError && error.code === 'missing_key') {
            toastr.error('Enter your OpenRouter API key in the TTS settings.', 'OpenRouter TTS');
            return;
        }
        const status = error instanceof OpenRouterError && error.status ? ` (HTTP ${error.status})` : '';
        toastr.error(`${error?.message ?? error}${status}`, 'OpenRouter TTS Generation Failed');
    }
}
