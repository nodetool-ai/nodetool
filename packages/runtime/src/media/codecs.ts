/** What the available `ffmpeg` CLI build supports: encoders, filters, and availability. */

import { hasFfmpeg } from "../ffmpeg-codecs.js";
import { listDecoders, listEncoders, listFilters, throwIfAborted } from "./ffmpeg.js";

/** Whether the available `ffmpeg` build has decoder `name` (`libvpx-vp9`, `libvpx`, ...). */
export async function hasDecoder(name: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  if (!hasFfmpeg()) {
    return false;
  }
  return (await listDecoders(signal)).has(name);
}

/** Whether the available `ffmpeg` build has encoder `name` (`libx264`, `prores_ks`, ...). */
export async function hasEncoder(name: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  if (!hasFfmpeg()) return false;
  return (await listEncoders(signal)).has(name);
}

/** Whether the available `ffmpeg` build has filter `name` (`xfade`, `drawtext`, ...). */
export async function hasFilter(name: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  if (!hasFfmpeg()) return false;
  return (await listFilters(signal)).has(name);
}

/** Whether an executable `ffmpeg` binary is available to handle media encoding/decoding. */
export function hasNativeMedia(): boolean {
  return hasFfmpeg();
}
