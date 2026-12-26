/**
 * Download utilities for llama.cpp models.
 *
 * Downloads GGUF files from HuggingFace to the llama.cpp native cache
 * directory using llama.cpp's flat file naming convention:
 *  - `{org}_{repo}_{filename}.gguf`
 *  - `{org}_{repo}_{filename}.gguf.etag`
 *  - `manifest={org}={repo}={tag}.json`
 *
 * Cache directory (llama.cpp's own rules, see `getLlamaCppCacheDir` in
 * `@nodetool-ai/config`):
 *  - `$LLAMA_CACHE` when set
 *  - macOS:   `~/Library/Caches/llama.cpp/`
 *  - Linux:   `$XDG_CACHE_HOME/llama.cpp/` (fallback `~/.cache/llama.cpp/`)
 *  - Windows: `%LOCALAPPDATA%/llama.cpp/`
 *
 * Uses native `fetch()` for all HTTP and `node:fs/promises` for file I/O.
 *
 * Port of nodetool-core's `llama_cpp_download.py`.
 */

import type * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { getLlamaCppCacheDir, resolveHfEndpoint } from "@nodetool-ai/config";

// ---------------------------------------------------------------------------
// Path validation helpers
// ---------------------------------------------------------------------------

function hasUnsafePathChars(value: string): boolean {
  return (
    value.includes("\\") || value.includes("\0") || value.includes(":")
  );
}

function parseSafeRepoId(repoId: string): { org: string; repo: string } {
  if (!repoId || hasUnsafePathChars(repoId)) {
    throw new Error(`Invalid HuggingFace repoId: ${repoId}`);
  }
  const parts = repoId.split("/");
  if (parts.length < 1 || parts.length > 2) {
    throw new Error(`Invalid HuggingFace repoId: ${repoId}`);
  }
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      throw new Error(`Invalid HuggingFace repoId: ${repoId}`);
    }
  }
  return parts.length === 2
    ? { org: parts[0], repo: parts[1] }
    : { org: "", repo: parts[0] };
}

function normalizeSafeFilename(filename: string): string {
  if (!filename || hasUnsafePathChars(filename)) {
    throw new Error(`Invalid HuggingFace filename: ${filename}`);
  }
  const stripped = filename.replace(/^\/+/, "");
  if (!stripped) {
    throw new Error(`Invalid HuggingFace filename: ${filename}`);
  }
  const segments = stripped.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new Error(`Invalid HuggingFace filename: ${filename}`);
    }
  }
  return stripped;
}

function validateSafeTag(tag: string): string {
  if (
    !tag ||
    tag === "." ||
    tag === ".." ||
    tag.includes("/") ||
    hasUnsafePathChars(tag)
  ) {
    throw new Error(`Invalid llama.cpp manifest tag: ${tag}`);
  }
  return tag;
}

function joinCacheChildPath(cacheDir: string, filename: string): string {
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    filename.includes("/") ||
    hasUnsafePathChars(filename)
  ) {
    throw new Error(`Invalid llama.cpp cache filename: ${filename}`);
  }
  const resolvedDir = path.resolve(cacheDir);
  const resolvedTarget = path.resolve(resolvedDir, filename);
  if (path.dirname(resolvedTarget) !== resolvedDir) {
    throw new Error(`Path escapes llama.cpp cache directory: ${filename}`);
  }
  return path.join(cacheDir, filename);
}

function parseContentLength(header: string | null): number | null {
  if (header == null) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function writeChunk(
  writable: fs.WriteStream,
  chunk: Uint8Array,
  getStreamError: () => Error | null
): Promise<void> {
  const existingError = getStreamError();
  if (existingError) {
    return Promise.reject(existingError);
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    writable.once("error", onError);
    writable.write(chunk, (err) => {
      writable.off("error", onError);
      if (settled) return;
      settled = true;
      const failure = err ?? getStreamError();
      if (failure) {
        reject(failure);
      } else {
        resolve();
      }
    });
  });
}

