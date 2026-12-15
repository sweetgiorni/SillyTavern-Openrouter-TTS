import { extension_settings } from '../../../extensions.js';
import { getPreviewString, initVoiceMap, saveTtsProviderSettings } from '../../tts/index.js';
import { GaplessPlayer } from './gapless-player.js';
import { DEFAULT_MAX_CHUNK_CHARS, groupTurns, mapOrdered, splitIntoChunks, splitNarration, buildVoiceIds, clampSpeed, createOpenRouterClient, DEFAULT_PCM_SAMPLE_RATE, DEFAULT_SPEED, DEFAULT_VOICE_ID, formatPricePer1kChars, guessLanguage, MAX_SPEED, migrateCustomVoices, MIN_SPEED, OpenRouterError, OUTPUT_FORMATS, parseProviderOptions, pcmToWav, voiceForRequest } from './openrouter-client.js';

export { OpenRouterTtsProvider };

const LOG_PREFIX = 'OpenRouter TTS:';
const CATALOGUE_TIMEOUT_MS = 15000;
/** Gapless playback ends its job when this much audio is left, so the next request is already buffered by the time it runs out (and later messages are not generated far ahead). */
const GAPLESS_LEAD_SECONDS = 10;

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
    player = new GaplessPlayer();
    /** @type {MutationObserver | null} */
    stopWatcher = null;
    /** @type {import('./openrouter-client.js').SpeechModel[] | null} Speech model catalogue, cached per session; null until loaded or after a failure */
    models = null;
    /** @type {string} Why the last catalogue fetch failed, if it did */
    modelsError = '';
    /** @type {Promise<void> | null} In-flight catalogue fetch, shared by concurrent callers */
    modelsLoading = null;

    defaultSettings = {
        apiKey: '',
        model: 'hexgrad/kokoro-82m',
        customVoices: '',
        responseFormat: 'mp3',
        pcmSampleRate: DEFAULT_PCM_SAMPLE_RATE,
        voiceMap: {},
        speed: DEFAULT_SPEED,
        providerOptions: '',
        streamBytes: true,
        gaplessPlayback: true,
        streamChunks: false,
        chunkChars: DEFAULT_MAX_CHUNK_CHARS,
        narratorVoice: '',
    };

    get settingsHtml() {
        return `
        <div class="openrouter_tts_settings">
            <label for="openrouter_tts_api_key">OpenRouter API Key</label>
            <input id="openrouter_tts_api_key" type="password" class="text_pole" autocomplete="off" placeholder="sk-or-..."/>
            <small>Stored in plain text in your SillyTavern settings and sent from your browser directly to OpenRouter.</small>
            <label for="openrouter_tts_model">Model</label>
            <select id="openrouter_tts_model" class="text_pole"></select>
            <input id="openrouter_tts_model_text" type="text" class="text_pole" maxlength="200" placeholder="${this.defaultSettings.model}" style="display: none;"/>
            <small id="openrouter_tts_model_note" style="display: none;"></small>
            <small id="openrouter_tts_model_summary"></small>
            <details id="openrouter_tts_model_voices" class="openrouter_tts_model_voices" style="display: none;">
                <summary></summary>
                <small class="openrouter_tts_model_voices_list"></small>
            </details>
            <small id="openrouter_tts_no_voices_hint" class="openrouter_tts_hint" style="display: none;"></small>
            <label for="openrouter_tts_voices">Custom voices</label>
            <input id="openrouter_tts_voices" type="text" class="text_pole" placeholder="e.g. my_voice_1, my_voice_2"/>
            <small>
                Comma-separated voice ids, added to the selected model's voices above. Use them for voices OpenRouter's catalogue omits.
                Speech models and their voices are listed on
                <a href="https://openrouter.ai/models?output_modalities=speech" target="_blank" rel="noopener noreferrer">OpenRouter</a>.
                Click the refresh button below after changing custom voices.
            </small>
            <label for="openrouter_tts_format">Output format</label>
            <select id="openrouter_tts_format" class="text_pole">${this.formatOptionsHtml()}</select>
            <small>Format support varies by model. If a model rejects a format, try mp3.</small>
            <label for="openrouter_tts_pcm_sample_rate">PCM sample rate (Hz)</label>
            <input id="openrouter_tts_pcm_sample_rate" type="number" class="text_pole" min="8000" max="192000" step="1" placeholder="${DEFAULT_PCM_SAMPLE_RATE}"/>
            <small>Used for pcm output when OpenRouter doesn't state the rate.</small>
            <label for="openrouter_tts_narrator_voice">Narrator voice</label>
            <select id="openrouter_tts_narrator_voice" class="text_pole"></select>
            <small>
                Quoted speech uses the character's voice from the voice map; everything else uses this voice, sent as one multi-speaker request
                (supported by Fish Audio models other than S1, and Gemini TTS). Leave on "None" to read everything in the character's voice.
                Turn off SillyTavern's own "Multi-voice" and "Narrate quoted text only" options when using this.
            </small>
            <label class="checkbox_label" for="openrouter_tts_stream_bytes">
                <input id="openrouter_tts_stream_bytes" type="checkbox"/>
                <span>Stream audio while it generates</span>
            </label>
            <small>Requests PCM audio and starts playing it as it arrives, in a single request, so the tone stays consistent. Overrides the output format. Playback may have tiny seams between pieces.</small>
            <label class="checkbox_label" for="openrouter_tts_gapless">
                <input id="openrouter_tts_gapless" type="checkbox"/>
                <span>Gapless playback</span>
            </label>
            <small>Plays streamed audio from the extension so there are no gaps between pieces. Turn off if audio misbehaves (e.g. stop button, lip-sync or other extensions that read TTS audio).</small>
            <label class="checkbox_label" for="openrouter_tts_stream_chunks">
                <input id="openrouter_tts_stream_chunks" type="checkbox"/>
                <span>Stream by sentence (fallback)</span>
            </label>
            <small>Used when the option above is off: splits text into sentences, generated separately. Voice tone may vary between chunks.</small>
            <label for="openrouter_tts_chunk_chars">Max chunk size (characters)</label>
            <input id="openrouter_tts_chunk_chars" type="number" class="text_pole" min="80" max="2000" step="10" placeholder="${DEFAULT_MAX_CHUNK_CHARS}"/>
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
        this.settings.customVoices = migrateCustomVoices(this.settings.customVoices);

        $('#openrouter_tts_api_key').val(this.settings.apiKey);
        $('#openrouter_tts_model_text').val(this.settings.model);
        $('#openrouter_tts_model_text').on('change', () => this.onSettingsChange());
        $('#openrouter_tts_voices').val(this.settings.customVoices);
        $('#openrouter_tts_api_key, #openrouter_tts_model, #openrouter_tts_voices').on('input', () => this.onSettingsChange());
        this.loadSpeedAndProviderOptions();
        this.loadFormatSettings();
        this.settings.streamBytes = this.settings.streamBytes !== false;
        this.settings.streamChunks = this.settings.streamChunks === true;
        this.settings.narratorVoice = String(this.settings.narratorVoice ?? '');
        $('#openrouter_tts_stream_bytes').prop('checked', this.settings.streamBytes);
        this.settings.gaplessPlayback = this.settings.gaplessPlayback !== false;
        $('#openrouter_tts_gapless').prop('checked', this.settings.gaplessPlayback);
        $('#openrouter_tts_narrator_voice').on('change', () => {
            this.settings.narratorVoice = String($('#openrouter_tts_narrator_voice').val() ?? '');
            saveTtsProviderSettings();
        });
        const chunkChars = Number(this.settings.chunkChars);
        this.settings.chunkChars = Number.isFinite(chunkChars) && chunkChars >= 80 ? Math.min(2000, chunkChars) : DEFAULT_MAX_CHUNK_CHARS;
        $('#openrouter_tts_stream_chunks').prop('checked', this.settings.streamChunks);
        $('#openrouter_tts_chunk_chars').val(this.settings.chunkChars);
        $('#openrouter_tts_stream_bytes, #openrouter_tts_gapless, #openrouter_tts_stream_chunks, #openrouter_tts_chunk_chars').on('change', () => {
            this.settings.streamBytes = $('#openrouter_tts_stream_bytes').prop('checked');
            this.settings.gaplessPlayback = $('#openrouter_tts_gapless').prop('checked');
            this.settings.streamChunks = $('#openrouter_tts_stream_chunks').prop('checked');
            const value = Number($('#openrouter_tts_chunk_chars').val());
            this.settings.chunkChars = Number.isFinite(value) && value >= 80 ? Math.min(2000, value) : DEFAULT_MAX_CHUNK_CHARS;
            $('#openrouter_tts_chunk_chars').val(this.settings.chunkChars);
            saveTtsProviderSettings();
        });

        await this.checkReady();
        console.debug(`${LOG_PREFIX} settings loaded`);
    }

    async onSettingsChange() {
        const previousModel = this.settings.model;
        this.settings.apiKey = String($('#openrouter_tts_api_key').val() ?? '').trim();
        this.settings.model = this.readModelInput() || this.defaultSettings.model;
        this.settings.customVoices = String($('#openrouter_tts_voices').val() ?? '');
        this.voices = [];
        saveTtsProviderSettings();
        if (previousModel !== this.settings.model) {
            this.renderModelControls();
            this.voices = await this.fetchTtsVoiceObjects();
            this.renderNarratorVoice();
            await initVoiceMap();
        }
    }

    async checkReady() {
        await this.loadModels();
        this.renderModelControls();
        this.voices = await this.fetchTtsVoiceObjects();
        this.renderNarratorVoice();
    }

    async onRefreshClick() {
        await this.loadModels({ force: true });
        this.renderModelControls();
        this.voices = await this.fetchTtsVoiceObjects();
        this.renderNarratorVoice();
    }

    /**
     * Fill the narrator voice dropdown from the current voices, keeping the saved choice.
     */
    renderNarratorVoice() {
        const select = $('#openrouter_tts_narrator_voice');
        select.empty().append(new Option('None (character voice for everything)', ''));
        const saved = this.settings.narratorVoice;
        if (saved && !this.voices.some(v => v.voice_id === saved)) {
            select.append(new Option(`${saved} (not available for this model)`, saved));
        }
        for (const voice of this.voices) {
            select.append(new Option(voice.name, voice.voice_id));
        }
        select.val(saved);
    }

    dispose() {
        this.player.stop();
        this.stopWatcher?.disconnect();
        this.stopWatcher = null;
        this.audioElement.pause();
        this.audioElement.removeAttribute('src');
    }

    //#################//
    //  TTS Interfaces //
    //#################//

    async fetchTtsVoiceObjects() {
        // Catalogue voices for the selected model first, then custom voices; 'default' when the model reports none.
        const ids = buildVoiceIds(this.getSelectedModel()?.voices, this.settings?.customVoices);
        return ids.map(id => ({ name: id, voice_id: id, preview_url: false, lang: guessLanguage(id) }));
    }

    async getVoice(voiceName) {
        if (this.voices.length === 0) {
            this.voices = await this.fetchTtsVoiceObjects();
        }
        const match = this.voices.find(voice => voice.name === voiceName || voice.voice_id === voiceName);
        if (!match) {
            // Not in the catalogue or custom list (e.g. a stale voice map entry): send it as-is
            // and let OpenRouter accept or reject it, rather than failing before the request.
            console.warn(`${LOG_PREFIX} voice "${voiceName}" is not in the known voices; sending it as a raw voice id.`);
            return { name: voiceName, voice_id: voiceName, preview_url: false, lang: guessLanguage(voiceName) };
        }
        return match;
    }

    /**
     * @param {string} text Text to speak
     * @param {string} voiceId OpenRouter voice id
     * @returns {Promise<Response>} MP3 audio response
     */
    async generateTts(text, voiceId) {
        if (this.voices.length === 0) {
            this.voices = await this.fetchTtsVoiceObjects();
        }
        const characterVoice = this.getRequestVoice(voiceId);
        const narratorId = this.settings.narratorVoice;
        const useNarrator = Boolean(narratorId) && narratorId !== voiceId && this.voices.some(v => v.voice_id === narratorId);

        // Multi-speaker: quoted speech in the character's voice, the rest in the narrator's, as turns.
        const turns = useNarrator ? splitNarration(text, characterVoice, this.getRequestVoice(narratorId)) : null;
        const request = turns ? this.turnsToRequest(turns, characterVoice) : { input: text, voice: characterVoice };

        if (this.settings.streamBytes) {
            // One request; audio is handed to SillyTavern in pieces as the response body arrives.
            const stream = this.guardStream(await this.runRequest(() => this.client.synthesizeStream({ ...this.baseSynthesisOptions(), ...request })));
            return this.settings.gaplessPlayback ? this.playGapless(stream) : stream;
        }

        if (this.settings.streamChunks) {
            const maxChars = this.settings.chunkChars;
            const units = turns
                ? groupTurns(turns, { maxChars }).map(group => this.turnsToRequest(group, characterVoice))
                : splitIntoChunks(text, { maxChars }).map(chunk => ({ input: chunk, voice: characterVoice }));
            if (units.length > 1) {
                // Async generator: SillyTavern queues each chunk as it arrives (up to 2 requests in flight).
                return mapOrdered(units, unit => this.synthesizeRequest(unit), 2);
            }
        }
        return await this.synthesizeRequest(request);
    }

    /**
     * Stop gapless playback when SillyTavern's stop/reset clears its audio element (once per page).
     */
    watchCoreStop() {
        const coreAudio = document.getElementById('tts_audio');
        if (this.stopWatcher || !coreAudio) {
            return;
        }
        this.stopWatcher = new MutationObserver(() => {
            if (coreAudio.getAttribute('src') === '') {
                this.player.stop();
            }
        });
        this.stopWatcher.observe(coreAudio, { attributes: true, attributeFilter: ['src'] });
    }

    /**
     * Play streamed pieces gaplessly through Web Audio instead of SillyTavern's clip queue.
     * Nothing is yielded to SillyTavern until playback has finished, so its job queue stays in
     * order (the next message waits for this one) and its stop button stays lit. A short silent
     * clip is yielded at the end so SillyTavern considers the job complete. Pressing SillyTavern's
     * stop button (which clears the audio element's src) stops playback.
     * @param {AsyncGenerator<Response>} stream
     * @returns {AsyncGenerator<Response>}
     */
    async *playGapless(stream) {
        const player = this.player;
        await player.start();

        this.watchCoreStop();

        let completed = false;
        try {
            const rate = Number(extension_settings?.tts?.playback_rate) || 1;
            for await (const piece of stream) {
                if (player.stopped) {
                    break;
                }
                await player.enqueue(piece, rate);
            }
            // Finish while a few seconds of audio remain, so the next message's request overlaps playback.
            await player.drain(GAPLESS_LEAD_SECONDS);
            completed = true;
        } finally {
            if (!completed) {
                player.stop();
            }
            if (player.stopped) {
                await stream.return?.();
            }
        }

        if (!player.stopped) {
            yield new Response(pcmToWav(new Uint8Array(4800), { sampleRate: 24000 }), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
        }
    }

    /**
     * @param {Array<{ text: string, voice?: string }>} turns
     * @param {string | undefined} topVoice Voice for turns that name none
     * @returns {{ input: string | Array<{ text: string, voice?: string }>, voice: string | undefined }}
     */
    turnsToRequest(turns, topVoice) {
        if (turns.length === 1) {
            return { input: turns[0].text, voice: turns[0].voice ?? topVoice };
        }
        return { input: turns, voice: topVoice };
    }

    /** @returns {object} Request options shared by every synthesis call */
    baseSynthesisOptions() {
        return {
            apiKey: this.settings.apiKey,
            model: this.settings.model,
            speed: this.settings.speed,
            providerOptions: this.getProviderOptions(),
            pcmSampleRate: this.settings.pcmSampleRate,
        };
    }

    /**
     * Run a request, reporting any failure to the user before rethrowing.
     * @template T
     * @param {() => Promise<T>} run
     * @returns {Promise<T>}
     */
    async runRequest(run) {
        try {
            return await run();
        } catch (error) {
            this.reportError(error);
            throw error;
        }
    }

    /**
     * Pass an audio stream through, reporting a failure partway through it.
     * @param {AsyncGenerator<Response>} stream
     * @returns {AsyncGenerator<Response>}
     */
    async *guardStream(stream) {
        try {
            yield* stream;
        } catch (error) {
            this.reportError(error);
            throw error;
        }
    }

    /**
     * @param {{ input: string | Array<{ text: string, voice?: string }>, voice?: string }} request
     * @returns {Promise<Response>} Audio response
     */
    async synthesizeRequest(request) {
        return await this.runRequest(() => this.client.synthesize({
            ...this.baseSynthesisOptions(),
            ...request,
            format: this.settings.responseFormat,
        }));
    }

    /**
     * @param {string} text Text to speak
     * @param {string} voiceId OpenRouter voice id
     * @returns {Promise<Response>} Audio response
     */
    async synthesizeChunk(text, voiceId) {
        return await this.synthesizeRequest({ input: text, voice: this.getRequestVoice(voiceId) });
    }

    async previewTtsVoice(voiceId) {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
        const voice = await this.getVoice(voiceId);
        const response = await this.synthesizeChunk(getPreviewString(voice.lang), voice.voice_id);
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
        const explanation = this.errorExplanation(error);
        const message = String(error?.message ?? error);
        // A timeout's message is the client's own, not OpenRouter's.
        const fromOpenRouter = error instanceof OpenRouterError && Boolean(error.status);
        const detail = !explanation ? message
            : fromOpenRouter ? `${explanation} OpenRouter said: ${message}`
                : `${explanation} ${message}`;
        toastr.error(`${detail}${status}${formatHint}`, 'OpenRouter TTS Generation Failed');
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

    //###################//
    //  Model catalogue  //
    //###################//

    /**
     * Load the speech model catalogue, using the in-memory cache unless forced.
     * A failure is logged and remembered, never thrown, so synthesis is not blocked.
     * @param {object} [options]
     * @param {boolean} [options.force] Re-fetch even when a catalogue is cached
     * @returns {Promise<void>}
     */
    async loadModels({ force = false } = {}) {
        if (this.models && !force) {
            return;
        }
        if (this.modelsLoading && !force) {
            return this.modelsLoading;
        }
        const loading = (async () => {
            try {
                this.models = await this.client.listSpeechModels({ signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS) });
                this.modelsError = '';
            } catch (error) {
                console.warn(`${LOG_PREFIX} model catalogue unavailable`, error);
                this.models = null;
                this.modelsError = String(error?.message ?? error);
            }
        })();
        this.modelsLoading = loading;
        try {
            await loading;
        } finally {
            if (this.modelsLoading === loading) {
                this.modelsLoading = null;
            }
        }
    }

    /**
     * The catalogue entry for the selected model, if the catalogue has it.
     * @returns {import('./openrouter-client.js').SpeechModel | undefined}
     */
    getSelectedModel() {
        return this.models?.find(model => model.id === this.settings?.model);
    }

    /**
     * Read the model id from whichever model control is showing.
     * @returns {string}
     */
    readModelInput() {
        const source = this.models ? '#openrouter_tts_model' : '#openrouter_tts_model_text';
        return String($(source).val() ?? '').trim();
    }

    /**
     * Render the model dropdown (or the free-text fallback), the note and the summary line.
     */
    renderModelControls() {
        const select = $('#openrouter_tts_model');
        const text = $('#openrouter_tts_model_text');
        const note = $('#openrouter_tts_model_note');
        const summary = $('#openrouter_tts_model_summary');
        const model = this.settings?.model ?? '';
        this.renderModelVoices();

        if (!this.models) {
            select.hide().empty();
            text.show().val(model);
            const reason = this.modelsError ? ` (${this.modelsError})` : '';
            note.show().text(`Couldn't load OpenRouter's model catalogue${reason}. Type a model id; click refresh to retry.`);
            summary.text('');
            return;
        }

        text.hide();
        select.show().empty();
        const inCatalogue = this.models.some(entry => entry.id === model);
        if (model && !inCatalogue) {
            select.append(new Option(`${model} (not in catalogue)`, model));
        }
        for (const entry of this.models) {
            const name = entry.isFree && !/\bfree\b/i.test(entry.name) ? `${entry.name} (free)` : entry.name;
            select.append(new Option(`${name} — ${formatPricePer1kChars(entry)}`, entry.id));
        }
        select.val(model);

        if (model && !inCatalogue) {
            note.show().text(`"${model}" is not in OpenRouter's speech model catalogue. It stays selected, but requests may fail.`);
        } else {
            note.hide().text('');
        }
        summary.text(this.describeModel(this.getSelectedModel()));
    }

    /**
     * One-line summary for a catalogue model: voice count · price per 1K characters.
     * @param {import('./openrouter-client.js').SpeechModel | undefined} model
     * @returns {string}
     */
    describeModel(model) {
        if (!model) {
            return '';
        }
        const count = model.voices?.length ?? 0;
        const voices = count === 0 ? 'no voices reported' : `${count} voice${count === 1 ? '' : 's'}`;
        return `${voices} · ${formatPricePer1kChars(model)}`;
    }

    //##################//
    //  Model voices    //
    //##################//

    /**
     * Show the selected model's catalogue voices read-only, or, for a model that
     * reports none, a hint to add custom voices and what the 'default' entry does.
     */
    renderModelVoices() {
        const details = $('#openrouter_tts_model_voices');
        const hint = $('#openrouter_tts_no_voices_hint');
        const model = this.getSelectedModel();
        const voices = model?.voices ?? [];

        if (voices.length > 0) {
            details.show();
            details.children('summary').text(`Model voices (${voices.length})`);
            details.children('.openrouter_tts_model_voices_list').text(voices.join(', '));
        } else {
            details.hide().prop('open', false);
            details.children('summary').text('');
            details.children('.openrouter_tts_model_voices_list').text('');
        }

        if (voices.length === 0) {
            const reason = model
                ? 'This model reports no voices.'
                : 'No voice list is available for this model.';
            hint.show().text(`${reason} Add its voice ids under "Custom voices". The "${DEFAULT_VOICE_ID}" voice sends no voice at all; it only works if the provider has its own default, so it may fail.`);
        } else {
            hint.hide().text('');
        }
    }

    /**
     * The voice to send for a voice id: undefined for the best-effort 'default' entry.
     * @param {string} voiceId Voice id from the voice map
     * @returns {string | undefined}
     */
    getRequestVoice(voiceId) {
        return voiceForRequest(voiceId, this.getSelectedModel()?.voices);
    }

    //##################//
    //  Error messages  //
    //##################//

    /**
     * Plain-language explanation for the errors users can act on, or '' for the rest.
     * @param {unknown} error
     * @returns {string}
     */
    errorExplanation(error) {
        if (!(error instanceof OpenRouterError)) {
            return '';
        }
        if (error.code === 'timeout') {
            return 'OpenRouter took too long to respond. Try again, or try a shorter message.';
        }
        switch (error.status) {
            case 401:
                return 'Your OpenRouter API key is invalid. Check it in the TTS settings.';
            case 402:
                return 'Your OpenRouter account is out of credits. Add credits at https://openrouter.ai/credits.';
            case 429:
                return 'OpenRouter is rate limiting requests. Wait a moment and try again.';
            default:
                return '';
        }
    }
}
