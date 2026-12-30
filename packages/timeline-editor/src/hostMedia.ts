import { useHost } from "@nodetool-ai/editor-kit/host";
import type { MediaPort } from "@nodetool-ai/editor-kit/ports";

// Bind once per port so many clips can share one in-flight request.
const readers = new WeakMap<MediaPort, MediaPort["get"]>();

export function useAssetReader(): MediaPort["get"] {
  const { media } = useHost();
  let get = readers.get(media);
  if (!get) {
    get = media.get.bind(media);
    readers.set(media, get);
  }
  return get;
}
