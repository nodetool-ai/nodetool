/**
 * The store port of the sidecar: the daemon store with this process's files
 * and the asset file resolver, so `readAssetBytes` reads the source of an
 * edit, a video edit or a transcription.
 */
import { homedir } from "node:os";

import { daemonClientCall, daemonStoreOf } from "@nodetool-ai/daemon-store/node";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { assetFileResolver, projectParents } from "./asset-files.js";
import type { DaemonLinkClient } from "./daemon-link.js";

export interface SidecarStoreOptions {
  /** The environment of the process, for PROJECTS_DIR. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The home folder, for `~`. Default `os.homedir()`. */
  home?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The store port on the daemon `client` reaches, for the daemon's owner `ownerId`. */
export function sidecarStoreOf(
  client: DaemonLinkClient,
  ownerId: string,
  options: SidecarStoreOptions = {}
): ProcessingContextModelInterfaces {
  const call = daemonClientCall(client);
  const env = options.env ?? {};
  const home = options.home ?? homedir();
  // The resolver reads the PROJECTS_DIR setting through the store it serves,
  // declared below. It runs only after the store exists.
  const localPath = assetFileResolver({
    async readRow(id) {
      const reply = await call("rows.get", { kind: "asset", id });
      return isRecord(reply.payload) ? reply.payload : null;
    },
    async projectParents() {
      const setting = (await store.getSetting?.({ userId: ownerId, key: "PROJECTS_DIR" })) ?? null;
      return projectParents(setting, env, home);
    }
  });
  const store = daemonStoreOf(client, ownerId, { localPath });
  return store;
}
