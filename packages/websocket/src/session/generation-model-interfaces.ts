/**
 * The Drizzle side of the store port's generation, asset-source, timeline
 * and key methods (docs/plans/native-apps/sidecar.md, section 3.4). The
 * generation record methods live in `@nodetool-ai/execution`, so a host
 * without this server reaches them too. The daemon side of the same methods
 * is `packages/daemon-store`. Each method's contract and its daemon mapping
 * are on the port, in `@nodetool-ai/runtime-core`.
 */
// `saveProjectAsset` resolves the project folder through the server's
// resolver, which loading this module installs.
import "../lib/workflow-workspace.js";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Asset, TimelineSequence, getSecret } from "@nodetool-ai/models";
import {
  drizzleGenerationRecords,
  type DrizzleGenerationRecords
} from "@nodetool-ai/execution";
import type {
  AssetFromFileParams,
  AssetInfoEntry,
  ProcessingContextModelInterfaces,
  StagedAssetImportResult,
  WriteRefusal
} from "@nodetool-ai/runtime";
import { getMaxLocalUploadBytes, UploadTooLargeError } from "@nodetool-ai/storage";
import { saveProjectAsset } from "@nodetool-ai/asset-services/project-asset";

type GenerationModelInterfaces = DrizzleGenerationRecords &
  Pick<
    ProcessingContextModelInterfaces,
    | "createAssetFromFile"
    | "createAssetFromStream"
    | "importStagedAsset"
    | "loadTimelineDocument"
    | "saveTimelineDocument"
    | "getSecret"
  >;

function refused(error: WriteRefusal["error"]): WriteRefusal {
  return { ok: false, error };
}

function assetInfo(asset: Asset): AssetInfoEntry {
  return {
    id: asset.id,
    content_type: asset.content_type,
    name: asset.name,
    metadata: asset.metadata ?? null,
    workspace_path: asset.workspace_path ?? null
  };
}

/** A promise that rejects with the reason of `signal` when it aborts. */
function abortOf(signal: AbortSignal): { aborted: Promise<never>; stop: () => void } {
  let stop = (): void => undefined;
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    stop = () => signal.removeEventListener("abort", onAbort);
  });
  // The race below reads the rejection. No other reader is needed.
  aborted.catch(() => undefined);
  return { aborted, stop };
}

/**
 * Pass the chunks of `source` through, and stop with an
 * {@link UploadTooLargeError} once they pass the local upload limit, so an
 * oversized stream fills no disk past the limit. A chunk that is not bytes,
 * such as the text of a readable with an encoding, stops the stream with a
 * TypeError. An abort of `signal` stops it at once, also while the source
 * waits on its next chunk, and releases the source.
 */
async function* boundedChunks(
  source: AsyncIterable<Uint8Array>,
  name: string,
  signal?: AbortSignal
): AsyncGenerator<Uint8Array> {
  const max = getMaxLocalUploadBytes();
  const iterator = source[Symbol.asyncIterator]();
  const abort = signal ? abortOf(signal) : null;
  let total = 0;
  try {
    for (;;) {
      const next = iterator.next();
      const step = abort ? await Promise.race([next, abort.aborted]) : await next;
      if (step.done) return;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError(`Asset "${name}": a stream chunk is not bytes`);
      }
      total += chunk.byteLength;
      if (total > max) {
        throw new UploadTooLargeError(
          `Asset "${name}" exceeds maximum size: more than ${max} bytes ` +
            `(set NODETOOL_MAX_UPLOAD_BYTES to raise the limit)`,
          total,
          max
        );
      }
      yield chunk;
    }
  } finally {
    abort?.stop();
    // A source that waits on a read may never answer `return`, so the
    // release is not awaited.
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

/**
 * Save a local file as an asset in its project folder. The folder copies the
 * file with a bounded streaming copy, and the caller keeps the file.
 */
async function assetFromFile(args: AssetFromFileParams): Promise<AssetInfoEntry> {
  const asset = await saveProjectAsset({
    projectId: args.projectId,
    userId: args.userId,
    name: args.name,
    contentType: args.contentType,
    provenance: {
      workflow_id: args.workflowId ?? null,
      node_id: args.nodeId ?? null,
      job_id: args.jobId ?? null
    },
    // No explicit parent means the user's home folder, as `createAsset` and
    // the upload path default it.
    parentId: args.parentId ?? args.userId,
    ...(args.directory !== undefined &&
      args.directory !== null && { directory: args.directory }),
    ...(args.id !== undefined && { id: args.id }),
    metadata:
      args.metadata && Object.keys(args.metadata).length > 0
        ? args.metadata
        : null,
    localPath: args.filePath
  });
  return assetInfo(asset);
}

export function generationModelInterfaces(): GenerationModelInterfaces {
  return {
    ...drizzleGenerationRecords(),
    createAssetFromFile: assetFromFile,
    createAssetFromStream: async (args) => {
      // Drizzle stages nothing, so `onStaged` never runs and the output's
      // `pending_import` stays null. The bytes go to a scratch file chunk by
      // chunk, and the project folder copies that file the same way. A
      // replay of a stable id answers the stored asset without a read.
      if (args.id !== undefined) {
        const replayed = await Asset.find(args.userId, args.id);
        if (replayed) return assetInfo(replayed);
      }
      const dir = await mkdtemp(join(tmpdir(), "nodetool-asset-stream-"));
      try {
        const filePath = join(dir, "bytes");
        const chunks = boundedChunks(args.stream, args.name, args.signal);
        const file = createWriteStream(filePath, { flags: "wx" });
        if (args.signal) await pipeline(chunks, file, { signal: args.signal });
        else await pipeline(chunks, file);
        return await assetFromFile({
          ...(args.id !== undefined && { id: args.id }),
          userId: args.userId,
          projectId: args.projectId,
          workflowId: args.workflowId,
          jobId: args.jobId,
          nodeId: args.nodeId,
          name: args.name,
          contentType: args.contentType,
          parentId: args.parentId,
          ...(args.directory !== undefined && { directory: args.directory }),
          metadata: args.metadata,
          filePath
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    importStagedAsset: async (): Promise<StagedAssetImportResult> => ({
      ok: false,
      error: "not_found"
    }),
    loadTimelineDocument: async ({ userId, id }) => {
      const sequence = await TimelineSequence.findById(id);
      if (!sequence || sequence.user_id !== userId) return null;
      return {
        id: sequence.id,
        projectId: sequence.project_id,
        updatedAt: sequence.updated_at,
        document: sequence.toDocument()
      };
    },
    saveTimelineDocument: async ({ userId, id, baseUpdatedAt, document, ops }) => {
      const sequence = await TimelineSequence.findById(id);
      if (!sequence || sequence.user_id !== userId) return refused("not_found");
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        id,
        baseUpdatedAt,
        document,
        ops ? { ops: [...ops] } : undefined
      );
      return saved
        ? { ok: true, updatedAt: saved.updated_at }
        : refused("conflict");
    },
    getSecret: ({ userId, key }) => getSecret(key, userId)
  };
}
