/**
 * Background thumbnail repair for video, audio, and other raster-thumbnailed
 * assets whose `<id>_thumb.jpg` is missing from storage.
 *
 * Mirrors `video-proxy.ts`: one deduplicated, concurrency-bounded queue that
 * checks thumbnail existence, reuses `generateThumbnailForStoredAsset`,
 * confirms the object landed, remembers failed source versions so offline or
 * unreadable files never tight-loop, and publishes `ModelChangeEvent.UPDATED`
 * on `resourceChangeBus` so open clients refresh automatically.
 */
import { promises as fsp } from "node:fs";
import { createLogger } from "@nodetool-ai/config";
import { Asset, ModelChangeEvent } from "@nodetool-ai/models";
import type { ThumbnailStatus } from "@nodetool-ai/protocol/api-schemas/assets.js";
import {
  assetKeyCandidates,
  assetKeyOwner,
  FileStorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";
import { localAssetPath } from "@nodetool-ai/asset-services/asset-paths";
import { verifiedExternalPath } from "@nodetool-ai/asset-services/external-asset-lookup";
import { isProjectAssetOffline } from "@nodetool-ai/asset-services/project-asset-file";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import {
  assetHasRasterThumbnail,
  generateThumbnailForStoredAsset,
  hasStoredThumbnail,
  thumbnailKey
} from "@nodetool-ai/asset-services/thumbnail";
import {
  resourceChangeBus,
  serializeModelChange
} from "./resource-change-bus.js";
import { assetIdFromKey, isRuntimeScratchKey } from "./storage-access.js";

const log = createLogger("nodetool.thumbnail-repair");

/** Maximum thumbnails generated concurrently in the background. */
export const DEFAULT_THUMBNAIL_REPAIR_CONCURRENCY = 2;

/** Cap in-memory failure and version caches in long-lived servers. */
const MAX_TRACKED_ASSETS = 10_000;

/** Delay before the startup backfill sweep touches disk on local installs. */
const DEFAULT_BACKFILL_DELAY_MS = 5_000;

/** Assets scanned per batch during the startup backfill sweep. */
const DEFAULT_BACKFILL_BATCH_SIZE = 25;

type ThumbnailAssetFields = Pick<
  Asset,
  | "id"
  | "user_id"
  | "content_type"
  | "external_path"
  | "workspace_path"
  | "metadata"
  | "size"
  | "updated_at"
>;

export interface ThumbnailRepairJob {
  assetId: string;
  userId: string;
  sourceVersion?: string;
}

export type ThumbnailRepairOutcome = "created" | "ready" | "gone" | "failed";

export interface ThumbnailRepairResult {
  outcome: ThumbnailRepairOutcome;
  sourceVersion: string | null;
}

export type ThumbnailRepairRunner = (
  job: ThumbnailRepairJob,
  signal: AbortSignal
) => Promise<ThumbnailRepairResult>;

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED_ASSETS) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

let repairVersionSeq = 0;
const repairedVersions = new Map<string, number>();

export function recordRepairedThumbnailVersion(assetId: string): number {
  repairVersionSeq += 1;
  const version = Date.now() * 1000 + (repairVersionSeq % 1000);
  setBounded(repairedVersions, assetId, version);
  return version;
}

/**
 * Monotonic version token for an asset whose missing thumbnail was repaired in
 * this process, or null if untouched. Pure O(1) in-memory lookup for
 * `toAssetResponse` so local `/api/storage/` thumbnail URLs bust cached 404s.
 */
export function getRepairedThumbnailVersion(assetId: string): number | null {
  return repairedVersions.get(assetId) ?? null;
}

/**
 * Version string of the asset's current source bytes, plus whether the source
 * is known offline. Changes whenever the local file is replaced/relinked or
 * the row's metadata/size/updated_at advances.
 */
