/**
 * The daemon side of the store port (sidecar.md 3.3): one implementation of
 * `ProcessingContextModelInterfaces` over one daemon request function. The
 * daemon serves one user, its owner, so every method refuses a call for
 * another user before it sends a request.
 */
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { assetMethods, daemonLocalPath, type DaemonStoreFiles } from "./assets.js";
import { chatMethods } from "./chat.js";
import { generationMethods } from "./generations.js";
import { rowMethods } from "./models.js";
import { genericRows } from "./rows.js";
import { timelineMethods } from "./timeline.js";
import type { DaemonCall } from "./wire.js";

/** The message of the error a call for a user who is not the owner throws. */
export const NOT_OWNER_MESSAGE = "Model operation is not authorized for this user";

export interface DaemonStoreOptions {
  /**
   * The file operations of the host. Without them the store has no
   * `createAssetFromFile`, `createAssetFromStream` or `readAssetBytes`: the
   * graph-runner guest writes no file outside its grants.
   */
  files?: DaemonStoreFiles;
  /**
   * The local file of an owned asset, for `readAssetBytes`. Null when it has
   * none. By default the daemon answers it through `assets.localPath`.
   */
  localPath?: (assetId: string) => Promise<string | null>;
  /** A fresh id for a row or a mutation. 32 lowercase hexadecimal characters by default. */
  newId?: () => string;
  /** The clock of the timestamps the store writes. */
  now?: () => Date;
}

/**
 * The daemon method each store method calls, or the one that writes when it
 * calls several. A method absent here is absent from the store.
 * `createAsset` and `updateAssetBytes` send bytes, and the requests of the
 * store carry JSON only. `writeTextDocument`, `findProjectAsset`,
 * `convertDocumentToMarkdown` and `deleteAsset` have no daemon method yet.
 * Of the chat turn methods, the memories, skills, jobs, compaction records,
 * turn context and run traces have no daemon rows yet (gaps C3, C8, C10).
 */
export const DAEMON_STORE_CALLS: Readonly<Record<string, string>> = Object.freeze({
  getSetting: "settings.get",
  listSettings: "settings.list",
  getJob: "rows.get",
  getHostJob: "rows.get",
  listJobs: "rows.list",
  getAssetInfo: "rows.get",
  getAsset: "rows.get",
  listAssets: "rows.list",
  listFolderAssets: "rows.list",
  getMessages: "rows.list",
  getMessage: "rows.get",
  listMessages: "rows.list",
  createMessage: "messages.create",
  createHostMessage: "messages.create",
  getThread: "rows.get",
  listThreads: "rows.list",
  createThread: "threads.create",
  updateThread: "threads.update",
  deleteThread: "threads.remove",
  getWorkflow: "rows.get",
  listWorkflows: "rows.list",
  createWorkflow: "workflows.create",
  updateWorkflow: "documents.save",
  deleteWorkflow: "workflows.remove",
  getProject: "rows.get",
  listProjects: "rows.list",
  getThreadProject: "rows.get",
  ownsProject: "rows.get",
  createChatMessage: "messages.create",
  threadUsesTools: "rows.list",
  listThreadGenerations: "rows.list",
  getRunnableWorkflow: "rows.get",
  createProject: "projects.create",
  updateProject: "projects.update",
  deleteProject: "projects.remove",
  getImageDocument: "documents.load",
  listImageDocuments: "rows.list",
  createImageDocument: "documents.create",
  updateImageDocument: "documents.save",
  deleteImageDocument: "documents.remove",
  getTimelineSequence: "documents.load",
  listTimelineSequences: "rows.list",
  createTimelineSequence: "documents.create",
  updateTimelineSequence: "documents.save",
  deleteTimelineSequence: "documents.remove",
  getScript: "documents.load",
  listScripts: "rows.list",
  createScript: "documents.create",
  updateScript: "documents.save",
  deleteScript: "documents.remove",
  getStoryboard: "documents.load",
  listStoryboards: "rows.list",
  findRecastStoryboard: "rows.list",
  createStoryboard: "documents.create",
  updateStoryboard: "documents.save",
  deleteStoryboard: "documents.remove",
  listEntities: "rows.list",
  getEntity: "rows.get",
  upsertEntity: "entities.upsert",
  updateEntity: "entities.update",
  deleteEntity: "entities.remove",
  acceptGeneration: "rows.batch",
  getGeneration: "rows.list",
  claimGenerationLease: "rows.patch",
  renewGenerationLease: "rows.patch",
  bindGenerationRequest: "rows.patch",
  transitionGeneration: "rows.patch",
  settleGenerationAttachments: "rows.patch",
  getGenerationAttempt: "rows.list",
  claimAttemptLease: "rows.patch",
  renewAttemptLease: "rows.patch",
  bindAttemptRequest: "rows.patch",
  transitionAttempt: "rows.patch",
  listDueGenerationAttempts: "rows.list",
  recordGenerationOutput: "rows.put",
  listGenerationOutputs: "rows.list",
  saveGenerationOutput: "rows.batch",
  confirmGenerationOutput: "rows.batch",
  trackGenerationAttachment: "rows.put",
  transitionGenerationAttachment: "rows.batch",
  listGenerationAttachments: "rows.list",
  recordGenerationAttempt: "rows.put",
  createGenerationRecord: "rows.put",
  updateGenerationRecord: "rows.patch",
  listGenerationsByRequestIds: "rows.list",
  requestGenerationCancellation: "rows.patch",
  listGenerationsToReconcile: "rows.list",
  listInterruptedGenerations: "rows.list",
  createAssetFromFile: "assets.import",
  createAssetFromStream: "assets.import",
  importStagedAsset: "assets.import",
  readAssetBytes: "rows.get",
  loadTimelineDocument: "documents.load",
  saveTimelineDocument: "documents.save",
  getSecret: "secrets.get"
});

