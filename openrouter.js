import { getPreviewString, saveTtsProviderSettings } from '../../tts/index.js';
import { clampSpeed, createOpenRouterClient, DEFAULT_PCM_SAMPLE_RATE, DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, OpenRouterError, OUTPUT_FORMATS, parseProviderOptions } from './openrouter-client.js';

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
        responseFormat: 'mp3',
        pcmSampleRate: DEFAULT_PCM_SAMPLE_RATE,
        voiceMap: {},
        speed: DEFAULT_SPEED,
        providerOptions: '',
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
            <label for="openrouter_tts_format">Output format</label>
            <select id="openrouter_tts_format" class="text_pole">${this.formatOptionsHtml()}</select>
            <small>Format support varies by model. If a model rejects a format, try mp3.</small>
            <label for="openrouter_tts_pcm_sample_rate">PCM sample rate (Hz)</label>
            <input id="openrouter_tts_pcm_sample_rate" type="number" class="text_pole" min="8000" max="192000" step="1" placeholder="${DEFAULT_PCM_SAMPLE_RATE}"/>
            <small>Used for pcm output when OpenRouter doesn't state the rate.</small>
            <small>
                Speech models and their voices are listed on
                <a href="https://openrouter.ai/models?output_modalities=speech" target="_blank" rel="noopener noreferrer">OpenRouter</a>.
                Click the refresh button below after changing voices.
            </small>
            <label for="openrouter_tts_speed">Speed</label>
            <input id="openrouter_tts_speed" type="number" class="text_pole" min="${MIN_SPEED}" max="${MAX_SPEED}" step="0.05"/>
            <small>${MIN_SPEED}–${MAX_SPEED}, default ${DEFAULT_SPEED}. Some providers ignore speed or accept a narrower range (e.g. MAI-Voice-2 only accepts 0.5–2.0).</small>
            <label for="openrouter_tts_provider_options">Provider options (advanced, JSON)</label>
            <textarea id="openrouter_tts_provider_options" class="text_pole" rows="3" placeholder='{ "options": { "openai": { "instructions": "Speak warmly" } } }'></textarea>
            <small id="openrouter_tts_provider_options_error" class="openrouter_tts_error" style="display: none;"></small>
            <small>Sent as the request's <code>provider</code> object. Leave empty to omit it.</small>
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
        this.loadSpeedAndProviderOptions();
        this.loadFormatSettings();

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
                speed: this.settings.speed,
                providerOptions: this.getProviderOptions(),
                format: this.settings.responseFormat,
                pcmSampleRate: this.settings.pcmSampleRate,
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
        const formatHint = this.formatErrorHint(error);
        toastr.error(`${error?.message ?? error}${status}${formatHint}`, 'OpenRouter TTS Generation Failed');
    }

    //################//
    // Output format  //
    //################//

    /**
     * Build the output-format <option> list, marking formats this browser can't play.
     * PCM is wrapped as WAV before playback, so it is checked as WAV.
     * @returns {string} HTML option elements
     */
    formatOptionsHtml() {
        const playbackMime = {
            mp3: 'audio/mpeg',
            wav: 'audio/wav',
            pcm: 'audio/wav',
            opus: 'audio/ogg; codecs="opus"',
            aac: 'audio/aac',
            flac: 'audio/flac',
        };
        return OUTPUT_FORMATS.map(format => {
            const playable = this.audioElement.canPlayType(playbackMime[format]) !== '';
            const label = playable ? format : `${format} (browser can't play)`;
            return `<option value="${format}">${label}</option>`;
        }).join('');
    }

    /**
     * Normalise the format settings, fill their inputs and bind change handlers.
     */
    loadFormatSettings() {
        if (!OUTPUT_FORMATS.includes(this.settings.responseFormat)) {
            this.settings.responseFormat = this.defaultSettings.responseFormat;
        }
        this.settings.pcmSampleRate = this.parseSampleRate(this.settings.pcmSampleRate);

        $('#openrouter_tts_format').val(this.settings.responseFormat);
        $('#openrouter_tts_pcm_sample_rate').val(this.settings.pcmSampleRate);
        $('#openrouter_tts_format').on('change', () => this.onFormatSettingsChange());
        $('#openrouter_tts_pcm_sample_rate').on('input', () => this.onFormatSettingsChange());
    }

    /**
     * Read the format settings from the UI and save them.
     */
    onFormatSettingsChange() {
        const format = String($('#openrouter_tts_format').val() ?? '');
        this.settings.responseFormat = OUTPUT_FORMATS.includes(format) ? format : this.defaultSettings.responseFormat;
        this.settings.pcmSampleRate = this.parseSampleRate($('#openrouter_tts_pcm_sample_rate').val());
        saveTtsProviderSettings();
    }

    /**
     * @param {unknown} value Raw sample-rate input
     * @returns {number} A positive integer rate, or the default
     */
    parseSampleRate(value) {
        const rate = Number(value);
        return Number.isInteger(rate) && rate > 0 ? rate : DEFAULT_PCM_SAMPLE_RATE;
    }

    /**
     * Suggest mp3 when a non-mp3 format request is rejected with a 400.
     * @param {unknown} error
     * @returns {string} Hint to append to the toast, or ''
     */
    formatErrorHint(error) {
        const format = this.settings?.responseFormat;
        if (error instanceof OpenRouterError && error.status === 400 && format && format !== 'mp3') {
            return `. This model may not support ${format}. Try mp3.`;
        }
        return '';
    }

    //###############################//
    //  Speed and provider options   //
    //###############################//

    /**
     * Normalise the stored speed and provider options, fill their inputs and bind change handlers.
     */
    loadSpeedAndProviderOptions() {
        this.settings.speed = clampSpeed(this.settings.speed);
        this.settings.providerOptions = String(this.settings.providerOptions ?? '');

        $('#openrouter_tts_speed').val(this.settings.speed);
        $('#openrouter_tts_provider_options').val(this.settings.providerOptions);
        this.showProviderOptionsValidity();

        $('#openrouter_tts_speed').on('change', () => this.onSpeedChange());
        $('#openrouter_tts_provider_options').on('change', () => this.onProviderOptionsChange());
    }

    /**
     * Clamp and save the speed, writing the clamped value back to the input.
     */
    onSpeedChange() {
        this.settings.speed = clampSpeed($('#openrouter_tts_speed').val());
        $('#openrouter_tts_speed').val(this.settings.speed);
        saveTtsProviderSettings();
    }

    /**
     * Save the raw provider options text and flag it inline if it doesn't parse to an object.
     */
    onProviderOptionsChange() {
        this.settings.providerOptions = String($('#openrouter_tts_provider_options').val() ?? '');
        this.showProviderOptionsValidity();
        saveTtsProviderSettings();
    }

    /**
     * Mark the provider options field valid or invalid based on the saved text.
     */
    showProviderOptionsValidity() {
        const result = parseProviderOptions(this.settings.providerOptions);
        $('#openrouter_tts_provider_options').toggleClass('openrouter_tts_invalid', !result.ok);
        $('#openrouter_tts_provider_options_error')
            .text(result.ok ? '' : `${result.error} These options are not sent.`)
            .toggle(!result.ok);
    }

    /**
     * Parsed provider options for a request, or undefined when empty or invalid.
     * @returns {object | undefined}
     */
    getProviderOptions() {
        const result = parseProviderOptions(this.settings?.providerOptions);
        return result.ok ? result.value : undefined;
    }
}