async function thumbnailSourceState(
  adapter: StorageAdapter,
  asset: ThumbnailAssetFields
): Promise<{ version: string; offline: boolean }> {
  if (asset.external_path) {
    const verified = await verifiedExternalPath(asset);
    if (!verified) {
      return {
        version: `offline:${asset.external_path}:${asset.updated_at}`,
        offline: true
      };
    }
    try {
      const info = await fsp.stat(verified);
      return {
        version: `file:${info.size}:${Math.trunc(info.mtimeMs)}`,
        offline: false
      };
    } catch {
      return {
        version: `offline:${asset.external_path}:${asset.updated_at}`,
        offline: true
      };
    }
  }
  if (isProjectAssetOffline(asset)) {
    return {
      version: `offline:${asset.workspace_path ?? ""}:${asset.updated_at}`,
      offline: true
    };
  }
  const local = await localAssetPath(
    adapter,
    asset.user_id,
    asset.id,
    asset.content_type
  );
  if (local) {
    try {
      const info = await fsp.stat(local);
      return {
        version: `file:${info.size}:${Math.trunc(info.mtimeMs)}`,
        offline: false
      };
    } catch {
      // Fall back to row version if the file vanished between lookup and stat.
    }
  }
  return {
    version: `row:${asset.size ?? ""}:${asset.updated_at}:${asset.workspace_path ?? ""}`,
    offline: false
  };
}

async function removeStoredThumbnails(
  adapter: StorageAdapter,
  userId: string,
  assetId: string
): Promise<void> {
  for (const key of assetKeyCandidates(userId, thumbnailKey(assetId))) {
    try {
      await adapter.delete(adapter.uriForKey(key));
    } catch {
      // Best-effort cleanup of a thumbnail for an asset deleted mid-job.
    }
  }
}

/**
 * Deduplicated, concurrency-bounded background queue for missing thumbnails.
 * Remembers failed source versions so missing, offline, or unreadable files do
 * not tight-loop.
 */
export class ThumbnailRepairQueue {
  private readonly pending: ThumbnailRepairJob[] = [];
  private readonly active = new Map<
    string,
    { abort: AbortController; done: Promise<void> }
  >();
  private readonly failures = new Map<string, string>();
  private readonly idleWaiters: Array<() => void> = [];
  private readonly concurrency: number;

  constructor(
    private readonly runner: ThumbnailRepairRunner,
    concurrency = DEFAULT_THUMBNAIL_REPAIR_CONCURRENCY
  ) {
    this.concurrency = Math.max(1, Math.floor(concurrency));
  }

  enqueue(job: ThumbnailRepairJob): boolean {
    if (this.active.has(job.assetId)) return false;
    if (this.pending.some((p) => p.assetId === job.assetId)) return false;
    if (
      job.sourceVersion !== undefined &&
      this.failures.get(job.assetId) === job.sourceVersion
    ) {
      return false;
    }
    this.pending.push({ ...job });
    this.pump();
    return true;
  }

  status(
    assetId: string,
    sourceVersion: string
  ): "queued" | "running" | "failed" | null {
    if (this.active.has(assetId)) return "running";
    if (this.pending.some((p) => p.assetId === assetId)) return "queued";
    return this.failures.get(assetId) === sourceVersion ? "failed" : null;
  }

  clearFailure(assetId: string): void {
    this.failures.delete(assetId);
  }

  cancel(assetId: string): Promise<void> {
    const index = this.pending.findIndex((p) => p.assetId === assetId);
    if (index >= 0) this.pending.splice(index, 1);
    const active = this.active.get(assetId);
    if (active) active.abort.abort();
    this.failures.delete(assetId);
    this.notifyIfIdle();
    return active?.done ?? Promise.resolve();
  }

  cancelAll(): void {
    this.pending.splice(0);
    for (const { abort } of this.active.values()) {
      abort.abort();
    }
    this.notifyIfIdle();
  }

