import { missingRuntimePackageError } from "@nodetool-ai/protocol/guest";

/** A failure indicating the FFmpeg media backend or media-codecs package is missing. */
function isMissingCodecs(error: unknown): boolean {
  let message = "";
  for (let e: unknown = error, depth = 0; depth < 4 && e; depth += 1) {
    message += e instanceof Error ? `${e.message}\n` : String(e);
    e = e instanceof Error ? e.cause : undefined;
  }
  return /\bffmpeg\b|media-codecs/i.test(message);
}

/**
 * The media module, loaded on demand. Browser, edge, and Turbopack bundles do
 * not include Node child-process helpers, so those bundlers are told to leave
 * the import alone. esbuild ignores the hint and inlines it for the packaged
 * backend.
 */
export async function loadMediaModule(): Promise<typeof import("./media/index.js")> {
  try {
    return await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./media/index.js");
  } catch (cause) {
    if (isMissingCodecs(cause)) { throw missingRuntimePackageError("ffmpeg", "media-codecs", cause); }
    throw cause;
  }
}
