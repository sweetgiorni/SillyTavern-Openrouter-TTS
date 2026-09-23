import { eventSource, event_types } from '../../../../script.js';
import { registerTtsProvider } from '../../tts/index.js';
import { OpenRouterTtsProvider } from './openrouter.js';

const PROVIDER_NAME = 'OpenRouter';

/**
 * Extension entry point (manifest.json -> hooks.activate).
 *
 * Registers the provider once the app is ready so the built-in TTS extension
 * has finished initializing. APP_READY auto-fires, so this still runs if the
 * app became ready before this extension loaded.
 */
export function init() {
    eventSource.once(event_types.APP_READY, () => {
        try {
            registerTtsProvider(PROVIDER_NAME, OpenRouterTtsProvider);
        } catch (error) {
            // Throws if already registered (e.g. hot reload) — harmless.
            console.warn(`OpenRouter TTS: provider registration skipped — ${error?.message ?? error}`);
        }
    });
}
