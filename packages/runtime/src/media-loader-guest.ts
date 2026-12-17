/**
 * Guest-safe media loader stub selected via the `nodetool-guest` import
 * condition (`#media-loader`).
 *
 * The QuickJS provider guest cannot spawn `ffmpeg` or read host files, so
 * guest bundles resolve `#media-loader` here instead of pulling
 * `./media/index.js` (`node:child_process`, `node:fs/promises`) into the
 * guest bundle graph.
 */

import { missingRuntimePackageError } from "@nodetool-ai/protocol/guest";

export async function loadMediaModule(): Promise<typeof import("./media/index.js")> {
  throw missingRuntimePackageError("ffmpeg", "media-codecs");
}
