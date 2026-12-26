import {
  Message,
  Secret,
  Setting,
  Thread,
  clearSecretCache,
  entityFromAsset,
  isOperatorOnlySetting,
  type Asset
} from "@nodetool-ai/models";
import { ENTITY_METADATA_KEY } from "@nodetool-ai/protocol";
import type { AssetRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import { getDefaultAssetsPath } from "@nodetool-ai/config";
import {
  DAEMON_STORE_CALLS,
  DAEMON_STORE_GENERIC_CALLS,
  DAEMON_STORE_SQL_CALLS
} from "@nodetool-ai/daemon-store";
import {
  daemonStoreOf,
  type DaemonClientLike
} from "@nodetool-ai/daemon-store/node";
import {
  ProcessingContext as RuntimeProcessingContext,
  type ProcessingContextModelInterfaces,
  type AppRunContext,
  type Workspace
} from "@nodetool-ai/runtime";
import { encryptFernet, getMasterKey } from "@nodetool-ai/security";
import { LOCAL_DAEMON_OWNER_ID } from "../lib/local-daemon-mode.js";
import {
  createAssetModelInterface,
  updateAssetBytesModelInterface
} from "../lib/asset-model-interface.js";
import {
  AssetNotFoundError,
  backendTextDocumentModelInterfaces,
  hasAssetBackendResolver
} from "@nodetool-ai/asset-services/backend";
import { getServerAssetBackend } from "../lib/asset-backend.js";
import {
  createFalGenerationLifecycleHooks,
  runTraceModelInterfaces
} from "@nodetool-ai/execution";
import { generationStoreOf } from "@nodetool-ai/generation-services";
import { documentModelInterfaces } from "@nodetool-ai/document-services";
import { getAssetAdapter, getTempAdapter } from "@nodetool-ai/asset-services/storage";
import { createTempUrlResolver } from "../lib/temp-url-resolver.js";
import { chatModelInterfaces } from "./chat-model-interfaces.js";
import { gateModelInterfaces } from "./gate-model-interfaces.js";
import { generationModelInterfaces } from "./generation-model-interfaces.js";
import { handlerModelInterfaces } from "./handler-model-interfaces.js";

function toHostAssetRow(asset: Asset): AssetRow {
  const info: AssetRow = {
    id: asset.id,
    user_id: asset.user_id,
    workflow_id: asset.workflow_id ?? null,
    parent_id: asset.parent_id ?? null,
    name: asset.name,
    content_type: asset.content_type,
    size: asset.size ?? null,
    metadata: asset.metadata ?? null,
    sketch_document_id: asset.sketch_document_id ?? null,
    created_at: asset.created_at,
    updated_at: asset.updated_at,
    duration: asset.duration ?? null,
    node_id: asset.node_id ?? null,
    job_id: asset.job_id ?? null,
    timeline_id: asset.timeline_id ?? null,
    project_id: asset.project_id,
    favorite: asset.favorite
  };
  if (asset.workspace_path) {
    info.workspace_path = asset.workspace_path;
  }
  return info;
}

async function persistEntityLoraAndPalette(
  userId: string,
  entityId: string,
  lora: unknown,
  palette: unknown
) {
  const backend = getServerAssetBackend(userId);
  const asset = await backend.get({ userId, id: entityId });
  if (!asset) return null;
  const rawMeta =
    asset.metadata && typeof asset.metadata === "object" && !Array.isArray(asset.metadata)
      ? { ...asset.metadata }
      : {};
  const rawMarker = rawMeta[ENTITY_METADATA_KEY];
  const marker: Record<string, unknown> =
    rawMarker && typeof rawMarker === "object" && !Array.isArray(rawMarker)
      ? { ...(rawMarker as Record<string, unknown>) }
      : {};
  if (lora !== undefined) {
    if (lora === null) delete marker["lora"];
    else marker["lora"] = lora;
  }
  if (palette !== undefined) {
    if (palette === null) delete marker["palette"];
    else marker["palette"] = palette;
  }
  const updated = await backend.update({
    userId,
    id: asset.id,
    metadata: {
      ...rawMeta,
      [ENTITY_METADATA_KEY]: marker
    },
    expectedMetadata: asset.metadata ?? null
  });
  return entityFromAsset(updated);
}

/**
 * The server's persistence, as one object.
 *
 * Installed process-wide at startup (`setDefaultModelInterfaces`) so every
 * context built anywhere in the server — a chat turn, an MCP session, a
 * workflow run, an app build — persists through the same code, and a new
 * entrance cannot forget to wire it.
 */
export function serverModelInterfaces(): ProcessingContextModelInterfaces {
  const documents = documentModelInterfaces();
  return {
    getSetting: async ({ userId, key }) => {
      // A program the host starts is the operator's to name on a shared
      // server, and a host group is the operator's on the cloud profile: a
      // user's stored row is never read, and the caller falls back to the
      // environment.
      if (isOperatorOnlySetting(key)) return null;
      const setting = await Setting.find(userId, key);
      return setting && setting.value.length > 0 ? setting.value : null;
    },
    setSetting: async ({ userId, key, value }) => {
      await Setting.upsert({ userId, key, value });
      clearSecretCache(userId, key);
    },
    listSecretKeys: async ({ userId }) => {
      const [stored] = await Secret.listForUser(userId, 1000);
      return stored.map((row) => row.key);
    },
    // Shared with MCP sessions and workflow runs: one AssetBackend persistence path.
    createAsset: createAssetModelInterface,
    updateAssetBytes: updateAssetBytesModelInterface,
    ...backendTextDocumentModelInterfaces(getServerAssetBackend),
    createMessage: async ({ userId, req }) => {
      // Persist an AgentNode thread message. `content` / `tool_calls` are stored
      // raw — the `content` column is a jsonText type that serializes them, so
      // stringifying here would double-encode and break the getMessages read
      // path (which feeds normalizeMessage, not a JSON-parsing response mapper).
      // The graph author picks thread_id. A thread another user owns is
      // refused, as ensureThreadExists does on the chat path: its history
      // loads by thread_id alone, so a foreign row would reach that user's
      // model context.
      const thread = await Thread.get<Thread>(req.thread_id);
      if (thread && thread.user_id !== userId) {
        throw new Error("Thread not found");
      }
      return Message.create<Message>({
        user_id: userId,
        thread_id: req.thread_id,
        role: req.role,
        name: req.name ?? null,
        content: req.content ?? null,
        tool_calls: req.tool_calls ?? null,
        tool_call_id: req.tool_call_id ?? null,
        workflow_id: req.workflow_id ?? null
      });
    },
    getMessages: async ({ userId, threadId, limit, startKey, reverse }) => {
      const [msgs, cursor] = await Message.paginate(threadId, {
        limit: limit ?? 1000,
        startKey: startKey ?? undefined,
        reverse: reverse ?? false
      });
      // Scope to the requesting user — thread_id has no ownership column of its
      // own, so filter the rows the same way the tRPC messages router does.
      const owned = msgs.filter((m) => m.user_id === userId);
      return {
        messages: owned.map((m) => ({ ...m })),
        next: cursor || null
      };
    },
    listFolderAssets: async ({ userId, folderId }) => {
      const backend = getServerAssetBackend(userId);
      const folder = await backend.get({ userId, id: folderId });
      if (!folder || folder.content_type !== "folder") return null;
      const out: Array<{ id: string; content_type: string; name: string }> = [];
      const seen = new Set<string>();
      const visit = async (parentId: string): Promise<void> => {
        if (seen.has(parentId)) return; // guard against cyclic parent links
        seen.add(parentId);
        const seenCursors = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
          const page = await backend.list({
            userId,
            parentId,
            pageSize: 1000,
            cursor
          });
          for (const child of page.assets) {
            if (child.content_type === "folder") {
              await visit(child.id);
            } else {
              out.push({
                id: child.id,
                content_type: child.content_type,
                name: child.name
              });
            }
          }
          if (!page.next || seenCursors.has(page.next)) break;
          seenCursors.add(page.next);
          cursor = page.next;
        }
      };
      await visit(folder.id);
      out.sort((a, b) => a.name.localeCompare(b.name));
      return out;
    },
    convertDocumentToMarkdown: async (args) => {
      const { convertDocumentBytesToMarkdown } = await import(
        "@nodetool-ai/agents/text-document-transfer"
      );
      return convertDocumentBytesToMarkdown(args);
    },
    // Documents, the entity library and the game templates: shared with the
    // CLI's local runs so a harness run writes the rows the server writes.
    ...documents,
    upsertEntity: documents.upsertEntity
      ? async (args) => {
          const result = await documents.upsertEntity!(args);
          if (args.lora === undefined && args.palette === undefined) {
            return result;
          }
          const updated = await persistEntityLoraAndPalette(
            args.userId,
            result.entity.id,
            args.lora,
            args.palette
          );
          return {
            entity: updated ?? result.entity,
            created: result.created
          };
        }
      : undefined,
    updateEntity: documents.updateEntity
      ? async (args) => {
          const updated = await documents.updateEntity!(args);
          if (!updated) return null;
          if (args.lora === undefined && args.palette === undefined) {
            return updated;
          }
          return (
            (await persistEntityLoraAndPalette(
              args.userId,
              updated.id,
              args.lora,
              args.palette
            )) ?? updated
          );
        }
      : undefined,
    // Durable generation records, assets from a file or a stream, the
    // timeline save of a recovered take, and provider keys.
    ...generationModelInterfaces(),
    // The asset reads and deletes of the direct generation handlers.
    ...handlerModelInterfaces(),
    // The storage of a chat turn beyond threads, messages and projects.
    ...chatModelInterfaces(),
    // Run trace records.
    ...runTraceModelInterfaces(),
    // What the checks of a chat turn read: credits, spend limits,
    // permissions, saved tool rules and stored secrets.
    ...gateModelInterfaces()
  };
}

