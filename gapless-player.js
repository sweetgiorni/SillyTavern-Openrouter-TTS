/**
 * Gapless playback of streamed WAV pieces through the Web Audio API.
 *
 * SillyTavern's own TTS queue only checks for new audio once a second and plays
 * each piece as a separate clip, which leaves audible gaps between streamed pieces.
 * This player schedules every piece to start exactly when the previous one ends.
 *
 * It only understands the 44-byte-header 16-bit PCM WAV that `pcmToWav` produces.
 */

const WAV_HEADER_BYTES = 44;
const START_LEAD_SECONDS = 0.03;

export class GaplessPlayer {
    /** @type {AudioContext | null} */
    ctx = null;
    /** @type {Set<AudioBufferSourceNode>} */
    sources = new Set();
    nextTime = 0;
    stopped = false;

    /**
     * Prepare for a new playback run.
     * @returns {Promise<void>}
     */
    async start() {
        this.stopped = false;
        this.nextTime = 0;
        this.ctx ??= new AudioContext();
        if (this.ctx.state === 'suspended') {
            await this.ctx.resume();
        }
    }

    /**
     * Schedule one WAV piece right after the previous one.
     * @param {Response} response WAV audio (16-bit PCM, 44-byte header)
     * @param {number} [rate] Playback rate
     * @returns {Promise<void>}
     */
    async enqueue(response, rate = 1) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (this.stopped || bytes.length <= WAV_HEADER_BYTES) {
            return;
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const channels = view.getUint16(22, true);
        const sampleRate = view.getUint32(24, true);
        const frames = Math.floor((bytes.length - WAV_HEADER_BYTES) / 2 / channels);
        if (frames === 0) {
            return;
        }

        const buffer = this.ctx.createBuffer(channels, frames, sampleRate);
        for (let c = 0; c < channels; c++) {
            const data = buffer.getChannelData(c);
            for (let i = 0; i < frames; i++) {
                data[i] = view.getInt16(WAV_HEADER_BYTES + (i * channels + c) * 2, true) / 32768;
            }
        }

        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;
        source.connect(this.ctx.destination);
        source.onended = () => this.sources.delete(source);

        const startAt = Math.max(this.ctx.currentTime + START_LEAD_SECONDS, this.nextTime);
        source.start(startAt);
        this.nextTime = startAt + buffer.duration / rate;
        this.sources.add(source);
    }

    /**
     * Resolve once everything scheduled has finished playing (or playback was stopped).
     * @returns {Promise<void>}
     */
    async drain() {
        while (!this.stopped && this.ctx.currentTime < this.nextTime) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }

    /**
     * Stop immediately and drop anything scheduled.
     */
    stop() {
        this.stopped = true;
        for (const source of this.sources) {
            try {
                source.stop();
            } catch {
                // Already ended.
            }
        }
        this.sources.clear();
    }
}
