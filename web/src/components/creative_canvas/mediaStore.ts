/**
 * Local media bytes for the canvas prototype, kept in IndexedDB so boards
 * with many images stay out of localStorage. Items reference a `mediaKey`.
 */

import { useEffect, useState } from "react";

const DB_NAME = "nodetool-creative-canvas";
const STORE = "media";

let dbPromise: Promise<IDBDatabase> | null = null;

const openDb = (): Promise<IDBDatabase> => {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
};

export const putMedia = async (key: string, blob: Blob): Promise<void> => {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};

export const getMedia = async (key: string): Promise<Blob | null> => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).get(key);
    request.onsuccess = () => resolve((request.result as Blob) ?? null);
    request.onerror = () => reject(request.error);
  });
};

const urlCache = new Map<string, string>();

export const getMediaUrl = async (key: string): Promise<string | null> => {
  const cached = urlCache.get(key);
  if (cached) {
    return cached;
  }
  const blob = await getMedia(key);
  if (!blob) {
    return null;
  }
  const url = URL.createObjectURL(blob);
  urlCache.set(key, url);
  return url;
};

/** Store a blob and prime the URL cache so it renders without a reload. */
export const putMediaWithUrl = async (
  key: string,
  blob: Blob
): Promise<string> => {
  await putMedia(key, blob);
  const url = URL.createObjectURL(blob);
  urlCache.set(key, url);
  return url;
};

export const useMediaUrl = (key: string | undefined): string | null => {
  const [url, setUrl] = useState<string | null>(() =>
    key ? (urlCache.get(key) ?? null) : null
  );
  useEffect(() => {
    if (!key) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    getMediaUrl(key)
      .then((next) => {
        if (!cancelled) {
          setUrl(next);
        }
      })
      .catch((error: unknown) => {
        console.error("Canvas media load failed", error);
      });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return url;
};

export const loadImage = (url: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    // Media on another origin would taint the canvas it is drawn into.
    if (/^https?:/i.test(url)) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image ${url}`));
    img.src = url;
  });
