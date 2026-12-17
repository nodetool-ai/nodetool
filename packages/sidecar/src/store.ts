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

/** The asset id of an `asset://<id>[.ext]` reference or a bare id. */
export function assetIdOf(reference: string): string {
  const path = reference.trim().replace(/^asset:\/\//, "").split(/[?#]/)[0] ?? "";
  const name = path.split("/").pop() ?? path;
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The store port on the daemon `client` reaches, for the daemon's owner `ownerId`. */
export function sidecarStoreOf(client: DaemonLinkClient, ownerId: string): ProcessingContextModelInterfaces {
  return daemonStoreOf(client, ownerId);
}