let activeDaemonStoreClient: DaemonClientLike | null = null;
let cachedDaemonServerStore: ProcessingContextModelInterfaces | null = null;

const DAEMON_OWNED_STORE_KEYS = new Set<string>([
  ...Object.keys(DAEMON_STORE_CALLS),
  ...Object.keys(DAEMON_STORE_GENERIC_CALLS),
  ...Object.keys(DAEMON_STORE_SQL_CALLS),
  // W3P2-7: Drizzle-only query/mutation methods must never leak into local
  // daemon mode when daemon-store does not back them (capabilities gate on
  // method presence or fall back to daemon-backed listAssets).
  "searchAssets",
  "listTimelineVersions",
  "getTimelineVersion",
  "createTimelineVersion",
  "restoreTimelineVersion",
  "deleteTimelineVersion",
  "getCostSummary",
  "listDeletedDocuments",
  "restoreDeletedDocument",
  "listErrorTraces",
  "summarizeErrorTraces",
  "getErrorTrace"
]);

/**
 * Build the server's daemon-backed store port (W2-19): every method owned by
 * `@nodetool-ai/daemon-store` routes strictly through the daemon's RPCs (and
 * stays unset if the daemon lacks the capability, never splitting writes across
 * daemon and Drizzle), while host-only helpers that the daemon does not own
 * remain backed by `serverModelInterfaces()`.
 */
