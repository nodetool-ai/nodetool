/** What the bundled libav build can do, asked of node-av directly. */

import { Filter } from "node-av";

import { findEncoder, throwIfAborted } from "./av.js";

/**
 * Whether the bundled libav has encoder `name` (`libx264`, `prores_ks`, ...).
 * Replaces scanning `ffmpeg -encoders`.
 */
export async function hasEncoder(name: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  return findEncoder(name) !== null;
}

/** Whether the bundled libav has filter `name` (`xfade`, `drawtext`, ...). */
export async function hasFilter(name: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  return Filter.getByName(name) !== null;
}

/**
 * Whether node-av answers in this process: false where the bundle replaced
 * it with a stub that throws at every use, as in the provider sidecar
 * (sidecar.md rule R4). A caller asks before it starts work that needs a
 * decode, such as a paid provider call whose output it must decode.
 */
export function hasNativeMedia(): boolean {
  try {
    // The resampler of every PCM decode (`decodeAudioToPcm`).
    return Filter.getByName("aresample") !== null;
  } catch {
    // The stub throws, or its named exports are undefined.
    return false;
  }
}
