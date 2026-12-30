/**
 * Thumbnail hooks for stored video and audio assets, with background server
 * repair and client-side fallback.
 *
 * The server mints `thumb_url` for video and audio assets from a deterministic
 * storage key without checking that `<id>_thumb.jpg` exists (and returns `null`
 * on cloud buckets when missing). When the thumbnail is missing:
 *   1. If an `assetId` is provided, we ask the server's idempotent
 *      `assets.ensureThumbnail` mutation to enqueue a deduplicated background
 *      repair (generating a video poster frame or audio `showwavespic`
 *      waveform). Once ready, the failed probe state clears and the tile paints
 *      the freshly generated thumbnail.
 *   2. For video assets, while the stored thumbnail is missing or repairing, we
 *      decode a poster frame in the browser through the timeline filmstrip
 *      extractor so the tile is never blank.
 *   3. For audio assets, we return `null` while missing or repairing so the
 *      caller renders a clean audio icon fallback until the waveform arrives.
 */
import { useEffect, useState } from "react";

import {
  extractVideoFrames,
  getThumbnails,
  requestThumbnailsFrom,
  subscribeThumbnails
} from "@nodetool-ai/timeline-editor/components/Tracks/clipThumbnails";
import { withApiBase } from "../stores/BASE_URL";
import { trpcClient } from "../trpc/client";

/** Width of the decoded video poster fallback. Matches the server thumbnail's long edge. */
const POSTER_WIDTH_PX = 512;
/** Seek offset for the video poster fallback — the first second is often black. */
const POSTER_TIME_SECONDS = 1;
/** Backoff polls while a background repair is queued/running (backup for WS updates). */
const REPAIR_POLL_DELAYS_MS = [1500, 3000, 6000];

type ProbeState = "pending" | "ok" | "failed";

/** Probe results per thumbnail URL, so a 404 is paid for once per URL. */
const probes = new Map<string, ProbeState>();
const probeSubscribers = new Map<string, Set<() => void>>();
/** Maps a missing probe key (original URL or `missing:<id>`) to its repaired URL. */
const repairedUrls = new Map<string, string>();
/** Tracks keys for which background repair has already been requested in this session. */
const repairRequested = new Set<string>();
const repairTimers = new Map<string, ReturnType<typeof setTimeout>>();

function notifyProbe(key: string): void {
  const set = probeSubscribers.get(key);
  if (!set) return;
  for (const cb of set) cb();
}

function clearRepairTimer(key: string): boolean {
  const timer = repairTimers.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    repairTimers.delete(key);
    return true;
  }
  return false;
}

function subscribeProbe(key: string, cb: () => void): () => void {
  let set = probeSubscribers.get(key);
  if (!set) {
    set = new Set();
    probeSubscribers.set(key, set);
  }
  set.add(cb);
  return () => {
    set?.delete(cb);
    if (set && set.size === 0) {
      probeSubscribers.delete(key);
      if (clearRepairTimer(key)) {
        repairRequested.delete(key);
      }
    }
  };
}

/**
 * Load `url` in a detached `Image` to learn whether the stored thumbnail is
 * really there. Nothing is drawn from it — the browser cache makes the
 * subsequent paint free.
 */
function probeThumbnail(url: string): void {
  if (probes.has(url)) return;
  probes.set(url, "pending");
  if (typeof Image === "undefined") {
    probes.set(url, "failed");
    return;
  }
  const img = new Image();
  img.onload = () => {
    probes.set(url, "ok");
    notifyProbe(url);
  };
  img.onerror = () => {
    probes.set(url, "failed");
    notifyProbe(url);
  };
  img.src = url;
}

/** Mark `url` as failed if an `<img>` element failed before the detached probe settled. */
export function markThumbnailProbeFailed(url: string | null | undefined): void {
  if (!url) return;
  if (probes.get(url) === "failed") return;
  probes.set(url, "failed");
  notifyProbe(url);
}

/** Clear a cached failure for `url` so the next render re-probes it cleanly. */
export function clearFailedThumbnailProbe(url: string): void {
  if (probes.get(url) === "failed") {
    probes.delete(url);
  }
  repairRequested.delete(url);
  clearRepairTimer(url);
  notifyProbe(url);
}

/**
 * Ask the server to repair a missing thumbnail in the background once per
 * missing key. When the server reports `ready`, clear the failed probe state
 * and store the refreshed URL so subscribed tiles repaint immediately.
 */