  idle(): Promise<void> {
    if (this.active.size === 0 && this.pending.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Test seam: drop failure memory and pending items between test cases. */
  reset(): void {
    this.cancelAll();
    this.failures.clear();
  }

  private pump(): void {
    while (this.active.size < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift();
      if (!job) break;
      const abort = new AbortController();
      let settleDone!: () => void;
      const done = new Promise<void>((resolve) => {
        settleDone = resolve;
      });
      this.active.set(job.assetId, { abort, done });
      void this.runner(job, abort.signal)
        .then(({ outcome, sourceVersion }) => {
          if (abort.signal.aborted) return;
          if (outcome === "failed" && sourceVersion !== null) {
            setBounded(this.failures, job.assetId, sourceVersion);
          } else if (outcome === "created" || outcome === "ready") {
            this.failures.delete(job.assetId);
          }
        })
        .catch((err: unknown) => {
          if (!abort.signal.aborted && job.sourceVersion !== undefined) {
            setBounded(this.failures, job.assetId, job.sourceVersion);
          }
          log.warn("thumbnail repair job failed", {
            assetId: job.assetId,
            error: String(err)
          });
        })
        .finally(() => {
          this.active.delete(job.assetId);
          settleDone();
          this.pump();
          this.notifyIfIdle();
        });
    }
    this.notifyIfIdle();
  }

  private notifyIfIdle(): void {
    if (this.active.size > 0 || this.pending.length > 0) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

export async function runThumbnailRepairJob(
  job: ThumbnailRepairJob,
  signal: AbortSignal
): Promise<ThumbnailRepairResult> {
  if (signal.aborted) return { outcome: "gone", sourceVersion: null };
  const asset = await Asset.find(job.userId, job.assetId);
  if (!asset || !assetHasRasterThumbnail(asset.content_type)) {
    return { outcome: "gone", sourceVersion: null };
  }
  const adapter = getAssetAdapter();
  const source = await thumbnailSourceState(adapter, asset);
  if (source.offline) {
    return { outcome: "failed", sourceVersion: source.version };
  }
  if (await hasStoredThumbnail(asset.user_id, asset.id, adapter)) {
    return { outcome: "ready", sourceVersion: source.version };
  }
  if (signal.aborted) return { outcome: "gone", sourceVersion: source.version };

  await generateThumbnailForStoredAsset(
    asset.user_id,
    asset.id,
    asset.content_type
  );

  const current = await Asset.find(job.userId, job.assetId);
  if (signal.aborted || !current) {
    if (!current) {
      await removeStoredThumbnails(adapter, asset.user_id, asset.id);
    }
    return { outcome: "gone", sourceVersion: null };
  }
  const currentSource = await thumbnailSourceState(adapter, current);
  if (currentSource.version !== source.version) {
    return { outcome: "gone", sourceVersion: null };
  }
  if (!(await hasStoredThumbnail(asset.user_id, asset.id, adapter))) {
    return { outcome: "failed", sourceVersion: source.version };
  }

  recordRepairedThumbnailVersion(asset.id);
  // The row is unchanged, so no model observer reports the new thumbnail.
  resourceChangeBus.publish(
    serializeModelChange(current, ModelChangeEvent.UPDATED)
  );
  return { outcome: "created", sourceVersion: source.version };
}

/** Server-wide thumbnail repair queue. */
export const thumbnailRepairQueue = new ThumbnailRepairQueue(
  runThumbnailRepairJob
);

/**
 * Check whether `asset` already has a stored thumbnail; if missing, enqueue a
 * deduplicated background repair and return the current status.
 */
export async function ensureAssetThumbnail(
  asset: ThumbnailAssetFields
): Promise<ThumbnailStatus> {
  if (!assetHasRasterThumbnail(asset.content_type)) return "none";
  const adapter = getAssetAdapter();
  if (await hasStoredThumbnail(asset.user_id, asset.id, adapter)) {
    return "ready";
  }
  const source = await thumbnailSourceState(adapter, asset);
  if (source.offline) return "none";
  const existing = thumbnailRepairQueue.status(asset.id, source.version);
  if (existing !== null) return existing;
  thumbnailRepairQueue.enqueue({
    assetId: asset.id,
    userId: asset.user_id,
    sourceVersion: source.version
  });
  return thumbnailRepairQueue.status(asset.id, source.version) ?? "queued";
}

const keyLookupsInFlight = new Set<string>();

/**
 * Lazy background trigger on a `/api/storage/*_thumb.jpg` 404 miss. Always
 * returns synchronously so it never delays the 404 response.
 */
export function scheduleThumbnailRepairForKey(
  userId: string,
  key: string
): void {
  if (!key.endsWith("_thumb.jpg") || isRuntimeScratchKey(key)) return;
  const owner = assetKeyOwner(key) ?? userId;
  const assetId = assetIdFromKey(key);
  if (!assetId) return;
  const dedupeKey = `${owner}/${assetId}`;
  if (keyLookupsInFlight.has(dedupeKey)) return;
  keyLookupsInFlight.add(dedupeKey);
  void (async () => {
    try {
      const asset = await Asset.find(owner, assetId);
      if (
        !asset ||
        typeof asset.content_type !== "string" ||
        !assetHasRasterThumbnail(asset.content_type)
      ) {
        return;
      }
      await ensureAssetThumbnail(asset);
    } catch {
      // Best-effort lazy repair; never surface errors from a 404 hook.
    } finally {
      keyLookupsInFlight.delete(dedupeKey);
    }
  })();
}

/**
 * Cancel queued/running repair work for a deleted, relinked, or updated asset
 * and drop any remembered failure or repaired URL version. Resolves once any
 * already-running repair for `assetId` finishes exiting.
 */
export function cancelThumbnailRepair(assetId: string): Promise<void> {
  repairedVersions.delete(assetId);
  return thumbnailRepairQueue.cancel(assetId);
}

/** Test seam: reset queue failures, in-flight lookups, and repaired versions. */
export function resetThumbnailRepairState(): void {
  thumbnailRepairQueue.reset();
  repairedVersions.clear();
  keyLookupsInFlight.clear();
}

export interface ThumbnailBackfillOptions {
  delayMs?: number;
  batchSize?: number;
}

/**
 * Deferred, cancellable startup sweep on local file storage that repairs
 * missing thumbnails for existing video and audio assets without blocking
 * boot or making network HEAD calls against cloud buckets.
 */
export function startThumbnailBackfillSweep(
  options: ThumbnailBackfillOptions = {}
): () => void {
  const delayMs = options.delayMs ?? DEFAULT_BACKFILL_DELAY_MS;
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE);
  let stopped = false;

  const runSweep = async (): Promise<void> => {
    if (stopped) return;
    const adapter = getAssetAdapter();
    if (!(adapter instanceof FileStorageAdapter)) return;

    let rows: Asset[];
    try {
      rows = await Asset.allForMigration();
    } catch (err) {
      log.warn("thumbnail backfill scan failed", { error: String(err) });
      return;
    }

    const candidates = rows.filter(
      (asset) =>
        asset.content_type.startsWith("video/") ||
        asset.content_type.startsWith("audio/")
    );
    let queuedInBatch = 0;
    for (const asset of candidates) {
      if (stopped) return;
      try {
        const status = await ensureAssetThumbnail(asset);
        if (status === "queued" || status === "running") {
          queuedInBatch += 1;
          if (queuedInBatch >= batchSize) {
            queuedInBatch = 0;
            await thumbnailRepairQueue.idle();
          }
        }
      } catch (err) {
        log.warn("thumbnail backfill check failed", {
          assetId: asset.id,
          error: String(err)
        });
      }
      // Yield between checks so the event loop serves requests promptly.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };

  const timer = setTimeout(() => {
    void runSweep();
  }, delayMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearTimeout(timer);
    thumbnailRepairQueue.cancelAll();
  };
}
