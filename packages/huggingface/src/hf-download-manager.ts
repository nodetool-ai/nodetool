/**
 * HuggingFace download manager.
 *
 * Orchestrates downloading files from HuggingFace repositories with
 * progress tracking and cancellation support. Uses callback-based progress
 * reporting (no WebSocket dependency).
 *
 * Port of nodetool-core's `hf_download.py`, simplified for TypeScript.
 */

import { listFiles } from "@huggingface/hub";
import { resolveHfEndpoint } from "@nodetool-ai/config";

import { asyncHfDownload, hfRepoCacheDir } from "./hf-downloader.js";
import {
  downloadLlamaCppModel,
  isLlamaCppModelCached
} from "./llama-cpp-download.js";
import { resolveHfToken } from "./hf-auth.js";
import { augmentHfHubAccessError } from "./hf-access-errors.js";

import * as fsp from "node:fs/promises";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DownloadUpdate {
  status: "idle" | "progress" | "start" | "error" | "completed" | "cancelled";
  repo_id: string;
  path: string | null;
  model_type: string | null;
  downloaded_bytes: number;
  total_bytes: number;
  downloaded_files: number;
  current_files: string[];
  total_files: number;
  error?: string;
}

export type ProgressCallback = (update: DownloadUpdate) => void;

interface StartDownloadOptions {
  path?: string | null;
  allowPatterns?: string[] | null;
  ignorePatterns?: string[] | null;
  cacheDir?: string | null;
  modelType?: string | null;
  /**
   * Token for this download, in place of the manager's. `false` sends no
   * token at all. See resolveHfHubAccess.
   */
  token?: string | false | null;
  /**
   * Hub host for this download, such as a mirror from the user's stored
   * `HF_ENDPOINT` setting. Default: `resolveHfEndpoint()`.
   */
  endpoint?: string | null;
  onProgress?: ProgressCallback;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Tracks the state of a single download operation. */
interface DownloadState {
  repoId: string;
  path: string | null;
  modelType: string | null;
  downloadedBytes: number;
  totalBytes: number;
  status: "idle" | "progress" | "start" | "error" | "completed" | "cancelled";
  downloadedFiles: string[];
  currentFiles: string[];
  totalFiles: number;
  errorMessage: string | null;
  abortController: AbortController;
  listeners: Set<ProgressCallback>;
}

export interface DownloadStateSnapshot {
  repoId: string;
  path: string | null;
  modelType: string | null;
  downloadedBytes: number;
  totalBytes: number;
  status: DownloadState["status"];
  downloadedFiles: readonly string[];
  currentFiles: readonly string[];
  totalFiles: number;
  errorMessage: string | null;
}

/** Represents a file entry from the HF API tree listing. */
interface HfTreeEntry {
  type: string;
  path: string;
  size?: number;
}

// ---------------------------------------------------------------------------
// Pattern matching helpers (fnmatch-style)
// ---------------------------------------------------------------------------

type GlobToken = "*" | "**" | "?" | { literal: string };

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === "*") {
      let token: GlobToken = "*";
      if (pattern[i + 1] === "*") {
        token = "**";
        i += 2;
        if (pattern[i] === "/") {
          i++; // skip separator after **
        }
      } else {
        i++;
      }
      // Adjacent stars collapse: `**` absorbs `*`, so runs cost one token.
      const last = tokens[tokens.length - 1];
      if (last === "*" || last === "**") {
        if (token === "**") tokens[tokens.length - 1] = "**";
      } else {
        tokens.push(token);
      }
      continue;
    }
    tokens.push(c === "?" ? "?" : { literal: c });
    i++;
  }
  return tokens;
}

/**
 * Match a simple glob against a path: `*` (any chars except `/`), `**` (any
 * chars including `/`, plus a following `/`), `?` (one char except `/`).
 *
 * Patterns come from API callers, so this runs in O(pattern × path) time
 * instead of compiling to a backtracking RegExp, where a short pattern like
 * `*?*?*?…X` takes exponential time on the event loop.
 */