function finishWritable(
  writable: fs.WriteStream,
  getStreamError: () => Error | null
): Promise<void> {
  const existingError = getStreamError();
  if (existingError) {
    return Promise.reject(existingError);
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let finished = false;
    const cleanup = () => {
      writable.off("finish", onFinish);
      writable.off("error", onError);
      writable.off("close", onClose);
    };
    const onFinish = () => {
      finished = true;
      if (writable.closed && !settled) {
        settled = true;
        cleanup();
        const err = getStreamError();
        if (err) reject(err);
        else resolve();
      }
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = getStreamError();
      if (err) {
        reject(err);
      } else if (!finished) {
        reject(new Error("Write stream closed before finishing"));
      } else {
        resolve();
      }
    };
    writable.once("finish", onFinish);
    writable.once("error", onError);
    writable.once("close", onClose);
    writable.end();
  });
}

function destroyWritable(writable: fs.WriteStream): Promise<void> {
  if (writable.closed) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    writable.once("close", () => resolve());
    writable.destroy();
  });
}

// ---------------------------------------------------------------------------
// Cache directory helpers
// ---------------------------------------------------------------------------

/**
 * Compute the flat cache filename for a model.
 *
 * llama.cpp uses flat naming: `{org}_{repo}_{filename}`
 *
 * @example
 * getLlamaCppModelFilename("ggml-org/gemma-3-1b-it-GGUF", "gemma-3-1b-it-Q4_K_M.gguf")
 * // => "ggml-org_gemma-3-1b-it-GGUF_gemma-3-1b-it-Q4_K_M.gguf"
 */
export function getLlamaCppModelFilename(
  repoId: string,
  filename: string
): string {
  parseSafeRepoId(repoId);
  const cleanFilename = normalizeSafeFilename(filename);
  // The cache is flat: a file in a repo subdirectory (a sharded
  // `Q4_K_M/model-00001-of-00002.gguf`) is flattened too, so it neither needs
  // a missing subdirectory nor hides from a top-level scan.
  const flatFile = cleanFilename.replaceAll("/", "_");
  return `${repoId.replaceAll("/", "_")}_${flatFile}`;
}

/**
 * Full path to the expected location of a model in the llama.cpp cache.
 */
export function getLlamaCppModelPath(repoId: string, filename: string): string {
  const cacheDir = getLlamaCppCacheDir();
  const flatFilename = getLlamaCppModelFilename(repoId, filename);
  return joinCacheChildPath(cacheDir, flatFilename);
}

/**
 * Check if a GGUF model exists in the llama.cpp cache.
 */
