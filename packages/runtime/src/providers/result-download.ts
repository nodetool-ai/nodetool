/**
 * The download of a provider's result file.
 *
 * A billed result can be a video of hundreds of megabytes. Reading it with
 * `arrayBuffer()` held the whole file, then a copy, in memory. Here the body
 * is read chunk by chunk: into the seam's media sink when the seam streams
 * results into assets (`persist.stream`), or into one bounded buffer when the
 * caller needs the bytes.
 */
import { createLogger } from "@nodetool-ai/config";
import { currentGenerationMediaSink } from "../generation-receipt.js";
import {
  streamedMediaMarker,
  type StreamedMediaSlot
} from "../streamed-media.js";
import { safeFetch } from "./safe-url.js";

const log = createLogger("nodetool.runtime.result-download");

/** The largest result read into memory. Matches the host artifact cap. */
export const MAX_RESULT_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;

type ResultFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ResultDownloadOptions {
  signal?: AbortSignal;
  /** Defaults to `safeFetch`: https to a public host, every redirect checked. */
  fetch?: ResultFetch;
  /** Label of the provider in error messages, such as `FAL`. */
  label?: string;
  /** Defaults to {@link MAX_RESULT_DOWNLOAD_BYTES}. */
  maxBytes?: number;
}

async function openResult(
  url: string,
  options: ResultDownloadOptions
): Promise<Response> {
  const init = options.signal ? { signal: options.signal } : undefined;
  const res = options.fetch
    ? await options.fetch(url, init)
    : await safeFetch(url, init);
  if (!res.ok) {
    // Release the connection: an unread body keeps it from the pool.
    await res.body?.cancel().catch(() => undefined);
    throw new Error(
      `Failed to download ${options.label ?? "provider"} result: ${res.status}`
    );
  }
  return res;
}

async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  options: ResultDownloadOptions
): Promise<Uint8Array> {
  const max = options.maxBytes ?? MAX_RESULT_DOWNLOAD_BYTES;
  if (!body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > max) {
      await body.cancel().catch(() => undefined);
      throw new Error(
        `${options.label ?? "Provider"} result is larger than ${max} bytes`
      );
    }
    chunks.push(chunk);
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Download a result into memory, chunk by chunk and bounded. For bytes the
 * provider reads itself, such as a segmentation mask, and never streamed to
 * an asset.
 */
export async function downloadResultBytes(
  url: string,
  options: ResultDownloadOptions = {}
): Promise<Uint8Array> {
  const res = await openResult(url, options);
  return readBounded(res.body, options);
}

function mediaType(res: Response): string | null {
  const header = res.headers.get("content-type");
  const type = header?.split(";", 1)[0]?.trim().toLowerCase();
  return type ? type : null;
}

/**
 * Download one result a provider method returns as media. Inside a seam
 * that streams results, the body goes through the seam's media sink into an
 * asset, and the answer is a marker for that asset (`streamed-media.ts`).
 * Otherwise the answer is the bytes.
 *
 * When the sink cannot save the asset, the result is downloaded again into
 * memory, so a billed result is not lost to a storage failure.
 */
export async function downloadResultMedia(
  url: string,
  options: ResultDownloadOptions & { slot?: StreamedMediaSlot } = {}
): Promise<Uint8Array> {
  const sink = currentGenerationMediaSink();
  const res = await openResult(url, options);
  const body = res.body;
  if (!sink || !body) return readBounded(body, options);
  try {
    const media = await sink.save({
      stream: body,
      contentType: mediaType(res),
      slot: options.slot ?? { index: 0, count: 1 },
      ...(options.signal && { signal: options.signal })
    });
    return streamedMediaMarker(media);
  } catch (error) {
    await body.cancel().catch(() => undefined);
    if (options.signal?.aborted) throw error;
    log.warn("Streamed result could not be saved; reading it into memory", {
      error: error instanceof Error ? error.message : String(error)
    });
    return downloadResultBytes(url, options);
  }
}
