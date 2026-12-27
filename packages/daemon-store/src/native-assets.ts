import { copyFile, writeFile } from "node:fs/promises";
import type { DaemonClient } from "@nodetool-ai/daemon-client";

type Asset = Record<string, unknown> & { id: string };
type Metadata = Record<string, unknown>;
export type AssetPage = { assets: Asset[]; next: string | null };
type Placement = {
  name: string;
  contentType: string;
  projectId?: string;
  parentId?: string;
  workflowId?: string;
  nodeId?: string;
  jobId?: string;
  duration?: number;
  metadata?: Metadata;
};
type Source = { path: string } | { bytes: Uint8Array };

type AssetUpdateFields = {
  name?: string;
  parentId?: string;
  favorite?: boolean;
  metadata?: Metadata;
  expectedMetadata?: Metadata | null;
  expectedUpdatedAt?: string;
};

export interface NativeAssetService {
  list(query?: Record<string, unknown>): Promise<AssetPage>;
  search(text: string, query?: Record<string, unknown>): Promise<AssetPage>;
  watch(
    options: Omit<Parameters<DaemonClient["subscribe"]>[0], "kinds">
  ): ReturnType<DaemonClient["subscribe"]>;
  get(id: string): Promise<Asset>;
  importFile(source: Source, placement: Placement): Promise<Asset>;
  replaceFile(id: string, source: Source, expectedUpdatedAt?: string): Promise<Asset>;
  update(id: string, fields: AssetUpdateFields): Promise<Asset>;
  removeEntityMarker(id: string, expectedMetadata: Metadata): Promise<Asset>;
  createFolder(name: string, projectId?: string, parentId?: string): Promise<Asset>;
  relink(id: string, path: string): Promise<Asset>;
  remove(id: string): Promise<{ deleted_asset_ids: string[] }>;
}

export interface AssetConnection {
  service(): Promise<NativeAssetService>;
  close(): Promise<void>;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

function assetRow(value: unknown): Asset {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("id" in value) ||
    typeof value.id !== "string"
  ) {
    throw new Error("The daemon answered no asset row");
  }
  // SAFETY: Checked above that `value` is a non-null, non-array object with a string `id` property.
  return value as Asset;
}

