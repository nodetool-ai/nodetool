/**
 * The one door a caller-supplied media URL leaves the host through.
 *
 * A media ref (`{uri}` on an image/audio/video/model3d value) is caller data:
 * it reaches the server from a workflow a user authored, a chat client's
 * attachment, or a node output an agent produced. Resolving one used to end in
 * a bare `fetch(uri)` in four different modules, so `http://169.254.169.254/`
 * in a ref was a request the server made on the caller's behalf — which is what
 * #5101 left standing, deliberately, because the fix is a product decision and
 * not a drive-by.
 *
 * The decision: media refs follow NodeTool's default egress policy —
 * {@link safeFetch}, https to a public host, every redirect hop re-checked.
 * A self-hosted install that genuinely serves media off its own LAN
 * (`http://nas.local/clip.mp4`) opts out with
 * `NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH=1`, which turns the guard off for these
 * fetches and nothing else. It is read per call, not at import, so a test — and
 * an operator restarting nothing — sees the change.
 */

import { safeProcessEnv } from "@nodetool-ai/config";
import { safeFetch } from "./providers/safe-url.js";

/** True when the operator has opted this install out of the media-ref guard. */
export function privateMediaFetchAllowed(): boolean {
  return safeProcessEnv()["NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH"] === "1";
}

/** Default maximum bytes read from an external media response (100 MB). */
export const MAX_EXTERNAL_MEDIA_BYTES = 100 * 1024 * 1024;
/** Default timeout for external media fetches (30 seconds). */
export const EXTERNAL_MEDIA_TIMEOUT_MS = 30_000;

/**
 * `fetch` a caller-supplied media URL under the media-ref egress policy.
 * Throws when the guard refuses the URL or a redirect hop, exactly as
 * {@link safeFetch} does — callers that resolve bytes best-effort catch it and
 * report "no bytes", callers that must have the media let it surface.
 */
export async function fetchExternalMedia(
  uri: string,
  init?: RequestInit
): Promise<Response> {
  const effectiveInit: RequestInit = init?.signal
    ? init
    : { ...init, signal: AbortSignal.timeout(EXTERNAL_MEDIA_TIMEOUT_MS) };
  if (privateMediaFetchAllowed()) {
    return fetch(uri, effectiveInit);
  }
  return safeFetch(uri, effectiveInit);
}

/**
 * Stream a `Response` body into a `Uint8Array` while enforcing `maxBytes`.
 * Cancels the body and throws as soon as the limit is exceeded. `label`
 * starts the error message: `<label> exceeds <maxBytes>-byte limit`.
 */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes = MAX_EXTERNAL_MEDIA_BYTES,
  label = "External media response"
): Promise<Uint8Array> {
  const tooLarge = (actual?: number): Error =>
    new Error(
      actual === undefined
        ? `${label} exceeds ${maxBytes}-byte limit`
        : `${label} exceeds ${maxBytes}-byte limit (${actual} bytes)`
    );
  const declared = Number(response.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw tooLarge(declared);
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw tooLarge(bytes.byteLength);
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
