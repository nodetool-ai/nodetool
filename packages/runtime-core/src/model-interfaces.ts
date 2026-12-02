/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type -- These types moved here unchanged from packages/runtime/src/context.ts. Narrowing their unknowns is a modelling change for the persistence port. */
/**
 * The persistence port a node context forwards to. The host installs these
 * functions, and the context binds `userId` from the run.
 */
import type { Entity, EntityKind, EntitySource } from "@nodetool-ai/protocol";
import type {
  AssetQuery,
  AssetRow,
  JobQuery,
  JobRow,
  MessageCreate,
  MessageQuery,
  MessageRow,
  ProjectCreate,
  ProjectPatch,
  ProjectQuery,
  ProjectRow,
  SettingRow,
  ThreadCreate,
  ThreadPatch,
  ThreadQuery,
  ThreadRow,
  WorkflowCreate,
  WorkflowPatch,
  WorkflowQuery,
  WorkflowRow
} from "@nodetool-ai/protocol/api-schemas/host.js";

export interface MessageCreateRequestLike {
  thread_id: string;
  role: string;
  content?: unknown;
  tool_calls?: unknown;
  workflow_id?: string | null;
  name?: string | null;
  tool_call_id?: string | null;
}

export interface ThreadMessagesResultLike {
  messages: Array<Record<string, unknown>>;
  next: string | null;
}

export interface AssetCreateParamsLike {
  userId: string;
  workflowId: string | null;
  jobId: string;
  projectId?: string | null;
  name: string;
  contentType: string;
  content: Uint8Array;
  parentId?: string | null;
  nodeId?: string | null;
  /** Stored on the asset row; the generation seam stamps `generation_id`. */
  metadata?: Record<string, unknown> | null;
  /**
   * Exact path in the run's project folder, when the caller named the file
   * (an agent's `output_file`, a Save-file node's name). The file is written
   * there and the row points at it. Unset, the host picks a free name in
   * `Generated/`.
   */
  path?: string | null;
}

/** A non-folder asset surfaced when listing a folder's contents. */
export interface FolderAssetEntry {
  id: string;
  content_type: string;
  name: string;
}

/** An asset's identity + metadata, as surfaced by `getAssetInfo`. */
export interface AssetInfoEntry {
  id: string;
  content_type: string;
  name: string;
  metadata: Record<string, unknown> | null;
  /** The file's or folder's path in its project folder, when it has one. */
  workspace_path?: string | null;
}

/**
 * A record the host's persistence layer answers with.
 *
 * The row and response types live in `@nodetool-ai/models`, which sits above
 * `runtime`, so the port names the field every caller reads — the record's
 * identity — and each caller re-reads the document fields it knows how to
 * interpret.
 */
export interface PersistedRecordLike {
  id: string;
}

