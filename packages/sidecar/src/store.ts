/**
 * The store port of the sidecar: the daemon store of the owner. It reads the
 * bytes of an asset, the source of an edit, a video edit or a transcription,
 * from the path that `assets.localPath` of the daemon answers. The daemon
 * guarantees that the path is a regular file inside the project folder of the
 * asset, so the sidecar adds no containment check.
 */
import { daemonStoreOf } from "@nodetool-ai/daemon-store/node";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import type { DaemonLinkClient } from "./daemon-link.js";

/** The store port on the daemon `client` reaches, for the daemon's owner `ownerId`. */
export function sidecarStoreOf(client: DaemonLinkClient, ownerId: string): ProcessingContextModelInterfaces {
  return daemonStoreOf(client, ownerId);
}
