/**
 * Assets whose bytes come from a file or a stream (sidecar.md 3.4, 4.4):
 * `assets.stage` answers a staging file, the bytes go into it, and
 * `assets.import` publishes it under the staged asset id, or `assets.discard`
 * removes it when its bytes or their record fail. The daemon opens no file of
 * the caller, so the bytes reach the staging file through
 * {@link DaemonStoreFiles}, which only a host with a file system supplies.
 */
import { isRecord } from "@nodetool-ai/protocol";
import type {
  AssetInfoEntry,
  AssetSourceParams,
  ProcessingContextModelInterfaces,
  StagedAssetImport,
  StagedAssetPlacement
} from "@nodetool-ai/runtime-core";

import { assetInfoOf } from "./models.js";
import { codeOf, defined, payloadRow, resultOf, text, textOrNull, type DaemonCall, type Row } from "./wire.js";

/** The file operations of a host that writes the staging files the daemon makes. */
export interface DaemonStoreFiles {
  /** Copy the file at `source` over the staging file at `target`. The source stays. */
  copyFile(source: string, target: string): Promise<void>;
  /** Write the bytes of `stream` over the staging file at `target`. */
  writeStream(target: string, stream: AsyncIterable<Uint8Array>, signal?: AbortSignal): Promise<void>;
  /** Read a file whole. */
  readFile(path: string): Promise<Uint8Array>;
  /** List entry names directly inside `dirPath` (returns empty array when absent). */
  listDir?(dirPath: string): Promise<string[]>;
}

/** The answer of `assets.stage`: the handle, the asset id it reserves and the staging file. */
interface Staged extends StagedAssetImport {
  path: string;
}

/**
 * The local file of an owned asset through `assets.localPath` of the daemon
 * (assets.localPath.v1, G5): the absolute path of a regular file inside the
 * asset's project folder, or of an old server asset under the data folder.
 * Null when the asset is unknown, foreign or has no file on this machine.
 */
export function daemonLocalPath(call: DaemonCall): (assetId: string) => Promise<string | null> {
  return async (assetId) => {
    try {
      const path = text(resultOf(await call("assets.localPath", { id: assetId })), "path");
      return path || null;
    } catch (error) {
      if (codeOf(error) === "not_found") return null;
      throw error;
    }
  };
}

function assetEntry(row: Row): AssetInfoEntry {
  return { ...assetInfoOf(row), workspace_path: textOrNull(row, "workspace_path") };
}

type AssetMethods = Pick<
  ProcessingContextModelInterfaces,
  "createAssetFromFile" | "createAssetFromStream" | "importStagedAsset" | "readAssetBytes"
>;

export function assetMethods(
  call: DaemonCall,
  files: DaemonStoreFiles | undefined,
  localPath: ((assetId: string) => Promise<string | null>) | undefined
): AssetMethods {
  const stage = async (args: AssetSourceParams): Promise<Staged> => {
    // A project of null names Personal, which the daemon picks for no project.
    const params = defined({
      name: args.name,
      contentType: args.contentType,
      projectId: args.projectId ?? undefined,
      directory: args.directory ?? undefined
    });
    const result = resultOf(await call("assets.stage", params));
    const staged = { handle: text(result, "handle"), assetId: text(result, "assetId"), path: text(result, "path") };
    if (!staged.handle || !staged.path) throw new Error("assets.stage answered no handle and staging file");
    return staged;
  };
  const publish = async (
    handle: string,
    args?: StagedAssetPlacement & { timelineId?: string | null }
  ): Promise<{ asset: AssetInfoEntry; replayed: boolean }> => {
    const timelineId =
      args && "timelineId" in args && typeof args.timelineId === "string"
        ? args.timelineId
        : undefined;
    const params = defined({
      handle,
      parentId: args?.parentId ?? undefined,
      metadata: args?.metadata && Object.keys(args.metadata).length > 0 ? args.metadata : undefined,
      workflowId: args?.workflowId ?? undefined,
      nodeId: args?.nodeId ?? undefined,
      jobId: args?.jobId ?? undefined,
      timelineId
    });
    const reply = await call("assets.import", params);
    const row = payloadRow(reply);
    if (!row) throw new Error("assets.import answered no asset row");
    return { asset: assetEntry(row), replayed: resultOf(reply).replayed === true };
  };

  /**
   * Runs `fill`, which writes the staging file of `handle`. When it throws,
   * `assets.discard` removes the staging file at once (G1) and the error goes
   * on. A failed discard is left to the daemon, which removes the file of the
   * handle when the connection closes (4.8).
   */
  const discardOnThrow = async (handle: string, fill: () => Promise<void>): Promise<void> => {
    try {
      await fill();
    } catch (error) {
      try {
        await call("assets.discard", { handle });
      } catch {
        // The sweep at the close of the connection removes the file.
      }
      throw error;
    }
  };

  const methods: AssetMethods = {
    async importStagedAsset({ handle, ...placement }) {
      try {
        const published = await publish(handle, placement);
        return { ok: true, asset: published.asset, replayed: published.replayed };
      } catch (error) {
        if (codeOf(error) === "not_found") return { ok: false, error: "not_found" };
        throw error;
      }
    }
  };
  // An asset the user owns under the replay id of the caller. The daemon
  // makes the id of a staged asset itself, so it cannot create one under
  // that id. Its replay goes through `onStaged` and `importStagedAsset`.
  const replayed = async (id: string | undefined): Promise<AssetInfoEntry | null> => {
    if (!id) return null;
    const reply = await call("rows.get", { kind: "asset", id });
    return isRecord(reply.payload) ? assetEntry(reply.payload) : null;
  };
  if (files) {
    methods.createAssetFromFile = async (args) => {
      const existing = await replayed(args.id);
      if (existing) return existing;
      const staged = await stage(args);
      await discardOnThrow(staged.handle, () => files.copyFile(args.filePath, staged.path));
      return (await publish(staged.handle, args)).asset;
    };
    methods.createAssetFromStream = async (args) => {
      const existing = await replayed(args.id);
      if (existing) {
        // The bytes are not read. Closing the iterator releases their source.
        await args.stream[Symbol.asyncIterator]().return?.();
        return existing;
      }
      const staged = await stage(args);
      await discardOnThrow(staged.handle, async () => {
        await files.writeStream(staged.path, args.stream, args.signal);
        args.signal?.throwIfAborted();
        // The caller records the staged import under its lease before the
        // import publishes it. When it throws, nothing is published.
        await args.onStaged?.({ handle: staged.handle, assetId: staged.assetId });
      });
      return (await publish(staged.handle, args)).asset;
    };
  }
  if (files && localPath) {
    methods.readAssetBytes = async ({ id }) => {
      const reply = await call("rows.get", { kind: "asset", id });
      if (!isRecord(reply.payload)) return null;
      const path = await localPath(id);
      if (!path) return null;
      return { asset: assetEntry(reply.payload), bytes: await files.readFile(path) };
    };
  }
  return methods;
}