export function createDaemonServerModelInterfaces(
  client: DaemonClientLike,
  ownerId: string = LOCAL_DAEMON_OWNER_ID
): ProcessingContextModelInterfaces {
  const base = serverModelInterfaces();
  const daemon = daemonStoreOf(client, ownerId);
  const mergedRecord: Record<string, unknown> = { ...base };
  for (const key of DAEMON_OWNED_STORE_KEYS) {
    delete mergedRecord[key];
  }
  for (const [key, value] of Object.entries(daemon)) {
    if (value !== undefined) {
      mergedRecord[key] = value;
    }
  }
  const merged = mergedRecord as ProcessingContextModelInterfaces;

  // When a process-wide `AssetBackend` resolver is installed (local daemon mode
  // wired to `DaemonAssetBackend` + `withAssetMediaHooks`), keep asset I/O on
  // the unified `AssetBackend` so every surface shares media hooks, staging,
  // and reference checks on `nodetool-server-assets`.
  if (hasAssetBackendResolver()) {
    merged.createAsset = base.createAsset;
    merged.updateAssetBytes = base.updateAssetBytes;
    merged.createAssetFromFile = base.createAssetFromFile;
    merged.createAssetFromStream = base.createAssetFromStream;
    merged.importStagedAsset = base.importStagedAsset;
    merged.readAssetBytes = base.readAssetBytes;
    merged.deleteAsset = base.deleteAsset;
    merged.writeTextDocument = base.writeTextDocument;
    merged.findProjectAsset = base.findProjectAsset;
    merged.getAssetInfo = base.getAssetInfo;
    merged.listFolderAssets = base.listFolderAssets;
    merged.getAsset = async ({ userId, id }) => {
      const asset = await getServerAssetBackend(userId).get({ userId, id });
      return asset ? toHostAssetRow(asset) : null;
    };
    merged.listAssets = async ({ userId, projectId, query, cursor }) => {
      const page = await getServerAssetBackend(userId).list({
        userId,
        parentId: query?.parent_id,
        projectId: projectId ?? undefined,
        contentType: query?.content_type,
        workflowId: query?.workflow_id,
        jobId: query?.job_id,
        pageSize: query?.page_size,
        cursor: cursor ?? undefined
      });
      return {
        rows: page.assets.map(toHostAssetRow),
        next: page.next
      };
    };
    merged.updateAsset = async ({ userId, id, name, metadata, parentId, projectId }) => {
      const backend = getServerAssetBackend(userId);
      try {
        let current = await backend.get({ userId, id });
        if (!current) return null;
        if (projectId !== undefined && projectId !== null && projectId !== current.project_id) {
          current = await backend.moveToProject({ userId, assetId: current.id, projectId });
        }
        if (name !== undefined || parentId !== undefined || metadata !== undefined) {
          current = await backend.update({
            userId,
            id: current.id,
            ...(name !== undefined && { name }),
            ...(parentId !== undefined && parentId !== null && { parentId }),
            ...(metadata !== undefined && {
              metadata: metadata ?? {},
              expectedMetadata: current.metadata ?? null
            })
          });
        }
        return toHostAssetRow(current);
      } catch (error) {
        if (error instanceof AssetNotFoundError) return null;
        throw error;
      }
    };
  }
  if (daemon.getSetting) {
    const daemonGetSetting = daemon.getSetting;
    merged.getSetting = async (args) => {
      if (isOperatorOnlySetting(args.key)) return null;
      return daemonGetSetting(args);
    };
  }
  if (daemon.setSetting) {
    const daemonSetSetting = daemon.setSetting;
    merged.setSetting = async (args) => {
      await daemonSetSetting(args);
      clearSecretCache(args.userId, args.key);
    };
  }
  return merged;
}

