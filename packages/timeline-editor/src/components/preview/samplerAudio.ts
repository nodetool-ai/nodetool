import {
  loadSamplerSamples,
  type MidiInstrument,
  type SamplerAudio,
  type SamplerSamples
} from "@nodetool-ai/timeline";
import type { MediaPort } from "@nodetool-ai/editor-kit/ports";

/** Recordings are immutable assets. Bound the decoded cache independently of rendered phrases. */
let caches = new WeakMap<BaseAudioContext, Map<string, Promise<SamplerAudio>>>();
const CACHE_SIZE = 32;

export function getSamplerAudio(
  ctx: BaseAudioContext,
  instrument: MidiInstrument,
  media?: Pick<MediaPort, "readBytes">
): Promise<SamplerSamples> {
  const cache = caches.get(ctx) ?? new Map<string, Promise<SamplerAudio>>();
  caches.set(ctx, cache);
  return loadSamplerSamples(instrument, async (id) => {
    const key = `${ctx.sampleRate}:${id}`;
    const existing = cache.get(key);
    if (existing) return existing;
    const pending = (async (): Promise<SamplerAudio> => {
      if (!media) {
        throw new Error(`Sample unavailable: ${id}`);
      }
      const bytes = await media.readBytes({ asset_id: id }, AbortSignal.timeout(30000));
      const audio = await ctx.decodeAudioData(bytes);
      if (audio.duration > 60)
        throw new Error(
          "Sampler recordings must be 60 seconds or shorter. Trim this asset first."
        );
      const samples = new Float32Array(audio.length);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const data = audio.getChannelData(channel);
        for (let frame = 0; frame < samples.length; frame++)
          samples[frame] += data[frame] / audio.numberOfChannels;
      }
      return { samples, sampleRate: audio.sampleRate };
    })().catch((error) => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, pending);
    while (cache.size > CACHE_SIZE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return pending;
  });
}

export function clearSamplerAudioCache(): void {
  caches = new WeakMap();
}
