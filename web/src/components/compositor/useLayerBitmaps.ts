/**
 * useLayerBitmaps — resolve layer image URLs to decoded `ImageBitmap`s.
 *
 * The preview uploads each bitmap to a GPU texture. Bitmaps are cached by URL
 * so re-renders (pan, transform drag) don't re-decode, and stale entries are
 * closed when their URL changes or the layer goes away.
 */

import { useEffect, useRef, useState } from "react";

interface LoadedBitmap {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export type BitmapMap = Record<string, LoadedBitmap | null>;

async function decode(url: string): Promise<ImageBitmap | null> {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    return await createImageBitmap(blob);
  } catch {
    return null;
  }
}

/** Map of layer id → image URL. Missing/undefined URLs resolve to `null`. */
export function useLayerBitmaps(urls: Record<string, string | undefined>): BitmapMap {
  const [bitmaps, setBitmaps] = useState<BitmapMap>({});
  // Committed url-per-id: updated only when the decoded bitmap is committed.
  const loadedUrlRef = useRef<Map<string, string>>(new Map());
  // Currently decoding url-per-id, so unrelated layer updates do not cancel or duplicate it.
  const inFlightUrlRef = useRef<Map<string, string>>(new Map());
  // Independent per-layer generation counters so cancelled/superseded decodes never commit.
  const layerGenRef = useRef<Map<string, number>>(new Map());
  const unmountedRef = useRef(false);
  const bitmapsRef = useRef<BitmapMap>({});
  bitmapsRef.current = bitmaps;

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      for (const entry of Object.values(bitmapsRef.current)) {
        entry?.bitmap.close();
      }
      bitmapsRef.current = {};
      loadedUrlRef.current.clear();
      inFlightUrlRef.current.clear();
      layerGenRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const loadedUrls = loadedUrlRef.current;
    const inFlightUrls = inFlightUrlRef.current;
    const layerGens = layerGenRef.current;

    const bumpGeneration = (id: string): number => {
      const nextGen = (layerGens.get(id) ?? 0) + 1;
      layerGens.set(id, nextGen);
      return nextGen;
    };

    const removedIds: string[] = [];
    const clearedIds: string[] = [];

    for (const id of new Set([
      ...Object.keys(bitmapsRef.current),
      ...loadedUrls.keys(),
      ...inFlightUrls.keys()
    ])) {
      if (!(id in urls)) {
        bumpGeneration(id);
        loadedUrls.delete(id);
        inFlightUrls.delete(id);
        removedIds.push(id);
      }
    }

    for (const [id, url] of Object.entries(urls)) {
      if (!url) {
        if (loadedUrls.has(id) || inFlightUrls.has(id) || bitmapsRef.current[id] !== null) {
          bumpGeneration(id);
          loadedUrls.delete(id);
          inFlightUrls.delete(id);
          clearedIds.push(id);
        }
        continue;
      }

      if (loadedUrls.get(id) === url) {
        if (inFlightUrls.has(id)) {
          bumpGeneration(id);
          inFlightUrls.delete(id);
        }
        continue;
      }

      if (inFlightUrls.get(id) === url) {
        continue;
      }

      const gen = bumpGeneration(id);
      inFlightUrls.set(id, url);

      void decode(url).then((bitmap) => {
        if (unmountedRef.current || layerGens.get(id) !== gen) {
          bitmap?.close();
          return;
        }
        inFlightUrls.delete(id);
        loadedUrls.set(id, url);
        const entry: LoadedBitmap | null = bitmap
          ? { bitmap, width: bitmap.width, height: bitmap.height }
          : null;
        setBitmaps((prev) => {
          const old = prev[id];
          if (old && old.bitmap !== entry?.bitmap) {
            old.bitmap.close();
          }
          return { ...prev, [id]: entry };
        });
      });
    }

    if (removedIds.length > 0 || clearedIds.length > 0) {
      setBitmaps((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of removedIds) {
          if (id in next) {
            next[id]?.bitmap.close();
            delete next[id];
            changed = true;
          }
        }
        for (const id of clearedIds) {
          if (next[id] !== null) {
            next[id]?.bitmap.close();
            next[id] = null;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [urls]);

  return bitmaps;
}
