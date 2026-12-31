import { type TimelineInstance, useTimelineInstance } from "../../stores/TimelineInstance.js";
/**
 * useAudioPeaks
 *
 * Loads the waveform peaks of an audio asset: a fixed-resolution
 * `Float32Array` of channel-0 abs-max values for drawing waveform thumbnails
 * on timeline clips, plus the decoded length of the audio.
 *
 * The server computes the peaks with libav and caches them on disk
 * (`GET /api/assets/:id/peaks`), so the browser never fetches or decodes the
 * audio file itself. Results are also cached here per view, keyed by
 * the asset's media URL: every clip on the same asset shares one array, and a
 * file referenced in place carries its mtime in that URL, so a relinked file
 * gets new peaks.
 */
import { useEffect, useState } from "react";

import { isFiniteNumber, isObjectLike } from "@nodetool-ai/editor-kit/predicates";

/** Resolution of the cached full-asset peaks array. */
export const FULL_ASSET_PEAK_COUNT = 2000;

interface PeaksResult {
  peaks: Float32Array;
  durationMs: number;
}

function createPeaksCache() {
  return {
    peaksCache: new Map<string, PeaksResult>(),
    inFlight: new Map<string, Promise<PeaksResult | null>>()
  };
}

type PeaksCache = ReturnType<typeof createPeaksCache>;

const viewCaches = new WeakMap<TimelineInstance, PeaksCache>();

function cacheFor(view: TimelineInstance): PeaksCache {
  let cache = viewCaches.get(view);
  if (!cache) {
    cache = createPeaksCache();
    viewCaches.set(view, cache);
  }
  return cache;
}

function parsePeaks(body: unknown): PeaksResult | null {
  if (!isObjectLike(body)) return null;
  const peaks = body["peaks"];
  const durationMs = body["duration_ms"];
  if (!Array.isArray(peaks) || !isFiniteNumber(durationMs)) return null;
  return { peaks: Float32Array.from(peaks as number[]), durationMs };
}

async function loadPeaks(
  { peaksCache, inFlight }: PeaksCache,
  assetId: string,
  cacheKey: string,
  read: (id: string, count: number) => Promise<unknown>
): Promise<PeaksResult | null> {
  const cached = peaksCache.get(cacheKey);
  if (cached) return cached;
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const promise = (async () => {
    try {
      const result = parsePeaks(await read(assetId, FULL_ASSET_PEAK_COUNT));
      if (!result) {
        throw new Error(`Malformed peaks response for ${assetId}`);
      }
      peaksCache.set(cacheKey, result);
      return result;
    } catch (error) {
      console.warn("Failed to load audio peaks:", error);
      return null;
    } finally {
      inFlight.delete(cacheKey);
    }
  })();
  inFlight.set(cacheKey, promise);
  return promise;
}

interface UseAudioPeaksResult {
  peaks: Float32Array | null;
  durationMs: number | null;
}

const EMPTY: UseAudioPeaksResult = { peaks: null, durationMs: null };

/**
 * Peaks for `assetId`. `mediaUrl` is the asset's media URL from
 * `getAssetMediaUrl`: it keys the cache (it changes when the file does) and
 * nothing is loaded until it is known.
 */
export function useAudioPeaks(
  assetId: string | undefined,
  mediaUrl: string | undefined
): UseAudioPeaksResult {
  const view = useTimelineInstance();
  const { loadAudioPeaks } = view.services;
  const cache = cacheFor(view);
  const { peaksCache } = cache;
  const [state, setState] = useState<UseAudioPeaksResult>(() => {
    const cached = mediaUrl ? peaksCache.get(mediaUrl) : undefined;
    return cached ?? EMPTY;
  });

  useEffect(() => {
    if (!assetId || !mediaUrl || !loadAudioPeaks) {
      setState(EMPTY);
      return;
    }
    const cached = peaksCache.get(mediaUrl);
    if (cached) {
      setState(cached);
      return;
    }
    let cancelled = false;
    setState(EMPTY);
    void loadPeaks(cache, assetId, mediaUrl, loadAudioPeaks).then((result) => {
      if (cancelled || !result) return;
      setState(result);
    });
    return () => {
      cancelled = true;
    };
  }, [assetId, mediaUrl, loadAudioPeaks, cache, peaksCache]);

  return state;
}
