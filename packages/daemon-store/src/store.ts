/**
 * The daemon side of the store port (sidecar.md 3.3): one implementation of
 * `ProcessingContextModelInterfaces` over one daemon request function. The
 * daemon serves one user, its owner, so every method refuses a call for
 * another user before it sends a request.
 */
import { isRecord } from "@nodetool-ai/protocol";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { assetMethods, daemonLocalPath, type DaemonStoreFiles } from "./assets.js";
import { chatMethods } from "./chat.js";
import type { SketchFileCodec } from "./document-writer.js";
import { generationMethods } from "./generations.js";
import { rowMethodsWithWriters } from "./models.js";
import { genericRows } from "./rows.js";
import { messageGenericMethods, sqlBackedMethods } from "./sql-methods.js";
import { timelineMethods } from "./timeline.js";
import { codeOf, type DaemonCall } from "./wire.js";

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
  /**
   * Optional OpenRaster `.sketch.ora` codec for folder-backed sketch saves over
   * `rows.write`. Without it, folder-backed sketches fall back to `documents.save`.
   */
  sketchFile?: SketchFileCodec;
  /** Default 32-hex writer instance id used when a document save omits `editingInstance`. */
  writerInstance?: string;
  /**
   * Capabilities advertised by the connected daemon (e.g. `client.capabilities`).
   * Used to opt into newer wire paths such as `store.generic.v1`, `rows.replace_refs.v1`,
   * and `sql.v1` while keeping legacy fallbacks on older daemons.
   */
  capabilities?: ReadonlySet<string>;
  /**
   * Capability predicate for hosts that query daemon features dynamically.
   * Takes precedence over {@link capabilities} when supplied.
   */
  supports?: (capability: string) => boolean;
  /** Additional setting keys to mask as secrets on generic `nodetool_settings` reads. */
  secretSettingKeys?: ReadonlySet<string>;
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
  setSetting: "settings.update",
  listToolRules: "settings.toolRules",
  setToolRule: "settings.setToolRule",
  getJob: "rows.get",
  getHostJob: "rows.get",
  listJobs: "rows.list",
  getAssetInfo: "rows.get",
  getAsset: "rows.get",
  listAssets: "rows.list",
  updateAsset: "assets.updateMetadata",
  searchAssets: "rows.list",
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
  getJsScript: "documents.load",
  listJsScripts: "rows.list",
  createJsScript: "documents.create",
  updateJsScript: "documents.save",
  deleteJsScript: "documents.remove",
  getApplication: "documents.load",
  listApplications: "rows.list",
  createApplication: "documents.create",
  updateApplication: "documents.save",
  deleteApplication: "documents.remove",
  listEntities: "rows.list",
  getEntity: "rows.get",
  upsertEntity: "entities.upsert",
  updateEntity: "entities.update",
  deleteEntity: "entities.remove",
  acceptGeneration: "rows.batch",
  getGeneration: "rows.list",
  listGenerations: "rows.list",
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
  getSecret: "secrets.get",
  getStoredSecret: "secrets.get",
  listSecretKeys: "secrets.list"
});

/** Methods additionally exposed when the daemon advertises `store.generic.v1`. */
export const DAEMON_STORE_GENERIC_CALLS: Readonly<Record<string, string>> = Object.freeze({
  createCompactionRecord: "rows.write",
  setMessageTurnContext: "rows.write",
  archiveProject: "rows.write",
  restoreProject: "rows.write"
});

/** Methods additionally exposed when the daemon advertises `sql.v1`. */
export const DAEMON_STORE_SQL_CALLS: Readonly<Record<string, string>> = Object.freeze({
  listMemories: "sql.query",
  getMemory: "sql.query",
  createMemory: "sql.exec",
  updateMemory: "sql.exec",
  deleteMemory: "sql.exec",
  searchMemories: "sql.query",
  listSkills: "sql.query",
  getSkillByName: "sql.query",
  createSkill: "sql.exec",
  updateSkill: "sql.exec",
  deleteSkill: "sql.exec",
  createJob: "sql.exec",
  updateJob: "sql.exec",
  registerRunTrace: "sql.exec",
  getRunTrace: "sql.query",
  setRunTraceRoot: "sql.exec",
  registerRunTraceParents: "sql.exec",
  settleRunTrace: "sql.exec"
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
    if (name === "isLocal" && typeof method === "boolean") {
      guarded[name] = method;
      continue;
    }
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
  const supports = (capability: string): boolean =>
    options.supports ? options.supports(capability) : (options.capabilities?.has(capability) ?? false);
  const { methods: rows, writers } = rowMethodsWithWriters(call, newId, {
    ownerId,
    now,
    files: options.files,
    sketchFile: options.sketchFile,
    writerInstance: options.writerInstance,
    supports,
    secretSettingKeys: options.secretSettingKeys
  });
  const readSecret = async (key: string, ignoreCorrupt: boolean): Promise<string | null> => {
    try {
      const reply = await call("secrets.get", { name: key });
      const result = reply.result;
      const value = isRecord(result) && "value" in result ? result.value : null;
      return typeof value === "string" ? value : null;
    } catch (error) {
      const code = codeOf(error);
      if (code === "not_found" || (ignoreCorrupt && code === "corrupt")) return null;
      throw error;
    }
  };
  const methods: ProcessingContextModelInterfaces = {
    isLocal: true,
    ...rows,
    ...generationMethods(genericRows(call), ownerId, newId, now),
    ...assetMethods(call, options.files, options.localPath ?? daemonLocalPath(call)),
    ...timelineMethods(call, newId, writers),
    ...chatMethods(call, ownerId, { supports, newId, now }),
    async getSecret({ key }) {
      // secrets.get reads the stored row only. The environment of the
      // caller is the caller's own fallback.
      return readSecret(key, false);
    },
    async getStoredSecret({ key }) {
      return readSecret(key, true);
    },
    async listSecretKeys() {
      const reply = await call("secrets.list", {});
      const body = isRecord(reply.result) ? reply.result : isRecord(reply.payload) ? reply.payload : {};
      const entries = Array.isArray(body.secrets) ? body.secrets : [];
      return entries
        .filter((entry): entry is Record<string, unknown> => isRecord(entry) && typeof entry.name === "string" && entry.configured === true)
        .map((entry) => String(entry.name))
        .sort();
    }
  };
  if (supports("store.generic.v1")) {
    Object.assign(methods, messageGenericMethods(call, ownerId, newId, now));
  }
  if (supports("sql.v1")) {
    Object.assign(methods, sqlBackedMethods(call, ownerId, newId, now));
  }
  return ownerOnly(methods, ownerId);
}
