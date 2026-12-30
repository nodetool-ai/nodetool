import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  AudioPlayback as Audio,
  ResponsiveImage as Image,
  VideoPlayer as Video,
  type AudioPlaybackProps,
  type ResponsiveImageProps,
  type VideoPlayerProps,
  type ResolvedMediaUrl
} from "@nodetool-ai/ui/media";
import { useHost } from "./host.js";
import type { MediaLocator } from "./ports.js";

/** Never render a previous host or asset while the next URL is being resolved. */
export function useResolvedMediaUri(
  locator: MediaLocator | null | undefined,
  thumbnail = false
): ResolvedMediaUrl | null {
  const host = useHost();
  const { media } = host;
  const uri = (typeof locator === "string" ? locator : locator?.uri) ?? null;
  const id = typeof locator === "string" ? null : locator?.asset_id ?? null;
  // Returning to a locator starts a new lease, even if the intervening
  // request never resolved. Keep the port that owns this lease for cleanup.
  const request = useMemo(() => ({
    host, media, source: id ? { asset_id: id, uri } : uri, thumbnail
  }), [host, media, id, uri, thumbnail]);
  const [resolved, setResolved] = useState<{
    readonly request: typeof request;
    readonly url: ResolvedMediaUrl;
  } | null>(null);
  useEffect(() => {
    if (!request.source) {
      setResolved(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let activeUrl: ResolvedMediaUrl | null = null;
    void request.media.resolve(request.source, { thumbnail: request.thumbnail, signal }).then((url) => {
      if (signal.aborted) {
        if (url) {
          request.media.release?.(url);
        }
        return;
      }
      activeUrl = url;
      setResolved(url ? { request, url } : null);
    }).catch((error: unknown) => {
      if (!signal.aborted) {
        setResolved(null);
        request.host.notify.reportError(error instanceof Error ? error : new Error(String(error)), "Load media");
      }
    });
    return () => {
      controller.abort();
      if (activeUrl) {
        request.media.release?.(activeUrl);
      }
    };
  }, [request]);
  return resolved?.request === request ? resolved.url : null;
}

type Source = { readonly locator?: MediaLocator | null; readonly src?: ResolvedMediaUrl | "" };

export function ResponsiveImage({ locator, thumbnail, src, ...props }:
  Omit<ResponsiveImageProps, "src"> & Source & { readonly thumbnail?: boolean }
): ReactElement {
  const url = useResolvedMediaUri(locator, thumbnail);
  return <Image {...props} src={locator ? url ?? "" : src} />;
}

export function VideoPlayer({ locator, posterLocator, src, poster, ...props }:
  Omit<VideoPlayerProps, "src"> & Source & { readonly posterLocator?: MediaLocator | null }
): ReactElement {
  const url = useResolvedMediaUri(locator);
  const posterUrl = useResolvedMediaUri(posterLocator, true);
  return <Video {...props} src={locator ? url ?? "" : src} poster={posterLocator ? posterUrl ?? "" : poster} />;
}

export function AudioPlayback({ locator, src, ...props }:
  Omit<AudioPlaybackProps, "src"> & Source
): ReactElement {
  const url = useResolvedMediaUri(locator);
  return <Audio {...props} src={locator ? url ?? "" : src} />;
}