export function matchesGlob(pattern: string, filepath: string): boolean {
  const n = filepath.length;
  // reach[j]: the tokens consumed so far can match filepath[0, j).
  let reach = new Uint8Array(n + 1);
  reach[0] = 1;
  for (const token of tokenizeGlob(pattern)) {
    const next = new Uint8Array(n + 1);
    if (token === "*" || token === "**") {
      for (let j = 0; j <= n; j++) {
        if (reach[j]) {
          next[j] = 1;
        } else if (
          j > 0 &&
          next[j - 1] &&
          (token === "**" || filepath[j - 1] !== "/")
        ) {
          next[j] = 1;
        }
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (!reach[j - 1]) continue;
        const ch = filepath[j - 1];
        next[j] =
          token === "?" ? (ch !== "/" ? 1 : 0) : ch === token.literal ? 1 : 0;
      }
    }
    reach = next;
  }
  return reach[n] === 1;
}

function matchesAnyPattern(
  filepath: string,
  patterns: readonly string[] | null | undefined
): boolean {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((p) => matchesGlob(p, filepath));
}

/**
 * Weight/export formats the Python torch + diffusers runtime never loads. They
 * only ever duplicate the safetensors/bin weights already in the repo, so we
 * always skip them to avoid wasteful double-downloads (TF `.h5`, Flax
 * `.msgpack`, ONNX, TFLite, Rust `.ot`, …).
 */
export const ALWAYS_IGNORE_PATTERNS: readonly string[] = [
  "*.onnx",
  "*.onnx_data",
  "*.h5",
  "*.msgpack",
  "*.tflite",
  "*.pb",
  "*.ot",
  "**/*.onnx",
  "**/*.onnx_data",
  "**/*.h5",
  "**/*.msgpack",
  "**/*.tflite",
  "**/*.pb",
  "**/*.ot"
];

function filterFiles(
  files: HfTreeEntry[],
  allowPatterns?: string[] | null,
  ignorePatterns?: string[] | null
): HfTreeEntry[] {
  let result = files.filter((f) => f.type === "file");

  if (allowPatterns && allowPatterns.length > 0) {
    result = result.filter((f) => matchesAnyPattern(f.path, allowPatterns));
  }
  if (ignorePatterns && ignorePatterns.length > 0) {
    result = result.filter((f) => !matchesAnyPattern(f.path, ignorePatterns));
  }

  // Always drop redundant framework exports (ONNX/TF/Flax/…) — never loaded by
  // the runtime and only duplicating the torch weights.
  result = result.filter(
    (f) => !matchesAnyPattern(f.path, ALWAYS_IGNORE_PATTERNS)
  );

  // Prefer safetensors over the legacy PyTorch `.bin` format: when the selected
  // files already include any `*.safetensors` weights, the `*.bin` copies are
  // redundant. Repos that ship only `.bin` keep them untouched.
  const hasSafetensors = result.some((f) => f.path.endsWith(".safetensors"));
  if (hasSafetensors) {
    result = result.filter((f) => !f.path.endsWith(".bin"));
  }

  return result;
}

/**
 * Files of one repo downloaded at once. The Python worker uses the same cap
 * and variable (`NODETOOL_HF_DOWNLOAD_CONCURRENCY`, default 8): a repo with
 * dozens of shards otherwise opens dozens of Hub connections and invites
 * HTTP 429.
 */
export function hfDownloadConcurrency(): number {
  const value = Number(process.env["NODETOOL_HF_DOWNLOAD_CONCURRENCY"]);
  return Number.isInteger(value) && value > 0 ? value : 8;
}