/** The methods that list rows of every user the store serves when `userId` is null. */
const HOST_WIDE_METHODS = new Set<string>([
  "listDueGenerationAttempts",
  "listGenerationsToReconcile",
  "listInterruptedGenerations"
]);

/** The methods that write the host's files, absent without {@link DaemonStoreOptions.files}. */
export const FILE_METHODS = ["createAssetFromFile", "createAssetFromStream", "readAssetBytes"] as const;

function hexId(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "");
}

/** The user id of a port call. Every port method takes one argument object. */
function userOf(args: unknown): unknown {
  return typeof args === "object" && args !== null && "userId" in args ? args.userId : undefined;
}

/**
 * Wraps each method so that a call for another user throws before any
 * request. A host-wide list also accepts a null user.
 */
function ownerOnly(
  methods: ProcessingContextModelInterfaces,
  ownerId: string
): ProcessingContextModelInterfaces {
  const guarded: Record<string, unknown> = {};
  for (const [name, method] of Object.entries(methods)) {
    if (typeof method !== "function") continue;
    const hostWide = HOST_WIDE_METHODS.has(name);
    guarded[name] = (args: unknown) => {
      const userId = userOf(args);
      if (userId !== ownerId && !(hostWide && userId === null)) throw new Error(NOT_OWNER_MESSAGE);
      return method(args);
    };
  }
  // SAFETY: each member keeps the signature of the method it wraps.
  return guarded as ProcessingContextModelInterfaces;
}

/**
 * The store port on the daemon that `call` reaches. `ownerId` is the user the
 * daemon serves: the methods accept only that user id.
 */
export function createDaemonStore(
  call: DaemonCall,
  ownerId: string,
  options: DaemonStoreOptions = {}
): ProcessingContextModelInterfaces {
  const newId = options.newId ?? hexId;
  const now = options.now ?? (() => new Date());
  const methods: ProcessingContextModelInterfaces = {
    ...rowMethods(call, newId),
    ...generationMethods(genericRows(call), ownerId, newId, now),
    ...assetMethods(call, options.files, options.localPath ?? daemonLocalPath(call)),
    ...timelineMethods(call, newId),
    ...chatMethods(call, ownerId),
    async getSecret({ key }) {
      // secrets.get reads the stored row only. The environment of the
      // caller is the caller's own fallback.
      try {
        const reply = await call("secrets.get", { name: key });
        const result = reply.result;
        const value = typeof result === "object" && result !== null && "value" in result ? result.value : null;
        return typeof value === "string" ? value : null;
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "not_found") return null;
        throw error;
      }
    }
  };
  return ownerOnly(methods, ownerId);
}