/**
 * Install or clear the connected daemon client used to back local owner `"1"`
 * WebSocket chat turns and runtime contexts through `@nodetool-ai/daemon-store`.
 */
export function setActiveDaemonStoreClient(
  client: DaemonClientLike | null
): void {
  activeDaemonStoreClient = client;
  cachedDaemonServerStore = client
    ? createDaemonServerModelInterfaces(client, LOCAL_DAEMON_OWNER_ID)
    : null;
}

/** Return the active store port for `userId`: daemon-backed in local daemon mode, Drizzle otherwise. */
export function resolveSessionModelInterfaces(
  userId: string | null | undefined
): ProcessingContextModelInterfaces {
  if (
    cachedDaemonServerStore &&
    activeDaemonStoreClient &&
    (userId === undefined || userId === null || userId === LOCAL_DAEMON_OWNER_ID)
  ) {
    return cachedDaemonServerStore;
  }
  return serverModelInterfaces();
}

export function createRuntimeContext(opts: {
  jobId: string;
  workflowId?: string | null;
  projectId?: string | null;
  threadId?: string | null;
  userId: string;
  appRunContext?: AppRunContext;
  /**
   * The run's workspace — a local folder or a prefix in the deployment's
   * object storage, resolved by `workspaceResolver`. Null when the host wired
   * none, and file operations then say so instead of writing elsewhere.
   */
  workspace: Workspace | null;
  authToken?: string | null;
  assetOutputMode?:
    | "native"
    | "data_uri"
    | "temp_url"
    | "storage_url"
    | "workspace"
    | "raw";
  persistOutputAssets?: boolean;
  /**
   * The storage the run reads and writes. Unset, the server's Drizzle store.
   * A chat turn passes the store it runs on.
   */
  modelInterfaces?: ProcessingContextModelInterfaces;
}): RuntimeProcessingContext {
  const { modelInterfaces, ...contextOpts } = opts;
  const storagePath = getDefaultAssetsPath();
  const tempAdapter = getTempAdapter();
  const port = modelInterfaces ?? resolveSessionModelInterfaces(opts.userId);
  // Provider keys come from the store the run reads. A store without
  // `getSecret` leaves the run with no secret store at all.
  const readSecret = port.getSecret;
  const ctx = new RuntimeProcessingContext({
    ...contextOpts,
    secretResolver: readSecret
      ? (key: string, userId: string) => readSecret({ userId, key })
      : undefined,
    storage: tempAdapter,
    // `asset://<id>.<ext>` references (chat attachments, @-mentions, prior
    // turns) resolve through the asset store, not the temp store. Without it
    // the only path left is an HTTP hop to `/api/storage`, which authorizes by
    // `x-user-id` and 404s for every user but `1` — the reference then reached
    // the provider verbatim and died in the SSRF guard.
    assetStorage: getAssetAdapter(),
    // Where file_read / file_write / file_list land. A folder on a local
    // install, a key prefix in the asset bucket on a cloud one — the tools
    // cannot tell which and do not branch on it.
    workspace: opts.workspace,
    authToken: opts.authToken,
    tempUrlResolver: createTempUrlResolver(tempAdapter, storagePath),
    // The durable fal records go through the same port the run reads. A
    // server with no public HTTPS address builds no webhook.
    generationLifecycle: createFalGenerationLifecycleHooks({
      store: generationStoreOf(port),
      userId: opts.userId,
      jobId: opts.jobId,
      appRunContext: opts.appRunContext,
      projectId: opts.projectId ?? null,
      publicUrl: process.env["NODETOOL_PUBLIC_URL"]?.trim() || null,
      encryptCallbackToken: (token, userId) =>
        encryptFernet(getMasterKey(), userId, token)
    })
  });

  ctx.setModelInterfaces(port);

  return ctx;
}