export async function isLlamaCppModelCached(
  repoId: string,
  filename: string
): Promise<boolean> {
  const modelPath = getLlamaCppModelPath(repoId, filename);
  try {
    await fsp.access(modelPath);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Download options
// ---------------------------------------------------------------------------

interface DownloadLlamaCppModelOptions {
  token?: string | null;
  progressCallback?: (deltaBytes: number, totalBytes: number | null) => void;
  cancelSignal?: AbortSignal;
  tag?: string;
  /** Hub host; default: {@link resolveHfEndpoint}. */
  endpoint?: string | null;
}

// ---------------------------------------------------------------------------
// Main download function
// ---------------------------------------------------------------------------

/**
 * Download a GGUF model to the llama.cpp cache directory.
 *
 * Downloads directly to the llama.cpp native cache using their flat
 * filename convention. Also creates:
 *  - `{flatFilename}.etag` for cache validation
 *  - `manifest={org}={repo}={tag}.json` for llama.cpp compatibility
 *
 * @returns Path to the downloaded model file.
 */
export async function downloadLlamaCppModel(
  repoId: string,
  filename: string,
  opts: DownloadLlamaCppModelOptions = {}
): Promise<string> {
  const {
    token = null,
    progressCallback,
    cancelSignal,
    tag = "latest",
    endpoint
  } = opts;

  const { org, repo } = parseSafeRepoId(repoId);
  const cleanFilename = normalizeSafeFilename(filename);
  const safeTag = validateSafeTag(tag);

  const cacheDir = getLlamaCppCacheDir();
  const flatFilename = getLlamaCppModelFilename(repoId, cleanFilename);
  const outputPath = joinCacheChildPath(cacheDir, flatFilename);
  const etagPath = joinCacheChildPath(cacheDir, `${flatFilename}.etag`);
  const manifestPath = joinCacheChildPath(
    cacheDir,
    `manifest=${org}=${repo}=${safeTag}.json`
  );

  await fsp.mkdir(cacheDir, { recursive: true });

  // Build the Hub URL on the configured host (the public Hub or a mirror).
  const hfUrl = `${resolveHfEndpoint(endpoint)}/${repoId}/resolve/main/${cleanFilename}`;

  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  // Get file metadata via HEAD
  const headResp = await fetch(hfUrl, {
    method: "HEAD",
    headers,
    redirect: "follow",
    signal: cancelSignal
  });
  if (!headResp.ok) {
    throw new Error(
      `HEAD ${hfUrl} failed: ${headResp.status} ${headResp.statusText}`
    );
  }

  const headContentLength = parseContentLength(
    headResp.headers.get("content-length")
  );
  const etagRaw = headResp.headers.get("etag") || "";
  const etagStripped = etagRaw.replace(/^"|"$/g, "");

  // Check if already cached with same etag
  if (etagStripped.length > 0) {
    try {
      await fsp.access(outputPath);
      const cachedEtag = (await fsp.readFile(etagPath, "utf-8"))
        .trim()
        .replace(/^"|"$/g, "");
      if (cachedEtag === etagStripped) {
        if (progressCallback && headContentLength) {
          progressCallback(headContentLength, headContentLength);
        }
        return outputPath;
      }
    } catch {
      // Not cached or etag file missing -- proceed with download
    }
  }

  // Download the file. The temp name is unique per call so two concurrent
  // downloads of the same file never write into one another.
  const tempPath = `${outputPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;

  const resp = await fetch(hfUrl, {
    method: "GET",
    headers,
    redirect: "follow",
    signal: cancelSignal
  });
  if (!resp.ok) {
    throw new Error(`GET ${hfUrl} failed: ${resp.status} ${resp.statusText}`);
  }
  if (!resp.body) {
    throw new Error(`No response body for ${hfUrl}`);
  }

  const hasContentEncoding = Boolean(resp.headers.get("content-encoding"));
  const getContentLength = hasContentEncoding
    ? null
    : parseContentLength(resp.headers.get("content-length"));
  const expectedSize = hasContentEncoding
    ? null
    : (getContentLength ?? headContentLength);
  const progressTotal = expectedSize ?? headContentLength;

  let downloaded = 0;
  let completed = false;
  const fd = await fsp.open(tempPath, "w");
  const writable = fd.createWriteStream();
  let streamError: Error | null = null;
  writable.on("error", (err: Error) => {
    streamError ??= err;
  });

  try {
    const reader = resp.body.getReader();
    for (;;) {
      if (cancelSignal?.aborted) {
        reader.cancel().catch(() => undefined);
        throw new Error("Download cancelled");
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      await writeChunk(writable, value, () => streamError);

      downloaded += value.length;
      progressCallback?.(value.length, progressTotal);
    }

    if (expectedSize !== null && downloaded !== expectedSize) {
      throw new Error(
        `Incomplete download for ${hfUrl}: expected ${expectedSize} bytes, received ${downloaded}`
      );
    }

    await finishWritable(writable, () => streamError);
    completed = true;
  } finally {
    if (!completed) {
      await destroyWritable(writable);
      await fd.close().catch(() => undefined);
      // Any failure, including an abort that rejects a pending read, must not
      // leave a multi-GB partial file behind.
      await fsp.unlink(tempPath).catch(() => undefined);
    }
  }

  // Windows can temporarily refuse replacement while another download or
  // reader holds the destination. Keep the previous model intact on failure.
  try {
    for (let attempt = 0; ; attempt++) {
      cancelSignal?.throwIfAborted();
      try {
        await fsp.rename(tempPath, outputPath);
        break;
      } catch (error) {
        if (
          process.platform !== "win32" ||
          attempt === 10 ||
          !(error instanceof Error) ||
          !("code" in error) ||
          (error.code !== "EPERM" && error.code !== "EACCES")
        ) {
          throw error;
        }
        await delay(10 * (attempt + 1), undefined, { signal: cancelSignal });
      }
    }
  } catch (error) {
    await fsp.unlink(tempPath).catch(() => undefined);
    throw error;
  }

  // Write etag file (keep quotes for llama-server compatibility)
  if (etagRaw) {
    await fsp.writeFile(etagPath, etagRaw, "utf-8");
  }

  // Create manifest file for llama.cpp compatibility
  const manifest = {
    name: repo,
    version: safeTag,
    ggufFile: {
      rfilename: cleanFilename,
      size: expectedSize ?? downloaded
    },
    metadata: {
      author: org,
      repo_id: repoId
    }
  };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

  return outputPath;
}
