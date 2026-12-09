/**
 * The source window of a video edit in the sidecar.
 *
 * Whole-source windows go through unchanged without a re-encode. Shorter
 * windows are trimmed and re-encoded through the shipped LGPL `ffmpeg` helper
 * (`NODETOOL_FFMPEG_PATH` or `PATH`) so the sidecar still ships no native
 * `.node` addons (sidecar.md rule R4). When no `ffmpeg` helper is available, or
 * when the input duration cannot be probed, partial windows are refused with
 * `NOT_IMPLEMENTED`.
 */
import { hasFfmpeg, trimVideoWithFfmpeg } from "@nodetool-ai/runtime/ffmpeg-codecs";

/** How far a window edge may sit from the source edge and still count as the whole source. */
export const WHOLE_SOURCE_TOLERANCE_MS = 50;

export const PARTIAL_WINDOW_MESSAGE =
  "Editing part of a clip needs a NodeTool server. Edit the whole clip, or connect a server.";

/**
 * Return `input` unchanged when `[startMs, endMs]` covers the whole source, or
 * trim it to `[startMs, endMs]` through the LGPL `ffmpeg` helper when
 * available. Throws {@link PARTIAL_WINDOW_MESSAGE} (`NOT_IMPLEMENTED`) when
 * the input duration cannot be read or when a partial trim has no `ffmpeg`
 * helper available.
 */
export async function wholeSourceWindow(
  input: Uint8Array,
  startMs: number,
  endMs: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const { probeDurationSec } = await import("@nodetool-ai/runtime/media");
  const durationSec = await probeDurationSec(input);
  if (durationSec === null) {
    throw Object.assign(new Error(PARTIAL_WINDOW_MESSAGE), { code: "NOT_IMPLEMENTED" });
  }
  if (startMs <= WHOLE_SOURCE_TOLERANCE_MS && endMs >= durationSec * 1000 - WHOLE_SOURCE_TOLERANCE_MS) {
    return input;
  }
  if (hasFfmpeg()) {
    return trimVideoWithFfmpeg(input, startMs, endMs, { signal });
  }
  throw Object.assign(new Error(PARTIAL_WINDOW_MESSAGE), { code: "NOT_IMPLEMENTED" });
}