export interface ProcessingContextModelInterfaces {
  /** Read a non-secret setting owned by the current user. */
  getSetting?: (args: {
    userId: string;
    key: string;
  }) => Promise<string | null>;
  /** List non-secret settings owned by the current user. */
  listSettings?: (args: {
    userId: string;
    keys?: string[];
  }) => Promise<SettingRow[]>;
  /** Load one owned asset row (no bytes, no signed URLs). */
  getAsset?: (args: {
    userId: string;
    id: string;
  }) => Promise<AssetRow | null>;
  /** List owned asset rows with optional filters and cursor paging. */
  listAssets?: (args: {
    userId: string;
    projectId?: string | null;
    query?: AssetQuery;
    cursor?: string | null;
  }) => Promise<{ rows: AssetRow[]; next: string | null }>;
  getJob?: (args: {
    userId: string;
    jobId: string;
  }) => Promise<PersistedRecordLike | null>;
  /**
   * HOLDOUT (anti-slop/no-unknown-returns): narrowing this to the created
   * record's shape breaks the `as Record<string, unknown>` assertions on the
   * result in `image-nodes` and `audio-nodes` — an interface without an index
   * signature is not comparable to that type. Typing it honestly means editing
   * those call sites too.
   */
  createAsset?: (args: AssetCreateParamsLike) => Promise<unknown>;
  /**
   * Replace an existing asset's bytes in place, keeping its id. Returns `null`
   * when the asset does not exist or is not owned by the user.
   *
   * An editing loop needs this: creating a new asset per save would give the
   * caller a different id after every edit, and the handles it already handed
   * out would point at a stale version.
   */
  updateAssetBytes?: (args: {
    userId: string;
    assetId: string;
    content: Uint8Array;
    contentType?: string;
    name?: string;
  }) => Promise<AssetInfoEntry | null>;
  /**
   * Replace or append to a Markdown document's content from a workflow run
   * (document editor PRD R13). The content before the run's first write is
   * kept as one version per `causeId`. Returns `null` when the asset does
   * not exist or is not owned by the user, and throws for an asset that is
   * not a Markdown document.
   */
  writeTextDocument?: (args: {
    userId: string;
    assetId: string;
    content: string;
    mode: "replace" | "append";
    /** The run's job id. Writes with one cause record one version. */
    causeId: string | null;
    /** Who wrote it, kept on the asset (R15). */
    provenance?: {
      workflowId?: string | null;
      nodeId?: string | null;
      jobId?: string | null;
    };
  }) => Promise<AssetInfoEntry | null>;
  /**
   * The user's asset for the file at `path` in project `projectId`'s
   * folder, or `null` when no asset row names that file (PRD R23).
   */
  findProjectAsset?: (args: {
    userId: string;
    projectId: string;
    path: string;
  }) => Promise<AssetInfoEntry | null>;
  /**
   * Convert non-Markdown document bytes (`.html`, `.docx`, `.pdf`, or plain
   * text) to Markdown for `DocumentInput`. Returns `null` when the bytes do
   * not match a supported document format.
   */
  convertDocumentToMarkdown?: (args: {
    bytes: Uint8Array;
    filename?: string | null;
    contentType?: string | null;
  }) => Promise<string | null>;
  /**
   * Recursively list the non-folder assets contained in `folderId`. Returns
   * `null` when the id is not a folder (or does not exist) so callers can tell
   * "not a folder" apart from "empty folder" (`[]`).
   */
  listFolderAssets?: (args: {
    userId: string;
    folderId: string;
  }) => Promise<FolderAssetEntry[] | null>;
  /**
   * Look up one owned asset's identity + metadata (no bytes). Returns `null`
   * when the asset does not exist or is not owned by the user.
   */
  getAssetInfo?: (args: {
    userId: string;
    assetId: string;
  }) => Promise<AssetInfoEntry | null>;
  createMessage?: (args: {
    userId: string;
    req: MessageCreateRequestLike;
  }) => Promise<PersistedRecordLike>;
  getMessages?: (args: {
    userId: string;
    threadId: string;
    limit?: number;
    startKey?: string | null;
    reverse?: boolean;
  }) => Promise<ThreadMessagesResultLike>;
  /** Load a persisted sketch (image document) by id; null when missing or not owned. */
  getImageDocument?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** List persisted image documents owned by the caller, optionally narrowed by project. */
  listImageDocuments?: (args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /** Create a persisted sketch (image document); returns the created document response. */
  createImageDocument?: (args: {
    userId: string;
    id?: string;
    name: string;
    projectId?: string;
    width: number;
    height: number;
    backgroundColor?: string;
    document: unknown;
  }) => Promise<PersistedRecordLike>;
  /** Update a persisted image document; null when missing, foreign, or CAS conflict. */
  updateImageDocument?: (args: {
    userId: string;
    id: string;
    name?: string;
    width?: number;
    height?: number;
    backgroundColor?: string;
    document?: unknown;
    thumbnailAssetId?: string | null;
    baseUpdatedAt?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete a persisted image document owned by the caller. Returns false when missing or foreign. */
  deleteImageDocument?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /** Load a persisted timeline sequence by id; null when missing or not owned. */
  getTimelineSequence?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** List persisted timeline sequences owned by the caller, optionally narrowed by project. */
  listTimelineSequences?: (args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /** Create a persisted timeline sequence from a full sequence document. */
  createTimelineSequence?: (args: {
    userId: string;
    sequence: unknown;
  }) => Promise<PersistedRecordLike>;
  /** Replace a persisted timeline sequence's document; null when missing, foreign, or CAS conflict. */
  updateTimelineSequence?: (args: {
    userId: string;
    id: string;
    sequence: unknown;
    baseUpdatedAt?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete a persisted timeline sequence owned by the caller. Returns false when missing or foreign. */
  deleteTimelineSequence?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /** Load a persisted script by id; null when missing or not owned. */
  getScript?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** List persisted scripts owned by the caller, optionally narrowed by project or timeline. */
  listScripts?: (args: {
    userId: string;
    projectId?: string;
    timelineId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /** Create a persisted script from a name + document. */
  createScript?: (args: {
    userId: string;
    id?: string;
    name?: string;
    projectId?: string;
    document: unknown;
  }) => Promise<PersistedRecordLike>;
  /** Replace a persisted script's fields; null when missing, foreign, or CAS conflict. */
  updateScript?: (args: {
    userId: string;
    id: string;
    name?: string;
    document?: unknown;
    timelineId?: string | null;
    storyboardId?: string | null;
    baseUpdatedAt?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete a persisted script owned by the caller. Returns false when missing or foreign. */
  deleteScript?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /** Load a persisted storyboard by id; null when missing or not owned. */
  getStoryboard?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** The caller's storyboards, optionally narrowed by project. */
  listStoryboards?: (args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /**
   * The copy a previous run derived from `templateId` for that `recastKey`;
   * null when there is none. Scoped rather than listed, because a listing is
   * windowed and a batch bigger than the window would keep re-deriving — and
   * re-rendering — copies it already has.
   */
  findRecastStoryboard?: (args: {
    userId: string;
    projectId?: string;
    templateId: string;
    recastKey: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Create a persisted storyboard from a name + document. */
  createStoryboard?: (args: {
    userId: string;
    id?: string;
    name?: string;
    projectId?: string;
    document: unknown;
  }) => Promise<PersistedRecordLike>;
  /** Replace a persisted storyboard's document (and optional name/timeline link); null when missing or not owned. */
  updateStoryboard?: (args: {
    userId: string;
    id: string;
    name?: string;
    document?: unknown;
    timelineId?: string | null;
    baseUpdatedAt?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete a persisted storyboard owned by the caller. Returns false when missing or foreign. */
  deleteStoryboard?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /** The caller's entity library, optionally narrowed by project, kind, tags or name. */
  listEntities?: (args: {
    userId: string;
    projectId?: string;
    kind?: EntityKind;
    tags?: string[];
    nameContains?: string;
    limit?: number;
  }) => Promise<Entity[]>;
  /** Read one owned entity by id; null when missing, not owned, or not tagged. */
  getEntity?: (args: { userId: string; id: string }) => Promise<Entity | null>;
  /**
   * Create or update one entity, identified by `source.key` when given and by
   * (project, kind, name) otherwise. A re-run of the same graph therefore
   * updates the entity it made last time instead of growing the library.
   */
  upsertEntity?: (args: EntityUpsertArgs) => Promise<EntityUpsertResult>;
  /** Update an existing owned entity by id; null when missing, foreign, or untagged. */
  updateEntity?: (args: {
    userId: string;
    id: string;
    projectId?: string;
    kind?: EntityKind;
    name?: string;
    descriptor?: string;
    imageAssetId?: string;
    description?: string;
    tags?: string[];
    voiceId?: string | null;
    source?: EntitySource;
  }) => Promise<Entity | null>;
  /** Untag an owned entity asset by id. Returns false when missing, foreign, or untagged. */
  deleteEntity?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load one owned workflow row. */
  getWorkflow?: (args: {
    userId: string;
    id: string;
  }) => Promise<WorkflowRow | null>;
  /** List owned workflow rows with optional filters and cursor paging. */
  listWorkflows?: (args: {
    userId: string;
    projectId?: string | null;
    query?: WorkflowQuery;
    cursor?: string | null;
  }) => Promise<{ rows: WorkflowRow[]; next: string | null }>;
  /** Create a workflow owned by the caller. */
  createWorkflow?: (args: {
    userId: string;
    projectId?: string | null;
    input: WorkflowCreate;
  }) => Promise<WorkflowRow>;
  /** Update an owned workflow with optional CAS check. */
  updateWorkflow?: (args: {
    userId: string;
    id: string;
    patch: WorkflowPatch;
  }) => Promise<WorkflowRow | null>;
  /** Delete an owned workflow. Returns false when missing or foreign. */
  deleteWorkflow?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load one owned job row (read-only Host view). */
  getHostJob?: (args: {
    userId: string;
    id: string;
  }) => Promise<JobRow | null>;
  /** List owned job rows with optional filters and cursor paging. */
  listJobs?: (args: {
    userId: string;
    projectId?: string | null;
    query?: JobQuery;
    cursor?: string | null;
  }) => Promise<{ rows: JobRow[]; next: string | null }>;
  /** Load one owned thread row. */
  getThread?: (args: {
    userId: string;
    id: string;
  }) => Promise<ThreadRow | null>;
  /** List owned thread rows with optional filters and cursor paging. */
  listThreads?: (args: {
    userId: string;
    projectId?: string | null;
    query?: ThreadQuery;
    cursor?: string | null;
  }) => Promise<{ rows: ThreadRow[]; next: string | null }>;
  /** Create a thread owned by the caller. */
  createThread?: (args: {
    userId: string;
    projectId?: string | null;
    input: ThreadCreate;
  }) => Promise<ThreadRow>;
  /** Update an owned thread. */
  updateThread?: (args: {
    userId: string;
    id: string;
    patch: ThreadPatch;
  }) => Promise<ThreadRow | null>;
  /** Delete an owned thread and its messages. Returns false when missing or foreign. */
  deleteThread?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load one owned message row. */
  getMessage?: (args: {
    userId: string;
    id: string;
  }) => Promise<MessageRow | null>;
  /** List owned message rows in a thread with cursor paging. */
  listMessages?: (args: {
    userId: string;
    query: MessageQuery;
    cursor?: string | null;
  }) => Promise<{ rows: MessageRow[]; next: string | null }>;
  /** Append a message to an owned thread (Host view). */
  createHostMessage?: (args: {
    userId: string;
    input: MessageCreate;
  }) => Promise<MessageRow>;
  /** Load one owned project row. */
  getProject?: (args: {
    userId: string;
    id: string;
  }) => Promise<ProjectRow | null>;
  /** List owned project rows with optional filters. */
  listProjects?: (args: {
    userId: string;
    query?: ProjectQuery;
  }) => Promise<ProjectRow[]>;
  /** Create a project owned by the caller. */
  createProject?: (args: {
    userId: string;
    input: ProjectCreate;
  }) => Promise<ProjectRow>;
  /** Update an owned project. */
  updateProject?: (args: {
    userId: string;
    id: string;
    patch: ProjectPatch;
  }) => Promise<ProjectRow | null>;
  /** Delete an owned project. Returns false when missing, foreign, or Personal. */
  deleteProject?: (args: { userId: string; id: string }) => Promise<boolean>;
}

/** The arguments {@link ProcessingContextModelInterfaces.upsertEntity} takes. */
export interface EntityUpsertArgs {
  userId: string;
  projectId?: string;
  kind: EntityKind;
  name: string;
  descriptor: string;
  /** The image asset the entity shows; also the row a new entity is tagged on. */
  imageAssetId: string;
  description?: string;
  tags?: string[];
  voiceId?: string | null;
  /** Stored verbatim on the marker, so a re-run finds its own row. */
  source?: EntitySource;
}

/**
 * What an upsert did. The host owns the match rule (`source.key`, then
 * project/kind/name), so it is the only place that can say whether the row is
 * new — a caller re-deriving that from a probe duplicates the rule and drifts
 * from it the moment the host's changes.
 */
export interface EntityUpsertResult {
  entity: Entity;
  created: boolean;
}

/**
 * The arguments one model interface takes, minus the `userId` every context
 * forwarder binds from the run. Derived so the shape is declared once, on the
 * interface.
 */
export type ModelInterfaceArgs<K extends keyof ProcessingContextModelInterfaces> =
  Omit<
    Parameters<NonNullable<ProcessingContextModelInterfaces[K]>>[0],
    "userId"
  >;
