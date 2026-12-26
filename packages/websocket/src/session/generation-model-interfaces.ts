/**
 * Generation, asset-source, timeline, and key methods on the server store port
 * (docs/plans/native-apps/sidecar.md, section 3.4).
 *
 * Asset creation from files, streams, and staged imports routes through
 * `AssetBackend` (`getServerAssetBackend(userId)`) so both `DaemonAssetBackend`
 * and `WorkspaceAssetBackend` share identical placement, provenance, duration
 * probing, thumbnails, and proxy scheduling.
 */
// `WorkspaceAssetBackend` resolves project folders through the server's
// resolver, which loading this module installs.
import "../lib/workflow-workspace.js";
import { type Asset, TimelineSequence, getSecret } from "@nodetool-ai/models";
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
import { AssetNotFoundError } from "@nodetool-ai/asset-services/backend";
import { getServerAssetBackend } from "../lib/asset-backend.js";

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
 * Save a local file as an asset in its project folder through `AssetBackend`.
 */
async function assetFromFile(args: AssetFromFileParams): Promise<AssetInfoEntry> {
  const backend = getServerAssetBackend(args.userId);
  const asset = await backend.save({
    projectId: args.projectId,
    userId: args.userId,
    name: args.name,
    contentType: args.contentType,
    provenance: {
      workflow_id: args.workflowId ?? null,
      node_id: args.nodeId ?? null,
      job_id: args.jobId ?? null
    },
    parentId: args.parentId ?? args.userId,
    ...(args.directory !== undefined &&
      args.directory !== null && { directory: args.directory }),
    ...(args.id !== undefined && { id: args.id }),
    metadata:
      args.metadata && Object.keys(args.metadata).length > 0
        ? args.metadata
        : null,
    source: { kind: "file", localPath: args.filePath }
  });
  return assetInfo(asset);
}

export function generationModelInterfaces(): GenerationModelInterfaces {
  return {
    ...drizzleGenerationRecords(),
    createAssetFromFile: assetFromFile,
    createAssetFromStream: async (args) => {
      const backend = getServerAssetBackend(args.userId);
      const chunks = boundedChunks(args.stream, args.name, args.signal);
      const streamSource: {
        kind: "stream";
        stream: AsyncIterable<Uint8Array>;
        signal?: AbortSignal;
      } = {
        kind: "stream",
        stream: chunks
      };
      if (args.signal) {
        streamSource.signal = args.signal;
      }
      type MutableSaveInput = {
        -readonly [K in keyof Parameters<typeof backend.save>[0]]: Parameters<
          typeof backend.save
        >[0][K];
      };
      const saveInput: MutableSaveInput = {
        userId: args.userId,
        projectId: args.projectId,
        name: args.name,
        contentType: args.contentType,
        parentId: args.parentId ?? args.userId,
        provenance: {
          workflow_id: args.workflowId ?? null,
          node_id: args.nodeId ?? null,
          job_id: args.jobId ?? null
        },
        metadata:
          args.metadata && Object.keys(args.metadata).length > 0
            ? args.metadata
            : null,
        source: streamSource
      };
      if (args.id !== undefined) {
        saveInput.id = args.id;
      }
      if (args.directory !== undefined && args.directory !== null) {
        saveInput.directory = args.directory;
      }
      // `onStaged` records `pending_import` lease handoff on daemon-staged
      // uploads; workspace-backed saves stage no external daemon handle.
      if (backend.kind === "daemon" && args.onStaged) {
        const onStaged = args.onStaged;
        saveInput.onStaged = async (staged) => {
          await onStaged({
            handle: staged.handle,
            assetId: staged.assetId
          });
        };
      }
      const asset = await backend.save(saveInput);
      return assetInfo(asset);
    },
    importStagedAsset: async (args): Promise<StagedAssetImportResult> => {
      const backend = getServerAssetBackend(args.userId);
      try {
        const committed = await backend.commitStaged({
          userId: args.userId,
          handle: args.handle,
          parentId: args.parentId,
          metadata:
            args.metadata && Object.keys(args.metadata).length > 0
              ? args.metadata
              : null,
          provenance: {
            workflow_id: args.workflowId ?? null,
            node_id: args.nodeId ?? null,
            job_id: args.jobId ?? null
          }
        });
        return {
          ok: true,
          asset: assetInfo(committed.asset),
          replayed: committed.replayed
        };
      } catch (error) {
        if (error instanceof AssetNotFoundError) {
          return { ok: false, error: "not_found" };
        }
        throw error;
      }
    },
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
