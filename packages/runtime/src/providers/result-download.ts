/**
 * The download of a provider's result file.
 *
 * A billed result can be a video of hundreds of megabytes. Reading it with
 * `arrayBuffer()` held the whole file, then a copy, in memory. Here the body
 * is read chunk by chunk: into the seam's media sink when the seam streams
 * results into assets (`persist.stream`), or into one bounded buffer when the
 * caller needs the bytes.
 *
 * Downloads of billed results retry transient HTTP statuses (`429, 500, 502,
 * 503, 504`) and network/stream errors with exponential backoff and
 * `Retry-After` support under a single shared attempt budget, while never
 * retrying unsafe URLs, size-limit violations, or non-retryable 4xx responses.
 */
import { createLogger } from "@nodetool-ai/config";
import { currentGenerationMediaSink } from "../generation-receipt.js";
import {
  streamedMediaMarker,
  type StreamedMediaSlot
} from "../streamed-media.js";
import {
  MAX_BACKOFF_MS,
  RETRYABLE_STATUS,
  retryAfterMs,
  sleep
} from "./http-transport.js";
import { UnsafeUrlError, safeFetch } from "./safe-url.js";

const log = createLogger("nodetool.runtime.result-download");

/** The largest result read into memory. Matches the host artifact cap. */
export const MAX_RESULT_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_INITIAL_BACKOFF_MS = 500;

type ResultFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ResultDownloadOptions {
  signal?: AbortSignal;
  /** Defaults to `safeFetch`: https to a public host, every redirect checked. */
  fetch?: ResultFetch;
  /** Label of the provider in error messages, such as `FAL`. */
  label?: string;
  /** Defaults to {@link MAX_RESULT_DOWNLOAD_BYTES}. */
  maxBytes?: number;
  /** Maximum total HTTP attempts across open, body read, and fallback. Defaults to 4. */
  maxAttempts?: number;
  /** Initial retry delay in milliseconds. Defaults to 500. */
  initialBackoffMs?: number;
}

class NonRetryableDownloadError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "NonRetryableDownloadError";
  }
}

interface AttemptBudget {
  used: number;
  readonly max: number;
  delay: number;
}

function createBudget(options: ResultDownloadOptions): AttemptBudget {
  return {
    used: 0,
    max: Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)),
    delay: Math.max(0, options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS)
  };
}

function nextDelay(budget: AttemptBudget, waitOverride?: number): number {
  const wait = waitOverride ?? budget.delay;
  budget.delay = Math.min(
    budget.delay * 2 || DEFAULT_INITIAL_BACKOFF_MS,
    MAX_BACKOFF_MS
  );
  return wait;
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    return true;
  }
  return (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

async function openResultWithBudget(
  url: string,
  options: ResultDownloadOptions,
  budget: AttemptBudget
): Promise<Response> {
  const init = options.signal ? { signal: options.signal } : undefined;

  while (budget.used < budget.max) {
    options.signal?.throwIfAborted();
    budget.used += 1;
    let res: Response;
    try {
      res = options.fetch
        ? await options.fetch(url, init)
        : await safeFetch(url, init);
    } catch (err) {
      if (
        err instanceof UnsafeUrlError ||
        isAbort(err, options.signal) ||
        budget.used >= budget.max
      ) {
        throw err;
      }
      await sleep(nextDelay(budget), options.signal);
      continue;
    }

    if (res.ok) return res;

    // Release the connection: an unread body keeps it from the pool.
    await res.body?.cancel().catch(() => undefined);
    const retryable = RETRYABLE_STATUS.has(res.status);
    if (!retryable || budget.used >= budget.max) {
      throw new NonRetryableDownloadError(
        `Failed to download ${options.label ?? "provider"} result: ${res.status}`,
        res.status
      );
    }
    const wait = retryAfterMs(res.headers?.get("Retry-After"), budget.delay);
    await sleep(nextDelay(budget, wait), options.signal);
  }

  throw new Error(
    `Failed to download ${options.label ?? "provider"} result`
  );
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
      throw new NonRetryableDownloadError(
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
 * Wrap a readable byte stream with a hard upper bound so streamed downloads
 * cannot write more than `maxBytes` into an asset sink.
 */
function createBoundedStream(
  source: ReadableStream<Uint8Array>,
  options: ResultDownloadOptions
): ReadableStream<Uint8Array> {
  const max = options.maxBytes ?? MAX_RESULT_DOWNLOAD_BYTES;
  let total = 0;
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        total += value.byteLength;
        if (total > max) {
          await reader.cancel().catch(() => undefined);
          controller.error(
            new NonRetryableDownloadError(
              `${options.label ?? "Provider"} result is larger than ${max} bytes`
            )
          );
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    }
  });
}

async function downloadResultBytesWithBudget(
  url: string,
  options: ResultDownloadOptions,
  budget: AttemptBudget
): Promise<Uint8Array> {
  while (budget.used < budget.max) {
    const res = await openResultWithBudget(url, options, budget);
    try {
      return await readBounded(res.body, options);
    } catch (err) {
      if (
        err instanceof NonRetryableDownloadError ||
        err instanceof UnsafeUrlError ||
        isAbort(err, options.signal) ||
        budget.used >= budget.max
      ) {
        throw err;
      }
      await sleep(nextDelay(budget), options.signal);
    }
  }
  throw new Error(
    `Failed to download ${options.label ?? "provider"} result`
  );
}

/**
 * Download a result into memory, chunk by chunk and bounded, retrying
 * transient network or stream failures under a single attempt budget so a
 * billed result is not lost.
 */
export async function downloadResultBytes(
  url: string,
  options: ResultDownloadOptions = {}
): Promise<Uint8Array> {
  return downloadResultBytesWithBudget(url, options, createBudget(options));
}

function mediaType(res: Response): string | null {
  const header = res.headers.get("content-type");
  const type = header?.split(";", 1)[0]?.trim().toLowerCase();
  return type ? type : null;
}

/**
 * Download one result a provider method returns as media. Inside a seam
 * that streams results, the body goes through a size-bounded stream into the
 * seam's media sink, and the answer is a marker for that asset
 * (`streamed-media.ts`). Otherwise the answer is the bytes.
 *
 * When the sink cannot save the asset and attempts remain in the shared
 * budget, the result is downloaded into memory so a billed result is not lost
 * to a storage failure. Size-limit violations and aborts never fall back.
 */
export async function downloadResultMedia(
  url: string,
  options: ResultDownloadOptions & { slot?: StreamedMediaSlot } = {}
): Promise<Uint8Array> {
  const budget = createBudget(options);
  const sink = currentGenerationMediaSink();
  if (!sink) return downloadResultBytesWithBudget(url, options, budget);
  const res = await openResultWithBudget(url, options, budget);
  const body = res.body;
  if (!body) return new Uint8Array(0);
  const bounded = createBoundedStream(body, options);
  try {
    const media = await sink.save({
      stream: bounded,
      contentType: mediaType(res),
      slot: options.slot ?? { index: 0, count: 1 },
      ...(options.signal && { signal: options.signal })
    });
    return streamedMediaMarker(media);
  } catch (error) {
    await bounded.cancel().catch(() => undefined);
    if (
      error instanceof NonRetryableDownloadError ||
      error instanceof UnsafeUrlError ||
      isAbort(error, options.signal) ||
      budget.used >= budget.max
    ) {
      throw error;
    }
    log.warn("Streamed result could not be saved; reading it into memory", {
      error: error instanceof Error ? error.message : String(error)
    });
    return downloadResultBytesWithBudget(url, options, budget);
  }
}
