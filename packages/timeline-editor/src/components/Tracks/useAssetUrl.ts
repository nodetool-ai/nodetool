/**
 * useAssetUrl
 *
 * Resolves a stored asset id or package URI through the host's media port.
 * Returns undefined until the asset resolves, when there is no id, or when the
 * asset is unavailable. A resolution still in flight when the id changes is
 * discarded so a slow earlier asset can never overwrite a newer one.
 *
 * The URL comes from `getAssetMediaUrl`, so for a file referenced in place it
 * carries the file's mtime and the URL-keyed caches (peaks, filmstrips) miss
 * after a relink. A relink bumps the asset's revision, which resolves it again.
 */

import { useEffect, useState } from "react";
import { getAssetMediaUrl } from "@nodetool-ai/editor-kit/assetMedia";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { useAssetReader } from "../../hostMedia.js";
import { useAssetRevision, useTimelineInstance } from "../../stores/TimelineInstance.js";
import { packageClipMediaUrl, readClipMedia } from "../packageClipMedia.js";
import { sharedAssetRequest } from "./sharedAssetRequest.js";

export function useAssetUrl(assetId: string | undefined): string | undefined {
  const getAsset = useAssetReader();
  const { media } = useHost();
  const { services } = useTimelineInstance();
  const revision = useAssetRevision(assetId);
  const [url, setUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!assetId) {
      setUrl(undefined);
      return;
    }
    const packageUrl = packageClipMediaUrl(assetId, services.resolveStaticMediaUri);
    if (packageUrl) {
      setUrl(packageUrl);
      return;
    }
    const controller = new AbortController();
    setUrl(undefined);
    readClipMedia(assetId, (id) => sharedAssetRequest(getAsset, id), media, controller.signal)
      .then((asset) => {
        if (!controller.signal.aborted) {
          setUrl(getAssetMediaUrl(asset) ?? undefined);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUrl(undefined);
        }
      });
    return () => controller.abort();
  }, [assetId, getAsset, media, revision, services.resolveStaticMediaUri]);

  return url;
}