/** One owner-bound transport shared with the server's daemon-backed store. */
export function createNativeAssetService(
  daemon: Pick<DaemonClient, "call" | "subscribe" | "welcome">
): NativeAssetService {
  function body(reply: Awaited<ReturnType<DaemonClient["call"]>>): unknown {
    return reply.payload?.length ? JSON.parse(decoder.decode(reply.payload)) : reply.result;
  }
  async function row(method: string, params: Record<string, unknown>): Promise<Asset> {
    return assetRow(body(await daemon.call(method, params)));
  }
  async function stageAndPublish(method: "assets.import" | "assets.replaceBytes", source: Source, placement: Placement, replacement?: { id: string; expectedUpdatedAt?: string }) {
    const connection = daemon.welcome;
    if (!connection) throw new Error("No active asset daemon connection");
    const options = { assertWelcome(welcome: typeof connection) {
      if (welcome !== connection) throw new Error("The asset daemon reconnected during staging");
    }};
    const { result } = await daemon.call("assets.stage", {
      name: placement.name, contentType: placement.contentType, projectId: placement.projectId, replaceAssetId: replacement?.id
    }, undefined, options);
    if (!result || typeof result !== "object" || !("handle" in result) || typeof result.handle !== "string" ||
        !("path" in result) || typeof result.path !== "string") {
      throw new Error("The daemon answered no asset staging path");
    }
    const { handle, path } = result;
    try {
      if ("path" in source) await copyFile(source.path, path);
      else await writeFile(path, source.bytes, { flag: "r+" });
      const { parentId, workflowId, nodeId, jobId, duration, metadata } = placement;
      const params = replacement ? { ...replacement, handle } :
        { handle, parentId, workflowId, nodeId, jobId, duration, metadata };
      return assetRow(body(await daemon.call(method, params, undefined, options)));
    } catch (error) {
      await daemon.call("assets.discard", { handle }, undefined, options).catch(() => undefined);
      throw error;
    }
  }
  const api: NativeAssetService = {
    async list(query: Record<string, unknown> = {}): Promise<AssetPage> {
      const raw = body(await daemon.call("rows.list", { kind: "asset", query }));
      if (
        !raw ||
        typeof raw !== "object" ||
        !("assets" in raw) ||
        !("next" in raw) ||
        !Array.isArray(raw.assets) ||
        (raw.next !== null && typeof raw.next !== "string")
      ) {
        throw new Error("The daemon answered no asset page");
      }
      // SAFETY: Checked above that `raw.assets` is an array and `raw.next` is string or null.
      return raw as AssetPage;
    },
    search(text: string, query: Record<string, unknown> = {}) {
      return api.list({ ...query, search: text });
    },
    watch(options: Omit<Parameters<DaemonClient["subscribe"]>[0], "kinds">) {
      return daemon.subscribe({ ...options, kinds: ["asset"] });
    },
    async get(id: string) {
      const value = body(await daemon.call("rows.get", { kind: "asset", id }));
      if (value === null) throw Object.assign(new Error("Asset not found"), { code: "not_found" });
      return assetRow(value);
    },
    importFile(source: Source, placement: Placement) { return stageAndPublish("assets.import", source, placement); },
    async replaceFile(id: string, source: Source, expectedUpdatedAt?: string) {
      const asset = await api.get(id);
      const replacement: { id: string; expectedUpdatedAt?: string } = { id: asset.id };
      if (expectedUpdatedAt !== undefined) {
        replacement.expectedUpdatedAt = expectedUpdatedAt;
      }
      return stageAndPublish("assets.replaceBytes", source, {
        name: String(asset.name), contentType: String(asset.content_type),
        projectId: typeof asset.project_id === "string" ? asset.project_id : undefined
      }, replacement);
    },
    async update(id: string, fields: AssetUpdateFields) {
      if (fields.metadata !== undefined && fields.expectedMetadata === undefined) {
        const current = await api.get(id);
        const rawMetadata = current.metadata ?? null;
        let expectedMetadata: Metadata | null = null;
        if (rawMetadata !== null && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)) {
          // SAFETY: Checked above that `rawMetadata` is a non-null, non-array object matching `Metadata`.
          expectedMetadata = rawMetadata as Metadata;
        }
        fields = { ...fields, expectedMetadata };
      }
      return row("assets.updateMetadata", { ...fields, id });
    },
    removeEntityMarker(id: string, expectedMetadata: Metadata) {
      if (!Object.hasOwn(expectedMetadata, "nodetool_entity")) throw new Error("The asset has no entity marker");
      const metadata = { ...expectedMetadata };
      delete metadata.nodetool_entity;
      return api.update(id, { metadata, expectedMetadata });
    },
    createFolder(name: string, projectId?: string, parentId = "") {
      return row("assets.createFolder", { name, projectId, parentId });
    },
    relink(id: string, path: string) { return row("assets.relinkExternal", { id, path }); },
    async remove(id: string): Promise<{ deleted_asset_ids: string[] }> {
      const raw = body(await daemon.call("assets.delete", { id }));
      if (
        !raw ||
        typeof raw !== "object" ||
        !("deleted_asset_ids" in raw) ||
        !Array.isArray(raw.deleted_asset_ids) ||
        !raw.deleted_asset_ids.every((item): item is string => typeof item === "string")
      ) {
        throw new Error("The daemon answered no deleted asset ids");
      }
      return { deleted_asset_ids: raw.deleted_asset_ids };
    }
  };
  return api;
}

// The WebSocket feed suppresses echoes from the server's model writer.
// Native asset mutations bypass model observers, so they need their own
// writer instance on the same daemon. Create it only on first use.
export function createAssetConnection(
  connect: () => Promise<DaemonClient>
): AssetConnection {
  let pending: Promise<DaemonClient> | undefined;
  let closed = false;
  return {
    async service() {
      if (closed) throw new Error("Asset connection closed");
      pending ??= connect().catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
      const client = await pending;
      if (closed) throw new Error("Asset connection closed");
      return createNativeAssetService(client);
    },
    async close() {
      if (closed) return;
      closed = true;
      const client = await pending?.catch(() => undefined);
      await client?.close();
    }
  };
}
