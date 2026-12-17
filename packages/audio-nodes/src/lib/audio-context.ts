/// <reference lib="dom" />
/**
 * Environment seam for WebAudio's `OfflineAudioContext`.
 *
 * Returns `null` on Node, where non-WAV audio decodes through libav instead of
 * WebAudio. In browsers and Web Workers it returns the global constructor when
 * present (`OfflineAudioContext` is absent in Firefox/Safari workers, so
 * callers must handle the `null` case). In the native C++ graph runner, the
 * guest bundler swaps this module for `offline-audio.mjs`.
 */
import { IS_NODE } from "@nodetool-ai/config";

export type OfflineAudioContextCtor = typeof OfflineAudioContext;

/**
 * Resolve the `OfflineAudioContext` constructor for the current environment,
 * or `null` when WebAudio is unavailable (Node, or a Web Worker without it).
 */
export async function loadOfflineAudioContext(): Promise<OfflineAudioContextCtor | null> {
  if (IS_NODE) return null;
  return globalThis.OfflineAudioContext ?? null;
}
