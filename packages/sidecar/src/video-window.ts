/**
 * The source window of a video edit in the sidecar. The full server cuts the
 * window with a re-encode through the native media module, which the sidecar
 * does not ship (sidecar.md rule R4). The sidecar sends a window that covers
 * the whole source as it is, and refuses a shorter one.
 */
import { probeDurationSec } from "@nodetool-ai/runtime/media";

/** How far a window edge may sit from the source edge and still count as the whole source. */
export const WHOLE_SOURCE_TOLERANCE_MS = 50;

export const PARTIAL_WINDOW_MESSAGE =
  "Editing part of a clip needs a NodeTool server. Edit the whole clip, or connect a server.";

/**
 * `input` when the window from `startMs` to `endMs` covers the whole source.
 * Throws {@link PARTIAL_WINDOW_MESSAGE} for a shorter window, and for a source
 * whose duration the pure JavaScript probe cannot read, with the code
 * NOT_IMPLEMENTED of the sidecar's other refusals, which a client does not retry.
 */
export async function wholeSourceWindow(input: Uint8Array, startMs: number, endMs: number): Promise<Uint8Array> {
  const durationSec = await probeDurationSec(input);
  if (durationSec !== null && startMs <= WHOLE_SOURCE_TOLERANCE_MS && endMs >= durationSec * 1000 - WHOLE_SOURCE_TOLERANCE_MS) {
    return input;
  }
  throw Object.assign(new Error(PARTIAL_WINDOW_MESSAGE), { code: "NOT_IMPLEMENTED" });
}
