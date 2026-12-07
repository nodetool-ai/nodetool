import { Asset, Message, Setting, Thread } from "@nodetool-ai/models";
import {
  getDefaultAssetsPath,
  isServerEnvOnlySetting
} from "@nodetool-ai/config";
import {
  ProcessingContext as RuntimeProcessingContext,
  type ProcessingContextModelInterfaces,
  type AppRunContext,
  type Workspace
} from "@nodetool-ai/runtime";
import { encryptFernet, getMasterKey } from "@nodetool-ai/security";
import {
  createAssetModelInterface,
  updateAssetBytesModelInterface
} from "../lib/asset-model-interface.js";
import { textDocumentModelInterfaces } from "@nodetool-ai/asset-services/text-documents";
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

/**
 * The server's persistence, as one object.
 *
 * Installed process-wide at startup (`setDefaultModelInterfaces`) so every
 * context built anywhere in the server — a chat turn, an MCP session, a
 * workflow run, an app build — persists through the same code, and a new
 * entrance cannot forget to wire it.
 */
export function serverModelInterfaces(): ProcessingContextModelInterfaces {
  return {
    getSetting: async ({ userId, key }) => {
      // A program the host starts is the operator's to name on a shared
      // server: a user's stored row is never read, and the caller falls back
      // to the environment.
      if (isServerEnvOnlySetting(key)) return null;
      const setting = await Setting.find(userId, key);
      return setting && setting.value.length > 0 ? setting.value : null;
    },
    // Shared with MCP sessions and workflow runs (lib/asset-model-interface):
    // one persistence path, one home-folder default.
    createAsset: createAssetModelInterface,
    updateAssetBytes: updateAssetBytesModelInterface,
    ...textDocumentModelInterfaces(),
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
      const folder = await Asset.find(userId, folderId);
      if (!folder || folder.content_type !== "folder") return null;
      const out: Array<{ id: string; content_type: string; name: string }> = [];
      const seen = new Set<string>();
      const visit = async (parentId: string): Promise<void> => {
        if (seen.has(parentId)) return; // guard against cyclic parent links
        seen.add(parentId);
        const children = await Asset.getChildren(userId, parentId, 1000);
        for (const child of children) {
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
      };
      await visit(folderId);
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
    ...documentModelInterfaces(),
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
  const port = modelInterfaces ?? serverModelInterfaces();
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