function requestThumbnailRepair(assetId: string, key: string): void {
  if (repairRequested.has(key)) return;
  const mutate = trpcClient?.assets?.ensureThumbnail?.mutate;
  if (typeof mutate !== "function") return;
  repairRequested.add(key);

  const poll = async (attempt: number): Promise<void> => {
    try {
      const result = await mutate({ id: assetId });
      if (result.status === "ready") {
        clearRepairTimer(key);
        const normalized = withApiBase(result.thumb_url);
        const nextUrl =
          normalized ?? (key.startsWith("missing:") ? null : key);
        probes.delete(key);
        if (nextUrl) {
          probes.delete(nextUrl);
          repairedUrls.set(key, nextUrl);
        }
        notifyProbe(key);
        return;
      }
      if (result.status === "queued" || result.status === "running") {
        if ((probeSubscribers.get(key)?.size ?? 0) === 0) {
          clearRepairTimer(key);
          repairRequested.delete(key);
          return;
        }
        if (attempt < REPAIR_POLL_DELAYS_MS.length) {
          clearRepairTimer(key);
          const timer = setTimeout(() => {
            repairTimers.delete(key);
            void poll(attempt + 1);
          }, REPAIR_POLL_DELAYS_MS[attempt]);
          repairTimers.set(key, timer);
        }
      }
    } catch {
      // Repair is best-effort; drop the session guard so a later remount can
      // retry after a transient transport or server error.
      clearRepairTimer(key);
      repairRequested.delete(key);
    }
  };

  void poll(0);
}

/** Cache key for a decoded video poster, namespaced away from filmstrip strips. */
function posterKey(videoUrl: string): string {
  return `poster:${videoUrl}`;
}

/**
 * Shared probe + background repair state for a stored raster thumbnail.
 * Returns the resolved thumbnail URL when available/pending, or `null` when
 * missing or failed.
 */
function useRepairedThumbnail(
  thumbUrl: string | null | undefined,
  assetId: string | null | undefined
): { url: string | null; failed: boolean } {
  const [, force] = useState(0);
  const repairKey = thumbUrl ?? (assetId ? `missing:${assetId}` : null);
  const effectiveUrl =
    (repairKey ? repairedUrls.get(repairKey) : undefined) ?? thumbUrl ?? null;

  useEffect(() => {
    const bump = () => force((v) => v + 1);
    const unsubs: Array<() => void> = [];
    if (repairKey) {
      unsubs.push(subscribeProbe(repairKey, bump));
    }
    if (effectiveUrl) {
      probeThumbnail(effectiveUrl);
      if (effectiveUrl !== repairKey) {
        unsubs.push(subscribeProbe(effectiveUrl, bump));
      }
    }
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [repairKey, effectiveUrl]);

  const probe = effectiveUrl ? probes.get(effectiveUrl) : undefined;
  const failed = !effectiveUrl || probe === "failed";

  useEffect(() => {
    if (!assetId || !repairKey || !failed) return;
    requestThumbnailRepair(assetId, repairKey);
  }, [assetId, repairKey, failed]);

  return {
    url: effectiveUrl && probe !== "failed" ? effectiveUrl : null,
    failed
  };
}

/**
 * The poster to paint for a video asset: the server thumbnail when it loads
 * (repaired in the background when missing), otherwise a frame decoded in the
 * browser, otherwise `null`.
 */
export function useVideoThumbnail(
  thumbUrl: string | null | undefined,
  videoUrl: string | null | undefined,
  assetId?: string | null
): string | null {
  const [, force] = useState(0);
  const { url: resolvedThumb, failed } = useRepairedThumbnail(thumbUrl, assetId);

  // Only decode once the stored thumbnail is known to be missing, so the
  // common case never spins up a video element.
  const fallbackUrl = failed && videoUrl ? videoUrl : null;

  useEffect(() => {
    if (!fallbackUrl) return;
    const key = posterKey(fallbackUrl);
    requestThumbnailsFrom(key, () =>
      extractVideoFrames(
        fallbackUrl,
        [POSTER_TIME_SECONDS],
        POSTER_WIDTH_PX
      ).then((frames) =>
        frames.map(({ time, dataUrl }) => ({ time, dataUrl }))
      )
    );
    return subscribeThumbnails(key, () => force((v) => v + 1));
  }, [fallbackUrl]);

  if (resolvedThumb) {
    return resolvedThumb;
  }
  if (!fallbackUrl) return null;
  return getThumbnails(posterKey(fallbackUrl))?.[0]?.dataUrl ?? null;
}

/**
 * The waveform thumbnail URL for an audio asset: the server-generated
 * `showwavespic` JPEG when present (repaired in the background when missing),
 * or `null` while missing/repairing so the caller shows an audio icon fallback.
 */
export function useAudioThumbnail(
  thumbUrl: string | null | undefined,
  assetId?: string | null
): string | null {
  return useRepairedThumbnail(thumbUrl, assetId).url;
}

/**
 * A stored picture that nothing on the server can repair: its URL while it
 * loads or once it did, and whether it is missing. Without a URL it is missing.
 */
export function useStoredPicture(
  url: string | null | undefined
): { url: string | null; failed: boolean } {
  return useRepairedThumbnail(url, null);
}

/** Test seam: forget probe results, repaired URLs, and pending repair polls. */
export function resetVideoThumbnailProbes(): void {
  probes.clear();
  probeSubscribers.clear();
  repairedUrls.clear();
  repairRequested.clear();
  for (const timer of repairTimers.values()) clearTimeout(timer);
  repairTimers.clear();
}