/** Run `task` over `items` with at most `limit` in flight; settles like `Promise.allSettled`. */
async function settleWithLimit<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<PromiseSettledResult<void>[]> {
  const results: PromiseSettledResult<void>[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        await task(items[index]);
        results[index] = { status: "fulfilled", value: undefined };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

// ---------------------------------------------------------------------------
// Cache checking
// ---------------------------------------------------------------------------

/**
 * Check if a file already exists in the HF cache (snapshot directory).
 */
async function isFileCached(
  repoId: string,
  filePath: string,
  cacheDir?: string | null
): Promise<boolean> {
  const repoCache = hfRepoCacheDir(repoId, "model", cacheDir);
  const snapshotsDir = path.join(repoCache, "snapshots");

  try {
    const revisions = await fsp.readdir(snapshotsDir);
    for (const rev of revisions) {
      const candidate = path.join(snapshotsDir, rev, filePath);
      try {
        await fsp.access(candidate);
        return true;
      } catch {
        // not in this revision
      }
    }
  } catch {
    // snapshots dir doesn't exist
  }

  return false;
}

// ---------------------------------------------------------------------------
// Download plan
// ---------------------------------------------------------------------------

export interface HfDownloadPlanOptions {
  path?: string | null;
  allowPatterns?: string[] | null;
  ignorePatterns?: string[] | null;
  cacheDir?: string | null;
  modelType?: string | null;
  token?: string | null;
  endpoint?: string | null;
}

/** What a download would fetch, before any byte is written. */
export interface HfDownloadPlan {
  /** Files not yet in the cache, with their sizes in bytes. */
  files: Array<{ path: string; size: number }>;
  /** Sum of `files` sizes: the bytes the download would write. */
  totalBytes: number;
  /** Files the request selects that the cache already holds. */
  cachedFiles: string[];
}

/**
 * List the files a download of `repoId` would fetch, with the same filters
 * and cache check {@link DownloadManager.startDownload} applies, so a caller
 * can show the size and check free disk space before starting it.
 */
export async function planHfDownload(
  repoId: string,
  opts: HfDownloadPlanOptions = {}
): Promise<HfDownloadPlan> {
  const {
    path: filePath = null,
    allowPatterns = null,
    ignorePatterns = null,
    cacheDir = null,
    modelType = null,
    token = null
  } = opts;
  const treeEntries: HfTreeEntry[] = [];
  const listArgs: Parameters<typeof listFiles>[0] = {
    repo: { name: repoId, type: "model" },
    recursive: true,
    hubUrl: resolveHfEndpoint(opts.endpoint ?? null)
  };
  if (token) {
    listArgs.accessToken = token;
  }
  for await (const entry of listFiles(listArgs)) {
    treeEntries.push({ type: entry.type, path: entry.path, size: entry.size });
  }

  let files: HfTreeEntry[];
  if (filePath) {
    // When a specific path is requested, select it directly instead of dropping
    // it via whole-repo deduplication (ALWAYS_IGNORE_PATTERNS or preferring
    // .safetensors over .bin).
    files = treeEntries.filter((f) => f.type === "file" && f.path === filePath);
    if (allowPatterns && allowPatterns.length > 0) {
      files = files.filter((f) => matchesAnyPattern(f.path, allowPatterns));
    }
    if (ignorePatterns && ignorePatterns.length > 0) {
      files = files.filter((f) => !matchesAnyPattern(f.path, ignorePatterns));
    }
  } else {
    files = filterFiles(treeEntries, allowPatterns, ignorePatterns);
  }
  // The llama.cpp cache is a flat directory of GGUF files. README and
  // config files from a whole-repo request do not belong there.
  if (modelType === "llama_cpp") {
    files = files.filter((f) => f.path.toLowerCase().endsWith(".gguf"));
  }

  const plan: HfDownloadPlan = { files: [], totalBytes: 0, cachedFiles: [] };
  for (const file of files) {
    const cached =
      modelType === "llama_cpp"
        ? await isLlamaCppModelCached(repoId, file.path)
        : await isFileCached(repoId, file.path, cacheDir);
    if (cached) {
      plan.cachedFiles.push(file.path);
    } else {
      const size = file.size ?? 0;
      plan.files.push({ path: file.path, size });
      plan.totalBytes += size;
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// DownloadManager
// ---------------------------------------------------------------------------

export class DownloadManager {
  private downloads: Map<string, DownloadState> = new Map();
  private token: string | null;

  constructor(token?: string) {
    this.token = token ?? null;
  }

  /**
   * Start downloading a HuggingFace repository (or a single file).
   *
   * @param repoId  The HuggingFace repository id (e.g. `"user/repo"`).
   * @param opts    Download options including path, patterns, progress callback.
   */
  async startDownload(
    repoId: string,
    opts: StartDownloadOptions = {}
  ): Promise<void> {
    const {
      path: filePath = null,
      allowPatterns = null,
      ignorePatterns = null,
      cacheDir = null,
      modelType = null,
      token: requestToken = null,
      endpoint: requestEndpoint = null,
      onProgress
    } = opts;
    const endpoint = resolveHfEndpoint(requestEndpoint);

    const id = filePath ? `${repoId}/${filePath}` : repoId;

    // Reject if already running
    const existing = this.downloads.get(id);
    if (
      existing &&
      existing.status !== "completed" &&
      existing.status !== "error" &&
      existing.status !== "cancelled"
    ) {
      if (onProgress) {
        existing.listeners.add(onProgress);
        try {
          onProgress(this.toUpdate(existing));
        } catch {
          // Progress consumers must not interrupt the shared download.
        }
      }
      return;
    }

    const abortController = new AbortController();

    const state: DownloadState = {
      repoId,
      path: filePath,
      modelType,
      downloadedBytes: 0,
      totalBytes: 0,
      status: "start",
      downloadedFiles: [],
      currentFiles: [],
      totalFiles: 0,
      errorMessage: null,
      abortController,
      listeners: new Set(onProgress ? [onProgress] : [])
    };
    this.downloads.set(id, state);

    const emitProgress = () => {
      this.emitUpdate(state);
    };

    try {
      // Resolve token
      const token = await resolveHfToken(requestToken ?? this.token);

      const plan = await planHfDownload(repoId, {
        path: filePath,
        allowPatterns,
        ignorePatterns,
        cacheDir,
        modelType,
        token,
        endpoint
      });
      state.downloadedFiles.push(...plan.cachedFiles);
      const filesToDownload: HfTreeEntry[] = plan.files.map((file) => ({
        type: "file",
        path: file.path,
        size: file.size
      }));

      // `downloadedFiles` already counts the cached files, so the total must too.
      state.totalFiles = filesToDownload.length + plan.cachedFiles.length;
      state.totalBytes = plan.totalBytes;
      state.status = "progress";
      emitProgress();

      // Download the files, a bounded number at a time.
      const downloadFile = async (file: HfTreeEntry): Promise<void> => {
        if (abortController.signal.aborted) return;

        state.currentFiles.push(file.path);

        const onChunk = (delta: number, _total: number | null) => {
          state.downloadedBytes += delta;
          if (state.status === "idle" || state.status === "start") {
            state.status = "progress";
          }
          emitProgress();
        };

        if (modelType === "llama_cpp") {
          await downloadLlamaCppModel(repoId, file.path, {
            token,
            endpoint,
            progressCallback: onChunk,
            cancelSignal: abortController.signal
          });
        } else {
          await asyncHfDownload(repoId, file.path, {
            // `token` is already resolved. `false` keeps the downloader from
            // falling back to the implicit token when it is null.
            token: token ?? false,
            endpoint,
            cacheDir: cacheDir ?? undefined,
            progressCallback: onChunk,
            cancelSignal: abortController.signal
          });
        }

        state.downloadedFiles.push(file.path);
        state.currentFiles = state.currentFiles.filter((f) => f !== file.path);
      };

      const results = await settleWithLimit(
        filesToDownload,
        hfDownloadConcurrency(),
        downloadFile
      );

      // Check for cancellation
      if (abortController.signal.aborted) {
        state.status = "cancelled";
        emitProgress();
        return;
      }

      // Check for errors
      const errors = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (errors.length > 0) {
        const firstErr = errors[0].reason;
        state.status = "error";
        const raw =
          firstErr instanceof Error ? firstErr.message : String(firstErr);
        state.errorMessage = augmentHfHubAccessError(raw);
        emitProgress();
        return;
      }

      // A successful result is authoritative. Progress callbacks are best
      // effort and may omit cached/redirected response bodies, so make the
      // terminal frame internally consistent instead of allowing the UI to
      // downgrade a completed download back to a stalled progress state.
      state.downloadedBytes = state.totalBytes;
      state.status = "completed";
      emitProgress();
    } catch (err) {
      if (abortController.signal.aborted) {
        state.status = "cancelled";
      } else {
        state.status = "error";
        const raw = err instanceof Error ? err.message : String(err);
        state.errorMessage = augmentHfHubAccessError(raw);
      }
      emitProgress();
    }
  }

  /**
   * Cancel an ongoing download.
   */
  cancelDownload(id: string): void {
    const state = this.downloads.get(id);
    if (!state) return;
    state.abortController.abort();
    state.status = "cancelled";
    this.emitUpdate(state);
  }

  /**
   * Return an immutable snapshot of a tracked download without starting,
   * cancelling, or otherwise changing it.
   */
  getDownloadState(id: string): DownloadStateSnapshot | null {
    const state = this.downloads.get(id);
    return state ? this.snapshot(state) : null;
  }

  /**
   * Return the most relevant tracked state for a repository, including
   * file-specific downloads whose internal id is `repo/path`.
   */
  getRepositoryDownloadState(repoId: string): DownloadStateSnapshot | null {
    let fallback: DownloadState | null = null;
    for (const state of this.downloads.values()) {
      if (state.repoId !== repoId) continue;
      if (
        state.status === "idle" ||
        state.status === "start" ||
        state.status === "progress"
      ) {
        return this.snapshot(state);
      }
      fallback = state;
    }
    return fallback ? this.snapshot(fallback) : null;
  }

  /** Return bounded immutable snapshots for transport and UI adapters. */
  listDownloadStates(limit = 200): DownloadStateSnapshot[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new RangeError("Download state limit must be between 1 and 500.");
    }
    return [...this.downloads.values()]
      .slice(-limit)
      .map((state) => this.snapshot(state));
  }

  private snapshot(state: DownloadState): DownloadStateSnapshot {
    return {
      repoId: state.repoId,
      path: state.path,
      modelType: state.modelType,
      downloadedBytes: state.downloadedBytes,
      totalBytes: state.totalBytes,
      status: state.status,
      downloadedFiles: [...state.downloadedFiles],
      currentFiles: [...state.currentFiles],
      totalFiles: state.totalFiles,
      errorMessage: state.errorMessage
    };
  }

  private toUpdate(state: DownloadState): DownloadUpdate {
    const update: DownloadUpdate = {
      status: state.status,
      repo_id: state.repoId,
      path: state.path,
      model_type: state.modelType,
      downloaded_bytes: state.downloadedBytes,
      total_bytes: state.totalBytes,
      downloaded_files: state.downloadedFiles.length,
      current_files: [...state.currentFiles],
      total_files: state.totalFiles
    };
    if (state.errorMessage) {
      update.error = state.errorMessage;
    }
    return update;
  }

  private emitUpdate(state: DownloadState): void {
    const update = this.toUpdate(state);
    for (const listener of state.listeners) {
      try {
        listener(update);
      } catch {
        // Progress consumers must not interrupt or fail the shared download.
      }
    }
    if (
      state.status === "completed" ||
      state.status === "error" ||
      state.status === "cancelled"
    ) {
      state.listeners.clear();
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton factory
// ---------------------------------------------------------------------------

const _managers = new Map<string, DownloadManager>();

/**
 * Get or create a singleton `DownloadManager` for the given user.
 */
export function getDownloadManager(userId?: string): DownloadManager {
  const key = userId ?? "__default__";
  let manager = _managers.get(key);
  if (!manager) {
    manager = new DownloadManager();
    _managers.set(key, manager);
  }
  return manager;
}

/**
 * Return an already-created manager without creating per-user state.
 * Intended for side-effect-free status/readiness checks.
 */
export function getExistingDownloadManager(
  userId?: string
): DownloadManager | null {
  return _managers.get(userId ?? "__default__") ?? null;
}
