import createRealtimeAudioModule from "/realtime-audio.mjs";
import { registerRealtimeAudioWorklet } from "/dist/browser/RealtimeAudioWorkletCore.js";

registerRealtimeAudioWorklet(createRealtimeAudioModule);
