/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type -- These types moved here unchanged from packages/runtime/src/context.ts. Narrowing their unknowns is a modelling change for the persistence port. */
/**
 * The persistence port a node context forwards to. The host installs these
 * functions, and the context binds `userId` from the run.
 */
import type {
  Entity,
  EntityKind,
  EntitySource,
  ProviderSession,
  RunTraceParent,
  RunTraceRegistration
} from "@nodetool-ai/protocol";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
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
   * `directory` (or `Generated/`).
   */
  path?: string | null;
  /**
   * Optional project-relative subdirectory used when `path` is absent (for
   * example `"refs/animatic"` or `""` for the project root). Unset defaults
   * to `Generated/`.
   */
  directory?: string | null;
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

// ── Durable generation records ──────────────────────────────────────────────
//
// The records of the durable generation lifecycle, as the store port carries
// them (docs/plans/native-apps/sidecar.md, sections 3.4 and 4.4). Row fields
// use the SQLite column names of `packages/models/src/schema/`, which are the
// field names of the daemon's generic row operations (contract B: `rows.put`,
// `rows.patch`, `rows.list`, `rows.batch`). TypeScript owns every state
// transition (rule R7): a store writes the columns it is given and checks the
// conditions it is given, and never picks a status itself.

/**
 * Where a provider submission stands. `submission_unknown` means the paid
 * request may have reached the provider, so it is never sent again.
 */
export type GenerationSubmissionStatus =
  | "accepted"
  | "submitting"
  | "submitted"
  | "submission_unknown";

/**
 * What the provider reported. `unresolved` is for an attempt only: recovery
 * stopped checking it and the generation needs attention.
 */
export type GenerationProviderStatus =
  | "unknown"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unresolved";

export type GenerationOutputStatus =
  | "pending"
  | "saving"
  | "ready"
  | "retrying"
  | "unavailable";

export type GenerationAttachmentStatus =
  | "pending"
  | "attached"
  | "ready"
  | "superseded"
  | "target_deleted"
  | "retrying";

/**
 * One generation: a row of `nodetool_predictions`, row kind `prediction`.
 * Status fields are strings because a stored row can hold a value an older
 * build wrote. Writes take the typed unions.
 */
export interface GenerationRecord {
  id: string;
  user_id: string;
  provider: string;
  model: string;
  node_id: string;
  capability: string | null;
  workflow_id: string | null;
  project_id: string | null;
  document_id: string | null;
  surface: string | null;
  thread_id: string | null;
  tool_call_id: string | null;
  request_id: string | null;
  job_id: string | null;
  metadata: Record<string, unknown> | null;
  /**
   * The caller's request parameters. They can embed media, so a read leaves
   * them out unless it asks for them.
   */
  parameters?: Record<string, unknown> | null;
  status: string;
  error: string | null;
  asset_ids: string[] | null;
  provider_request_id: string | null;
  idempotency_key: string | null;
  input_fingerprint: string | null;
  lifecycle_owner: string;
  submission_status: string;
  provider_status: string;
  output_status: string;
  attachment_status: string;
  accepted_at: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  lease_version: number;
  next_check_at: string | null;
  cancel_requested_at: string | null;
  created_at: string | null;
  completed_at: string | null;
  // The accounting columns, filled where the store holds them.
  node_type?: string;
  cost?: number | null;
  currency?: string | null;
  billing_unit?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  duration?: number | null;
  started_at?: string | null;
  reconciled_at?: string | null;
  reconcile_attempts?: number;
  preset_ids?: string[] | null;
  preset_warnings?: string[] | null;
}

/**
 * One provider call of a generation: a row of `nodetool_generation_attempts`,
 * row kind `generation_attempt`. The request body and the callback token
 * columns stay out: the clip edit and its recovery do not read them.
 */
export interface GenerationAttemptRecord {
  id: string;
  generation_id: string;
  attempt_number: number;
  provider: string;
  provider_account_ref: string | null;
  provider_request_id: string | null;
  provider_execution_id: string | null;
  gateway_request_id: string | null;
  endpoint: string | null;
  input_fingerprint: string | null;
  submission_status: string;
  provider_status: string;
  raw_result_ref: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  lease_version: number;
  next_check_at: string | null;
  check_attempts: number;
  last_error: string | null;
  cancel_requested_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A daemon import whose bytes are staged and not yet published: the
 * `{handle, assetId}` that `assets.stage` answered (sidecar.md 4.4).
 */
export interface StagedAssetImport {
  handle: string;
  assetId: string;
}

/**
 * One output a generation produced: a row of `nodetool_generation_outputs`,
 * row kind `generation_output`, identified by generation, attempt, key and
 * index.
 */
export interface GenerationOutputRecord {
  id: string;
  generation_id: string;
  attempt_id: string;
  output_key: string;
  output_index: number;
  output_type: string;
  provider_ref: string | null;
  raw_result: Record<string, unknown> | null;
  storage_key: string | null;
  asset_id: string | null;
  /**
   * The staged daemon import of this output. Set before `assets.import`,
   * cleared when the import is confirmed. A Drizzle import leaves it null.
   */
  pending_import: StagedAssetImport | null;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * One destination of one output, such as a timeline clip: a row of
 * `nodetool_generation_attachments`, row kind `generation_attachment`.
 */
export interface GenerationAttachmentRecord {
  id: string;
  generation_id: string;
  output_id: string;
  target_type: string;
  target_id: string;
  status: string;
  selected: boolean;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * The generation to record before the provider call. The owner is the
 * `userId` of the call. `idempotency_key` deduplicates: a client request id
 * becomes `fal_ai:<request id>`.
 */
export interface GenerationAcceptInput {
  id?: string;
  provider: string;
  model: string;
  idempotency_key: string;
  input_fingerprint: string;
  node_id?: string;
  node_type?: string;
  capability?: string | null;
  workflow_id?: string | null;
  project_id?: string | null;
  document_id?: string | null;
  surface?: string | null;
  thread_id?: string | null;
  tool_call_id?: string | null;
  request_id?: string | null;
  job_id?: string | null;
  parameters?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  provider_account_ref?: string | null;
  endpoint?: string | null;
  callback_token_hash?: string | null;
  callback_token_ciphertext?: string | null;
  decoder_version?: string | null;
  request_payload?: Record<string, unknown> | null;
}

export interface GenerationAcceptance {
  /** False when the key was accepted before: the caller must not submit. */
  created: boolean;
  generation: GenerationRecord;
  attempt: GenerationAttemptRecord;
}

/** The columns a lease holder sets on a generation. */
export interface GenerationTransition {
  /** The public status: `pending`, `running`, `recovering`, `completed`, and so on. */
  status?: string;
  submission_status?: GenerationSubmissionStatus;
  provider_status?: GenerationProviderStatus;
  output_status?: GenerationOutputStatus;
  attachment_status?: GenerationAttachmentStatus;
  provider_request_id?: string | null;
  error?: string | null;
  completed_at?: string | null;
  next_check_at?: string | null;
  cancel_requested_at?: string | null;
  asset_ids?: string[] | null;
  metadata?: Record<string, unknown>;
}

/** The columns a lease holder sets on an attempt. */
export interface GenerationAttemptTransition {
  submission_status?: GenerationSubmissionStatus;
  provider_status?: GenerationProviderStatus;
  provider_request_id?: string | null;
  provider_execution_id?: string | null;
  gateway_request_id?: string | null;
  raw_result_ref?: string | null;
  next_check_at?: string | null;
  check_attempts?: number;
  last_error?: string | null;
}

/** The columns a lease holder sets on an output. */
export interface GenerationOutputState {
  status: GenerationOutputStatus;
  storage_key?: string | null;
  asset_id?: string | null;
  error?: string | null;
  provider_ref?: string | null;
  raw_result?: Record<string, unknown> | null;
  pending_import?: StagedAssetImport | null;
}

/** The columns a lease holder sets on an attachment. */
export interface GenerationAttachmentChange {
  status: GenerationAttachmentStatus;
  selected?: boolean;
  error?: string | null;
}

/**
 * The attempt lease an output or attachment write is fenced by. The write
 * applies only while this worker holds this version of the attempt's lease,
 * and only to a row of that attempt.
 */
export interface GenerationLeaseFence {
  attemptId: string;
  workerId: string;
  leaseVersion: number;
}

/**
 * Why a conditional write wrote nothing. `conflict`: the row exists and a
 * condition failed, such as a lease another worker holds or a stale lease
 * version. `not_found`: no row with that id belongs to the user.
 */
export interface WriteRefusal {
  ok: false;
  error: "conflict" | "not_found";
}

/** The answer of a conditional write that returns nothing on success. */
export type ConditionalWrite = { ok: true } | WriteRefusal;

/** The answer of a conditional write that returns the row it wrote. */
export type ConditionalRowWrite<T> = { ok: true; row: T } | WriteRefusal;

/** The asset fields of an asset whose bytes come from a file or a stream. */
export interface AssetSourceParams {
  userId: string;
  /** The project whose folder gets the file. Null names Personal. */
  projectId?: string | null;
  workflowId?: string | null;
  jobId?: string | null;
  nodeId?: string | null;
  name: string;
  contentType: string;
  /** Asset folder row the asset is listed under. Unset, the user's home folder. */
  parentId?: string | null;
  /** Optional project-relative subdirectory when no exact path is given. */
  directory?: string | null;
  metadata?: Record<string, unknown> | null;
  /**
   * The id a replayed write must find again, such as the stable id of one
   * generation output. A store that accepts it creates the asset under this
   * id, and answers the existing asset unchanged when the user already owns
   * an asset with it, so a retry after a lost reply makes no second asset.
   * A store that stages imports may ignore it: its replay goes through
   * `onStaged` and `importStagedAsset`.
   */
  id?: string;
}

export interface AssetFromFileParams extends AssetSourceParams {
  /** An absolute path on this host. The file is copied and left in place. */
  filePath: string;
}

export interface AssetFromStreamParams extends AssetSourceParams {
  /**
   * The bytes, read once from start to end. A fetch response body and a Node
   * readable stream both qualify.
   */
  stream: AsyncIterable<Uint8Array>;
  signal?: AbortSignal;
  /**
   * Runs after the bytes are staged and before the import publishes them, so
   * the caller can record the staged import under its lease first
   * (sidecar.md 4.4). A store that stages nothing never calls it. When it
   * throws, nothing is published.
   */
  onStaged?: (staged: StagedAssetImport) => Promise<void>;
}

/** The placement and provenance a replayed import of a staged handle repeats. */
export type StagedAssetPlacement = Pick<
  AssetSourceParams,
  "parentId" | "metadata" | "workflowId" | "jobId" | "nodeId"
>;

/** The answer of a replayed import of a staged handle. */
export type StagedAssetImportResult =
  | { ok: true; asset: AssetInfoEntry; replayed: boolean }
  | { ok: false; error: "not_found" };

/** A timeline document and the revision a compare-and-set save names. */
export interface TimelineDocumentRevision {
  id: string;
  projectId: string;
  /** The stored revision. A save against it applies only while it is current. */
  updatedAt: string;
  document: TimelineDocument;
}

/** One per-merge-unit operation of a document write, as an open editor merges it. */
export interface DocumentChangeOp {
  tool: string;
  input: Record<string, unknown>;
}

/** The answer of a compare-and-set timeline save. */
export type TimelineSaveResult =
  | { ok: true; updatedAt: string }
  | WriteRefusal;

/**
 * A due attempt and the user who owns its generation. An attempt row carries
 * no owner, and a host-wide recovery worker needs it for every later call.
 */
export type DueGenerationAttempt = GenerationAttemptRecord & {
  user_id: string;
};

/**
 * The accounting columns of a generation row: what it cost and how the cost
 * was found. A ledger row and a direct handler write them. A read fills the
 * ones the store holds.
 */
export interface GenerationCostColumns {
  node_type?: string;
  cost?: number | null;
  currency?: string | null;
  billing_unit?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  /** Seconds. */
  duration?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cached_tokens?: number | null;
  reconciled_at?: string | null;
  reconcile_attempts?: number;
  started_at?: string | null;
  preset_ids?: string[] | null;
  preset_warnings?: string[] | null;
}

/**
 * A generation row that the durable lifecycle does not own: the ledger row of
 * a provider call that is not durable, or the cost row of a direct text or
 * transcription call. Its lifecycle owner is `legacy`.
 */
export interface GenerationRecordCreate extends GenerationCostColumns {
  id?: string;
  provider: string;
  model: string;
  status: string;
  node_id?: string;
  capability?: string | null;
  workflow_id?: string | null;
  project_id?: string | null;
  document_id?: string | null;
  surface?: string | null;
  thread_id?: string | null;
  tool_call_id?: string | null;
  request_id?: string | null;
  job_id?: string | null;
  error?: string | null;
  provider_request_id?: string | null;
  asset_ids?: string[] | null;
  parameters?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  completed_at?: string | null;
}

/**
 * The columns {@link ProcessingContextModelInterfaces.updateGenerationRecord}
 * sets. The lease and durable state columns are not here: they change only
 * through the lease methods.
 */
export interface GenerationRecordUpdate extends GenerationCostColumns {
  status?: string;
  error?: string | null;
  completed_at?: string | null;
  provider_request_id?: string | null;
  asset_ids?: string[] | null;
  parameters?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}

/** The column values an update applies under. Unset columns are not checked. */
export interface GenerationRecordExpect {
  status?: string;
  lifecycle_owner?: string;
  reconcile_attempts?: number;
}

/** An asset's identity and its bytes, read whole. */
export interface AssetBytesEntry {
  asset: AssetInfoEntry;
  bytes: Uint8Array;
}

/** One persisted snapshot of a timeline sequence. */
export interface TimelineVersionRow {
  id: string;
  version: number;
  name: string | null;
  saveType: string;
  createdAt: string;
  fps: number;
  width: number;
  height: number;
  durationMs: number;
  document?: unknown;
}

/** Result of searching owned assets in a project. */
export interface AssetSearchResult {
  assets: AssetRow[];
  total: number;
  matchedFields?: Record<string, string>;
  nextCursor?: string | null;
}

/** A soft-deleted document or project still inside its restore window. */
export interface DeletedDocumentSummary {
  kind: string;
  documentId: string;
  projectId: string | null;
  name: string;
  deletedAt: string;
  purgeAt: string;
}

/** Outcome of restoring a soft-deleted document or project. */
export type RestoreDeletedDocumentResult =
  | { outcome: "restored" }
  | { outcome: "not_found" }
  | { outcome: "failed"; reason: string };

/** Outcome of looking up one redacted error trace by full or 12-char short id. */
export type ErrorTraceLookupResult =
  | { ok: true; trace: Record<string, unknown> }
  | { ok: false; reason: "not_found" | "ambiguous" };

// ── Chat turns (sidecar.md section 5, step T8) ──────────────────────────────
//
// The records the chat turn of `packages/websocket` reads and writes through
// the port. Row fields use the SQLite column names of
// `packages/models/src/schema/`. A JSON column holds its parsed value.

/** One turn-scoped block that a chat turn sent after a user message. */
export interface ChatTurnContextSection {
  /** The kind of block, so a later turn can tell whether that kind changed. */
  key: string;
  text: string;
}

/** A stored chat message: a row of `nodetool_messages`. */
export interface ChatMessageRecord {
  id: string;
  user_id: string;
  thread_id: string;
  role: string;
  name: string | null;
  content: string | Record<string, unknown> | unknown[] | null;
  tool_calls: unknown[] | null;
  tool_call_id: string | null;
  input_files: unknown[] | null;
  output_files: unknown[] | null;
  provider: string | null;
  model: string | null;
  cost: number | null;
  workflow_id: string | null;
  graph: Record<string, unknown> | null;
  tools: string[] | null;
  collections: string[] | null;
  agent_mode: boolean | null;
  help_mode: boolean | null;
  agent_execution_id: string | null;
  execution_event_type: string | null;
  workflow_target: string | null;
  media_generation: Record<string, unknown> | null;
  /** The provider's continuation token after this turn. */
  provider_session: ProviderSession | null;
  /** On a user message, the turn-scoped blocks the model was sent after it. */
  turn_context: ChatTurnContextSection[] | null;
  created_at: string;
}

/**
 * The columns of a chat message to write. An unset column is stored null.
 * `id` is a request: the store keeps it only when it is a full resource id
 * that no message of any user holds, and mints a fresh id otherwise.
 * `created_at` is also a request: a store that orders the messages of a
 * thread itself may set its own.
 */
export type ChatMessageCreate = Partial<
  Omit<ChatMessageRecord, "id" | "user_id" | "thread_id" | "role">
> & {
  id?: string;
  thread_id: string;
  role: string;
};

/** A typed reference that a memory holds, such as a generated asset. */
export interface MemoryResourceRecord {
  /** Resource kind: asset, workflow, collection, url and others. */
  type: string;
  id: string;
  uri?: string;
  label?: string;
  metadata?: Record<string, unknown>;
}

/** A durable note of the user: a row of `nodetool_memories`. */
export interface MemoryRecord {
  id: string;
  /** The thread the memory was recorded in. Empty when none. */
  thread_id: string;
  kind: string;
  title: string;
  content: string;
  resources: MemoryResourceRecord[] | null;
  created_at: string;
}

/** A skill the user saved: a row of `skills`. */
export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  content: string;
  updated_at: string;
}

/** What the prompt of a chat turn shows of one generation of its thread. */
export type ThreadGenerationRecord = Pick<
  GenerationRecord,
  "id" | "status" | "model" | "capability" | "tool_call_id" | "asset_ids" | "created_at"
>;

/** A workflow that a chat turn runs: its graph and its run mode. */
export interface RunnableWorkflow {
  id: string;
  name: string;
  run_mode: string | null;
  graph: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
}

/** The columns of a job row that a chat turn creates for a workflow run. */
export interface JobCreate {
  id: string;
  workflow_id: string;
  status: string;
  params: Record<string, unknown> | null;
  graph: { nodes: readonly unknown[]; edges: readonly unknown[] } | null;
  project_id?: string;
}

/** The columns of a job row that a chat turn sets when the run settles. */
export interface JobUpdate {
  status?: string;
  started_at?: string | null;
  finished_at?: string | null;
  completed_at?: string | null;
  failed_at?: string | null;
  error?: string | null;
  error_message?: string | null;
  cost?: number | null;
}

/** How a run ended, as its trace records it. */
export interface RunTraceOutcome {
  status: "completed" | "failed" | "cancelled";
  error?: string;
  costUsd?: number | null;
  /** Values to strip from the stored error text. */
  secretValues?: readonly string[] | ReadonlySet<string>;
  contentSuppressed?: boolean;
}

/** A run to register on its trace before it executes. */
export interface RunTraceRegistrationInput {
  /** The run id. Unset, the store picks one, and an app run uses its own id. */
  id?: string;
  kind: RunTraceRegistration["kind"];
  /** The app run, job or message that the run executes. */
  sourceId: string;
  /** The trace to join. Unset, a child run joins the trace of its parent. */
  traceId?: string;
  parentRunId?: string;
  origin: RunTraceRegistration["origin"];
  parents: readonly RunTraceParent[];
  /** True when the host gave the graph inline and loaded no saved workflow. */
  inlineWorkflow?: boolean;
}

/** What a credit check of the managed provider decided. */
export type CreditCheck =
  | { allowed: true }
  | {
      allowed: false;
      refusal: "model_not_allowed" | "insufficient_credits";
      /** The sentence the user sees. */
      reason: string;
    };

/** The permission flags that cover spending. */
export interface SpendPermissions {
  use_llm: boolean;
  generate_media: boolean;
  use_server_keys: boolean;
}

/** The spend limits in force for a user. A null limit is no limit. */
export interface SpendQuota {
  period: "day" | "month";
  tokenLimit: number | null;
  mediaUsdLimit: number | null;
}

/** What a user spent on the server's keys in the current window. */
export interface SpendUsage {
  tokens: number;
  mediaUsd: number;
}

export interface ProcessingContextModelInterfaces {
  /**
   * Read a non-secret setting owned by the current user, in the settings
   * catalog or not. An empty value answers null.
   *
   * Daemon: `settings.get` with the payload `{keys: [key]}`. A secret key of
   * the catalog answers null.
   */
  getSetting?: (args: {
    userId: string;
    key: string;
  }) => Promise<string | null>;
  /**
   * List non-secret settings owned by the current user. With `keys`, the
   * named keys that have a value, in the catalog or not, with no description.
   *
   * Daemon: with `keys`, `settings.get` with the payload `{keys}`. Without,
   * `settings.list`, which holds only the catalog. The value of a secret
   * entry is null.
   */
  listSettings?: (args: {
    userId: string;
    keys?: string[];
  }) => Promise<SettingRow[]>;
  /**
   * Store a non-secret setting for the current user.
   *
   * Daemon: `settings.update` with the payload `{settings: {[key]: value}}`.
   */
  setSetting?: (args: {
    userId: string;
    key: string;
    value: string;
  }) => Promise<void>;
  /**
   * List the names of secrets stored by the current user (keys only, never values).
   *
   * Daemon: `secrets.list`, returning configured secret names.
   */
  listSecretKeys?: (args: { userId: string }) => Promise<string[]>;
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
  /** Update an owned asset's name, metadata, folder parent, or project. Returns null when missing or foreign. */
  updateAsset?: (args: {
    userId: string;
    id: string;
    name?: string;
    metadata?: Record<string, unknown> | null;
    parentId?: string | null;
    projectId?: string | null;
  }) => Promise<AssetRow | null>;
  /** Search owned assets by query and optional content-type prefix / project filter. */
  searchAssets?: (args: {
    userId: string;
    query: string;
    projectId?: string;
    contentType?: string;
    limit?: number;
    cursor?: string | null;
  }) => Promise<AssetSearchResult>;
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
  /** List saved snapshots of an owned timeline sequence, newest first. */
  listTimelineVersions?: (args: {
    userId: string;
    timelineId: string;
    limit?: number;
    saveType?: string;
  }) => Promise<TimelineVersionRow[]>;
  /** Load one saved snapshot of an owned timeline sequence by version number. */
  getTimelineVersion?: (args: {
    userId: string;
    timelineId: string;
    version: number;
  }) => Promise<TimelineVersionRow | null>;
  /** Snapshot an owned timeline sequence into a new version row; null when missing or foreign. */
  createTimelineVersion?: (args: {
    userId: string;
    timelineId: string;
    name?: string | null;
    saveType?: string;
  }) => Promise<TimelineVersionRow | null>;
  /** Restore an owned timeline sequence to a saved snapshot version. */
  restoreTimelineVersion?: (args: {
    userId: string;
    timelineId: string;
    version: number;
  }) => Promise<
    | { ok: true; undoVersion: number; updatedAt: string; revision: number }
    | { ok: false; error: string }
  >;
  /** Delete a saved snapshot of an owned timeline sequence. Returns false when missing or foreign. */
  deleteTimelineVersion?: (args: {
    userId: string;
    timelineId: string;
    version: number;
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
  /**
   * Replace a persisted storyboard's document (and optional name/timeline
   * link); null when missing, not owned, or when `baseUpdatedAt` is no longer
   * the stored revision. `ops` reach an open editor with the change, so it
   * merges the change into its draft.
   */
  updateStoryboard?: (args: {
    userId: string;
    id: string;
    name?: string;
    document?: unknown;
    timelineId?: string | null;
    baseUpdatedAt?: string;
    ops?: readonly DocumentChangeOp[];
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
    lora?: Entity["lora"] | null;
    palette?: Entity["palette"] | null;
    source?: EntitySource;
  }) => Promise<Entity | null>;
  /** Untag an owned entity asset by id. Returns false when missing, foreign, or untagged. */
  deleteEntity?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load one workflow row visible to the caller (or editable when `forEdit` is set). */
  getWorkflow?: (args: {
    userId: string;
    id: string;
    forEdit?: boolean;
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
  /** Archive an owned non-personal project. Returns null when missing, foreign, or Personal. */
  archiveProject?: (args: {
    userId: string;
    id: string;
  }) => Promise<ProjectRow | null>;
  /** Restore an archived owned project. Returns null when missing or foreign. */
  restoreProject?: (args: {
    userId: string;
    id: string;
  }) => Promise<ProjectRow | null>;
  /** Delete an owned project. Returns false when missing, foreign, or Personal. */
  deleteProject?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load a persisted JS script document by id; null when missing or not owned. */
  getJsScript?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** List persisted JS script documents owned by the caller, optionally narrowed by project. */
  listJsScripts?: (args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /** Create a persisted JS script document; returns the created record. */
  createJsScript?: (args: {
    userId: string;
    id?: string;
    projectId?: string;
    name: string;
    description?: string;
    code?: string;
    document: Record<string, unknown>;
  }) => Promise<PersistedRecordLike>;
  /** Update an owned JS script document with optional CAS check. */
  updateJsScript?: (args: {
    userId: string;
    id: string;
    name?: string;
    description?: string;
    code?: string;
    document?: Record<string, unknown>;
    baseUpdatedAt?: string;
    mutationId?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete an owned JS script document. Returns false when missing or foreign. */
  deleteJsScript?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Load a persisted mini application document by id; null when missing or not owned. */
  getApplication?: (args: {
    userId: string;
    id: string;
  }) => Promise<PersistedRecordLike | null>;
  /** List persisted mini application documents owned by the caller, optionally narrowed by project. */
  listApplications?: (args: {
    userId: string;
    projectId?: string;
    limit?: number;
  }) => Promise<PersistedRecordLike[]>;
  /** Create a persisted mini application document; returns the created record. */
  createApplication?: (args: {
    userId: string;
    id?: string;
    projectId?: string;
    name: string;
    description?: string;
    document: Record<string, unknown>;
  }) => Promise<PersistedRecordLike>;
  /** Update an owned mini application document with optional CAS check. */
  updateApplication?: (args: {
    userId: string;
    id: string;
    name?: string;
    description?: string;
    document?: Record<string, unknown>;
    baseUpdatedAt?: string;
    mutationId?: string;
  }) => Promise<PersistedRecordLike | null>;
  /** Delete an owned mini application document. Returns false when missing or foreign. */
  deleteApplication?: (args: { userId: string; id: string }) => Promise<boolean>;
  /** Aggregate generation cost dashboard for the caller over the requested window. */
  getCostSummary?: (args: {
    userId: string;
    days: number;
    executionsLimit: number;
  }) => Promise<Record<string, unknown>>;
  /** List soft-deleted documents and projects still inside their restore window. */
  listDeletedDocuments?: (args: {
    userId: string;
    projectId?: string;
  }) => Promise<DeletedDocumentSummary[]>;
  /** Restore a soft-deleted document or project owned by the caller. */
  restoreDeletedDocument?: (args: {
    userId: string;
    kind: string;
    documentId: string;
  }) => Promise<RestoreDeletedDocumentResult>;
  /** List redacted error traces owned by the caller. */
  listErrorTraces?: (args: {
    userId: string;
    since?: string;
    limit?: number;
    fingerprint?: string;
    source?: string;
  }) => Promise<Array<Record<string, unknown>>>;
  /** Group and summarize redacted error traces owned by the caller by fingerprint. */
  summarizeErrorTraces?: (args: {
    userId: string;
    since?: string;
    limit?: number;
  }) => Promise<Array<Record<string, unknown>>>;
  /** Look up one redacted error trace owned by the caller by full or 12-char short id. */
  getErrorTrace?: (args: {
    userId: string;
    id: string;
  }) => Promise<ErrorTraceLookupResult>;

  // ── Durable generation records (sidecar.md 3.4, 4.4) ──────────────────────
  //
  // The daemon side reads a row with `rows.list {kind, where: [id = <id>]}`.
  // A lease claim is a read, a check in TypeScript and a `rows.patch` whose
  // `expect` holds the lease columns it read, so of two racing workers one
  // gets `conflict`. A write under a lease is a `rows.patch` whose `expect`
  // holds the caller's `lease_owner` and `lease_version`. An output or
  // attachment write is a `rows.batch` with a `check` of the owning attempt's
  // lease before the `patch`. TypeScript sets `updated_at` on the attempt,
  // output and attachment rows it writes.

  /**
   * Record a generation and its first attempt before the provider call, once
   * per `input.idempotency_key`. A repeated key answers the stored rows with
   * `created: false`, and the caller does not submit again. Rejects when the
   * key was accepted before with another `input_fingerprint`.
   *
   * Daemon: `rows.list {kind: "prediction", where: [idempotency_key = key]}`.
   * With a row, compare `input_fingerprint`, then `rows.list {kind:
   * "generation_attempt", where: [generation_id = id, attempt_number = 1]}`.
   * With none, `rows.batch [put prediction, put generation_attempt]` with the
   * initial states TypeScript sets: status `pending`, lifecycle owner
   * `durable`, submission `accepted`, and `next_check_at` one recovery grace
   * period after acceptance. A `conflict` from the batch means a racing
   * accept won the unique index on `(user_id, idempotency_key)`: list again.
   */
  acceptGeneration?: (args: {
    userId: string;
    input: GenerationAcceptInput;
  }) => Promise<GenerationAcceptance>;
  /**
   * Read one generation the user owns. `parameters` is read only with
   * `includeParameters`, since it can embed media.
   *
   * Daemon: `rows.list {kind: "prediction", where: [id = id]}`. The store
   * drops `parameters` unless asked.
   */
  getGeneration?: (args: {
    userId: string;
    id: string;
    includeParameters?: boolean;
  }) => Promise<GenerationRecord | null>;
  /** List owned generation rows newest-first with optional filters and cursor paging. */
  listGenerations?: (args: {
    userId: string;
    status?: string;
    provider?: string;
    capability?: string;
    threadId?: string;
    jobId?: string;
    since?: string;
    limit?: number;
    cursor?: string;
  }) => Promise<{ generations: GenerationRecord[]; next: string | null }>;
  /**
   * Claim a generation's lease for `workerId` until `expiresAt`, and raise
   * its `lease_version`. The claim applies when the lifecycle owner is
   * `durable`, the lease is free or expired at `now`, and the generation is
   * open: its status is `pending`, `accepted`, `submitting`, `submitted`,
   * `submission_unknown`, `recovering`, `running` or `needs_attention`, or it
   * is `completed` or `cancelled` with output or provider work left. Of two
   * workers that race, one gets `conflict`.
   *
   * The claim compares every column its check read, `lease_expires_at`
   * included, so a renewal between the read and the write makes it a
   * `conflict`: a renewal keeps `lease_version` and moves only
   * `lease_expires_at`. A Drizzle store checks and writes in one conditional
   * update.
   *
   * Daemon: read the row, check the rule above, then `rows.patch {kind:
   * "prediction", id, expect: {lifecycle_owner, lease_owner,
   * lease_expires_at, lease_version, status, output_status, provider_status}
   * as read, set: {lease_owner: workerId, lease_expires_at: expiresAt,
   * lease_version: read + 1}}`.
   */
  claimGenerationLease?: (args: {
    userId: string;
    id: string;
    workerId: string;
    now: string;
    expiresAt: string;
  }) => Promise<ConditionalRowWrite<GenerationRecord>>;
  /**
   * Extend the lease this worker holds on a generation.
   *
   * Daemon: `rows.patch {kind: "prediction", id, expect: {lease_owner:
   * workerId, lease_version}, set: {lease_expires_at: expiresAt}}`.
   */
  renewGenerationLease?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    expiresAt: string;
  }) => Promise<ConditionalWrite>;
  /**
   * Bind the provider's request id to a generation, once: the write applies
   * under the lease and only while no request id is bound. It sets
   * submission `submitted` and provider status `queued`.
   *
   * Daemon: `rows.patch {kind: "prediction", id, expect: {lease_owner:
   * workerId, lease_version, provider_request_id: null}, set:
   * {provider_request_id, submission_status: "submitted", provider_status:
   * "queued"}}`.
   */
  bindGenerationRequest?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    providerRequestId: string;
  }) => Promise<ConditionalWrite>;
  /**
   * Set the columns of `set` on a generation under the lease this worker
   * holds.
   *
   * Daemon: `rows.patch {kind: "prediction", id, expect: {lease_owner:
   * workerId, lease_version}, set}`.
   */
  transitionGeneration?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    set: GenerationTransition;
  }) => Promise<ConditionalRowWrite<GenerationRecord>>;
  /**
   * Record on a generation that its destination work is settled, and stop
   * scheduling it. A ready generation holds no lease, so the write is fenced
   * by the projection it replaces: it applies only while
   * `attachment_status` is `pending`, `ready` or `retrying`.
   *
   * Daemon: read the row, check the rule above, then `rows.patch {kind:
   * "prediction", id, expect: {attachment_status} as read, set:
   * {attachment_status: status, next_check_at: null}}`.
   */
  settleGenerationAttachments?: (args: {
    userId: string;
    id: string;
    status: Extract<
      GenerationAttachmentStatus,
      "attached" | "superseded" | "target_deleted"
    >;
  }) => Promise<ConditionalWrite>;
  /**
   * Read one attempt of a generation the user owns.
   *
   * Daemon: `rows.list {kind: "generation_attempt", where: [id = id]}`.
   */
  getGenerationAttempt?: (args: {
    userId: string;
    id: string;
  }) => Promise<GenerationAttemptRecord | null>;
  /**
   * Claim an attempt's lease for `workerId` until `expiresAt`, and raise its
   * `lease_version`. The claim applies when the lease is free or expired at
   * `now`. Of two workers that race, one gets `conflict`.
   *
   * As with {@link claimGenerationLease}, a renewal between the read and the
   * write makes the claim a `conflict`.
   *
   * Daemon: read the row, check the lease, then `rows.patch {kind:
   * "generation_attempt", id, expect: {lease_owner, lease_expires_at,
   * lease_version} as read, set: {lease_owner: workerId, lease_expires_at:
   * expiresAt, lease_version: read + 1, updated_at: now}}`.
   */
  claimAttemptLease?: (args: {
    userId: string;
    id: string;
    workerId: string;
    now: string;
    expiresAt: string;
  }) => Promise<ConditionalRowWrite<GenerationAttemptRecord>>;
  /**
   * Extend the lease this worker holds on an attempt.
   *
   * Daemon: `rows.patch {kind: "generation_attempt", id, expect:
   * {lease_owner: workerId, lease_version}, set: {lease_expires_at,
   * updated_at}}`.
   */
  renewAttemptLease?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    expiresAt: string;
  }) => Promise<ConditionalWrite>;
  /**
   * Bind the provider's request id to an attempt, once, as
   * {@link bindGenerationRequest} binds it to the generation.
   *
   * Daemon: `rows.patch {kind: "generation_attempt", id, expect:
   * {lease_owner: workerId, lease_version, provider_request_id: null}, set:
   * {provider_request_id, submission_status: "submitted", provider_status:
   * "queued", updated_at}}`.
   */
  bindAttemptRequest?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    providerRequestId: string;
  }) => Promise<ConditionalWrite>;
  /**
   * Set the columns of `set` on an attempt under the lease this worker holds.
   *
   * Daemon: `rows.patch {kind: "generation_attempt", id, expect:
   * {lease_owner: workerId, lease_version}, set: {...set, updated_at}}`.
   */
  transitionAttempt?: (args: {
    userId: string;
    id: string;
    workerId: string;
    leaseVersion: number;
    set: GenerationAttemptTransition;
  }) => Promise<ConditionalRowWrite<GenerationAttemptRecord>>;
  /**
   * The `fal_ai` attempts that recovery must check at `now`, oldest check
   * first, at most `limit`. A due attempt meets four conditions:
   * 1. Its submission is `accepted`, `submitting`, `submitted` or
   *    `submission_unknown`.
   * 2. Its provider status is `unknown`, `queued`, `running` or `succeeded`.
   * 3. Its lease is free or expired.
   * 4. Its `next_check_at` is at or before `now`, or unset while the
   *    provider has not finished.
   *
   * `userId` null asks for the attempts of every user the store serves, for
   * a host-wide recovery worker. A store with one owner answers that owner's
   * attempts. Every store filters by owner before it applies `limit`.
   * Each entry names the user who owns its generation, so the worker can
   * make every later call as that user.
   *
   * Daemon: `rows.list {kind: "generation_attempt", where: [provider =
   * "fal_ai", submission_status in [...], provider_status in [...]], order:
   * [next_check_at, created_at]}`, paged. The lease and `next_check_at`
   * conditions need `or` and `<=`, which a filter cannot express, so
   * TypeScript applies them and the limit to the pages.
   */
  listDueGenerationAttempts?: (args: {
    userId: string | null;
    now: string;
    limit: number;
  }) => Promise<DueGenerationAttempt[]>;
  /**
   * Record an output by its identity, before its media is saved. A repeat
   * answers the stored row unchanged. Throws when the attempt does not
   * belong to the generation.
   *
   * Daemon: `rows.list {kind: "generation_output", where: [generation_id,
   * attempt_id, output_key, output_index]}`. With no row, `rows.put` with
   * status `pending`. A `conflict` means a racing record won: list again.
   */
  recordGenerationOutput?: (args: {
    userId: string;
    generationId: string;
    attemptId: string;
    outputKey: string;
    outputIndex?: number;
    outputType?: string;
    providerRef?: string | null;
    rawResult?: Record<string, unknown> | null;
  }) => Promise<GenerationOutputRecord>;
  /**
   * The outputs of one attempt, by index.
   *
   * Daemon: `rows.list {kind: "generation_output", where: [attempt_id =
   * attemptId], order: [output_index]}`.
   */
  listGenerationOutputs?: (args: {
    userId: string;
    attemptId: string;
  }) => Promise<GenerationOutputRecord[]>;
  /**
   * Set an output's state under the attempt lease of `fence`. A `ready`
   * output stays ready: any other status is a `conflict` there. Record a
   * staged daemon import here, as `pending_import` with status `saving`,
   * before calling `assets.import`.
   *
   * Daemon: read the output, check the rule above and that its `attempt_id`
   * is `fence.attemptId`, then `rows.batch [check {kind:
   * "generation_attempt", id: fence.attemptId, expect: {lease_owner,
   * lease_version}}, patch {kind: "generation_output", id, expect: {status}
   * as read, set: {...state, updated_at}}]`.
   */
  saveGenerationOutput?: (args: {
    userId: string;
    id: string;
    state: GenerationOutputState;
    fence: GenerationLeaseFence;
  }) => Promise<ConditionalRowWrite<GenerationOutputRecord>>;
  /**
   * Confirm the import of an output's media: set `asset_id`, mark it
   * `ready` and clear `pending_import`, in one write under the attempt lease.
   * `assetId` must be the asset id of the recorded `pending_import`, when one
   * is recorded. The write applies only while the output still has the
   * status and the pending import the confirm read, so it cannot overwrite a
   * newer pending import or a racing confirm. A `ready` output with this
   * asset answers as written while `fence` still holds the attempt lease, so
   * a replayed or racing confirm of the same asset is harmless and a stale
   * worker gets `conflict`. A `ready` output with another asset is a
   * `conflict`.
   *
   * Daemon: read the output, check the rules above, then `rows.batch [check
   * the attempt lease, patch {kind: "generation_output", id, expect: {status,
   * updated_at} as read, set: {status: "ready", asset_id, storage_key, error:
   * null, pending_import: null, updated_at}}]`. `expect` cannot compare the
   * JSON column `pending_import`, and every write of an output sets
   * `updated_at`. A `ready` output answers `rows.batch [check the attempt
   * lease, check {kind: "generation_output", id, expect: {status: "ready",
   * asset_id}}]`.
   */
  confirmGenerationOutput?: (args: {
    userId: string;
    id: string;
    assetId: string;
    storageKey?: string | null;
    fence: GenerationLeaseFence;
  }) => Promise<ConditionalRowWrite<GenerationOutputRecord>>;
  /**
   * Track the intent to attach an output to a destination, such as
   * `timeline_clip` and the clip id. A repeat answers the stored row
   * unchanged. Throws when the output does not belong to the generation.
   *
   * Daemon: `rows.list {kind: "generation_attachment", where: [generation_id,
   * output_id, target_type, target_id]}`. With no row, `rows.put` with status
   * `pending`. A `conflict` means a racing track won: list again.
   */
  trackGenerationAttachment?: (args: {
    userId: string;
    generationId: string;
    outputId: string;
    targetType: string;
    targetId: string;
    selected?: boolean;
  }) => Promise<GenerationAttachmentRecord>;
  /**
   * Set an attachment's state under the attempt lease of `fence`. The
   * attachment's output must belong to `fence.attemptId`.
   *
   * With `fence` null, the write is the destination's own record of what
   * became of the attachment: the timeline added the take to its clip, or
   * the user applied it. That write holds no lease, and applies to any
   * attachment of a generation the user owns.
   *
   * Daemon: read the attachment and its output, check the link, then
   * `rows.batch [check the attempt lease, patch {kind:
   * "generation_attachment", id, set: {...change, updated_at}}]`. With no
   * fence, read the attachment, then `rows.patch {kind:
   * "generation_attachment", id, set: {...change, updated_at}}`.
   */
  transitionGenerationAttachment?: (args: {
    userId: string;
    id: string;
    change: GenerationAttachmentChange;
    fence: GenerationLeaseFence | null;
  }) => Promise<ConditionalRowWrite<GenerationAttachmentRecord>>;
  /**
   * The attachments of the user's generations to one destination, such as
   * every take of one timeline clip, oldest first.
   *
   * Daemon: `rows.list {kind: "generation_attachment", where: [target_type,
   * target_id], order: [created_at]}`, paged.
   */
  listGenerationAttachments?: (args: {
    userId: string;
    targetType: string;
    targetId: string;
  }) => Promise<GenerationAttachmentRecord[]>;
  /**
   * Record the first attempt of a generation, so its outputs can be
   * recorded: a generation the durable lifecycle does not own has none.
   * A repeat, or a generation accepted with its attempt, answers the stored
   * first attempt unchanged. A new attempt records a call that already ran:
   * submission `submitted`, provider `succeeded` and no check, so recovery
   * never polls it. Throws when the user owns no such generation.
   *
   * Daemon: `rows.list {kind: "generation_attempt", where: [generation_id,
   * attempt_number = 1]}`. With no row, `rows.put` with those states. A
   * `conflict` means a racing record won: list again.
   */
  recordGenerationAttempt?: (args: {
    userId: string;
    generationId: string;
    provider: string;
  }) => Promise<GenerationAttemptRecord>;

  // ── Assets from a file or a stream (sidecar.md 3.4) ──────────────────────

  /**
   * Create an asset from a file on this host, without reading it into
   * memory. The file is copied, and the caller keeps it.
   *
   * Daemon: `assets.stage {name, contentType, projectId}`, a copy of the file
   * to the staged `path`, then `assets.import {handle, parentId, metadata,
   * workflowId, jobId}`.
   */
  createAssetFromFile?: (args: AssetFromFileParams) => Promise<AssetInfoEntry>;
  /**
   * Create an asset from a stream of bytes, without holding the whole file
   * in memory.
   *
   * Daemon: `assets.stage {name, contentType, projectId}`, the stream written
   * to the staged `path`, `onStaged({handle, assetId})`, then `assets.import
   * {handle, parentId, metadata, workflowId, jobId}`. A Drizzle store writes
   * the stream to a scratch file and stores that file, and calls no
   * `onStaged`.
   */
  createAssetFromStream?: (
    args: AssetFromStreamParams
  ) => Promise<AssetInfoEntry>;
  /**
   * Publish a staged import again by its recorded handle. The daemon answers
   * the committed asset with `replayed: true` when the first import
   * committed and its reply was lost. `not_found` means the handle was never
   * published and its staged file is gone: fetch, stage and record a new
   * handle.
   *
   * Pass the placement and provenance the first import passed, so the
   * replayed asset lands in the same folder with the same origin.
   *
   * Daemon: `assets.import {handle, parentId, metadata, workflowId, jobId}`.
   * The import has no node field, so `nodeId` stays out. A Drizzle store
   * keeps no staged handles and always answers `not_found`.
   */
  importStagedAsset?: (
    args: { userId: string; handle: string } & StagedAssetPlacement
  ) => Promise<StagedAssetImportResult>;

  // ── Timeline attachment (sidecar.md 3.4) ─────────────────────────────────

  /**
   * Read a timeline document with the revision that
   * {@link saveTimelineDocument} compares against.
   *
   * Daemon: `documents.load {kind: "timeline", id}`. The payload is the
   * document, `result.revision.updatedAt` the revision.
   */
  loadTimelineDocument?: (args: {
    userId: string;
    id: string;
  }) => Promise<TimelineDocumentRevision | null>;
  /**
   * Replace a timeline document only while its stored revision is still
   * `baseUpdatedAt`, as a recovered take is saved against the timeline read.
   * `conflict`: another save landed first, so read again and retry.
   * `not_found`: the timeline is gone. `ops` reach an open editor with the
   * change, so it merges the take into its draft.
   *
   * Daemon: `documents.save {kind: "timeline", id, mutationId, base:
   * {updatedAt: baseUpdatedAt}}` with the payload `{document}`. The daemon
   * takes no ops, so its one `updated` event carries none.
   */
  saveTimelineDocument?: (args: {
    userId: string;
    id: string;
    baseUpdatedAt: string;
    document: TimelineDocument;
    ops?: readonly DocumentChangeOp[];
  }) => Promise<TimelineSaveResult>;

  // ── Keys (sidecar.md 3.4) ────────────────────────────────────────────────

  /**
   * The user's value of a provider key such as `FAL_API_KEY`, as provider
   * construction resolves it, or null when there is none. The Drizzle store
   * applies the server's rules, which include the environment where the
   * deployment allows it.
   *
   * Daemon: `secrets.get {name: key}`, which answers `{value}` from the
   * stored row alone.
   */
  getSecret?: (args: { userId: string; key: string }) => Promise<string | null>;

  // ── Ledger rows and the generation commands (sidecar.md 4.1, step T5) ─────
  //
  // The rows of a generation that the durable lifecycle does not own, and the
  // reads of the `lookup_generations` and `cancel_generation` commands. Each
  // maps onto the generic row operations of the `prediction` kind.

  /**
   * Record a generation row the durable lifecycle does not own, with
   * lifecycle owner `legacy`. `conflict` when a row with `row.id` exists.
   *
   * Daemon: `rows.put {kind: "prediction", row}` with `user_id`, `created_at`
   * and `lifecycle_owner: "legacy"` set by TypeScript.
   */
  createGenerationRecord?: (args: {
    userId: string;
    row: GenerationRecordCreate;
  }) => Promise<ConditionalRowWrite<GenerationRecord>>;
  /**
   * Set the columns of `set` on a generation the user owns, only while every
   * column of `expect` has the given value. A ledger row closes, links its
   * assets and records its reconciled cost this way. The lease and durable
   * state columns change only through the lease methods.
   *
   * Daemon: `rows.patch {kind: "prediction", id, expect, set}` after a read
   * that checks the owner.
   */
  updateGenerationRecord?: (args: {
    userId: string;
    id: string;
    set: GenerationRecordUpdate;
    expect?: GenerationRecordExpect;
  }) => Promise<ConditionalRowWrite<GenerationRecord>>;
  /**
   * The user's generations that the RPC request ids opened, newest first. At
   * most 200 distinct ids are read. `parameters` is read only with
   * `includeParameters`.
   *
   * Daemon: `rows.list {kind: "prediction", where: [request_id in ids],
   * order: [created_at desc]}`.
   */
  listGenerationsByRequestIds?: (args: {
    userId: string;
    requestIds: readonly string[];
    includeParameters?: boolean;
  }) => Promise<GenerationRecord[]>;
  /**
   * Record that the user asked to cancel a durable generation, at `now`. It
   * applies while the lifecycle owner is `durable` and the status is
   * `pending`, `accepted`, `submitting`, `submitted`, `submission_unknown`,
   * `recovering` or `running`. The recovery worker reads the request and
   * cancels the bound provider request.
   *
   * Daemon: read the row, check the rule above, then `rows.patch {kind:
   * "prediction", id, expect: {status} as read, set: {cancel_requested_at:
   * now}}`.
   */
  requestGenerationCancellation?: (args: {
    userId: string;
    id: string;
    now: string;
  }) => Promise<ConditionalWrite>;
  /**
   * Settled rows whose provider charge can still be looked up: a provider
   * request id, no `reconciled_at`, fewer than `maxAttempts` reconcile
   * attempts, and status `completed`, `failed`, `cancelled` or
   * `interrupted`. Oldest first, at most `limit`. `userId` null asks for the
   * rows of every user the store serves.
   *
   * Daemon: `rows.list {kind: "prediction", where: [reconciled_at is null,
   * status in [...], reconcile_attempts < maxAttempts], order: [created_at]}`,
   * paged. TypeScript drops the rows with no provider request id.
   */
  listGenerationsToReconcile?: (args: {
    userId: string | null;
    maxAttempts: number;
    limit: number;
  }) => Promise<GenerationRecord[]>;
  /**
   * Rows with status `running` that the durable lifecycle does not own and
   * that started before `startedBefore`: the open rows of a process that
   * exited. At most `limit`. `userId` null asks for every user's rows.
   *
   * Daemon: `rows.list {kind: "prediction", where: [status = "running",
   * started_at < startedBefore]}`. TypeScript drops the durable rows.
   */
  listInterruptedGenerations?: (args: {
    userId: string | null;
    startedBefore: string;
    limit: number;
  }) => Promise<GenerationRecord[]>;

  // ── Assets the direct generation handlers read (sidecar.md 4.1, step T5) ──

  /**
   * Read one owned asset's bytes whole, for a provider input such as the
   * source video of an edit. Null when the asset is missing, not owned or has
   * no bytes.
   *
   * Daemon: `rows.get {kind: "asset", id}` for the row, then a read of the
   * asset's local file, which the host resolves: the daemon serves no file
   * path of an asset.
   */
  readAssetBytes?: (args: {
    userId: string;
    id: string;
  }) => Promise<AssetBytesEntry | null>;
  /**
   * Delete an owned asset with its file and thumbnail, as a request that
   * stored it and then failed discards it. False when missing or foreign.
   *
   * Daemon: no wire method yet. A daemon store leaves it unset, and the
   * handler keeps the asset.
   */
  deleteAsset?: (args: { userId: string; id: string }) => Promise<boolean>;

  // ── Chat turns (sidecar.md section 5, step T8) ────────────────────────────
  //
  // The storage of a chat turn that the thread, message and project methods
  // above do not cover. The turn reads its history with `getMessages` and
  // creates its thread with `getThread` and `createThread`. A store that
  // leaves one of these methods unset loses only the feature that needs it:
  // the turn states that in its log and runs on.

  /**
   * The project whose agent thread `threadId` is: the thread's own project,
   * or, for a thread in the loose bucket, the project whose `thread_id`
   * names it. Null when there is none or the project is deleted.
   *
   * Daemon: `rows.get {kind: "thread", id}`. A project id other than
   * `personal:<owner>` is read with `rows.get {kind: "project", id}`, which
   * answers no deleted project. The daemon answers a loose thread with the
   * Personal id, so for one the store lists `rows.list {kind: "project",
   * query: {archived}}` with `archived` false and true, and takes the project
   * whose `thread_id` is the thread, or answers null. That list holds the 100
   * newest projects of each kind. A thread stored in Personal also answers
   * null, where the Drizzle store answers the Personal project.
   */
  getThreadProject?: (args: {
    userId: string;
    threadId: string;
  }) => Promise<ProjectRow | null>;
  /**
   * Whether the user owns a live project with this id. The Personal project,
   * `personal:<userId>`, is always owned: a store creates it on its first
   * write.
   *
   * Daemon: `personal:<owner>` is owned with no request. Any other id is
   * `rows.get {kind: "project", id}`, which answers no deleted project.
   */
  ownsProject?: (args: { userId: string; projectId: string }) => Promise<boolean>;
  /**
   * Append a message with every column a chat turn keeps. The thread must be
   * the user's. The answer is the stored row.
   *
   * Daemon: `messages.create` with the payload `{id, thread_id, role, name,
   * content, tool_calls, tool_call_id, workflow_id, provider, model}`. The
   * daemon keeps `id` on the same rule and sets `created_at` after the last
   * message of the thread. It stores none of the other columns (gap C8), so
   * the answer holds them null. A message whose `execution_event_type` is set
   * is refused: stored without it, the row would read as a message the user
   * typed. A compaction record goes through `createCompactionRecord`.
   */
  createChatMessage?: (args: {
    userId: string;
    message: ChatMessageCreate;
  }) => Promise<ChatMessageRecord>;
  /**
   * Append a compaction record to a thread the user owns: a user message
   * whose `execution_event_type` is `"compaction"` and whose content
   * summarizes the thread up to a cut. History assembly starts at the newest
   * record, so a store that cannot mark the row must not write it.
   *
   * Daemon: no wire method yet (gap C8). `messages.create` stores neither
   * `execution_event_type` nor `tools`, and picks its own `created_at`. A
   * daemon store leaves it unset, and the turn sends the thread in full.
   */
  createCompactionRecord?: (args: {
    userId: string;
    threadId: string;
    content: string;
    /** The protected tools that the summarized rows used, or null. */
    tools: string[] | null;
    /** A time before the first kept row. Unset, the record is the newest row. */
    createdAt?: string;
    /** ID of the last message summarized by this compaction record. */
    summarizedThroughId?: string;
  }) => Promise<ChatMessageRecord>;
  /**
   * Store the turn-scoped blocks of an owned user message, or clear them with
   * null. False when the message is missing or not the user's.
   *
   * Daemon: no wire method yet (`messages.update`, gap C8). A daemon store
   * leaves it unset, and the next turn sends the blocks again.
   */
  setMessageTurnContext?: (args: {
    userId: string;
    id: string;
    turnContext: ChatTurnContextSection[] | null;
  }) => Promise<boolean>;
  /**
   * Whether a message of the user's thread names one of `toolNames`: as its
   * `name`, as the `name` or `function.name` of a tool call, or in the
   * `tools` of a compaction record. The turn suppresses trace content for a
   * thread that used a tool with protected content.
   *
   * Daemon: `rows.list {kind: "message", query: {thread_id, limit, cursor}}`,
   * paged, with the check in TypeScript. That list leaves out the archived
   * branch rows, which the Drizzle store also reads.
   */
  threadUsesTools?: (args: {
    userId: string;
    threadId: string;
    toolNames: readonly string[];
  }) => Promise<boolean>;
  /**
   * The user's memories, newest first, at most `limit`, optionally narrowed
   * by `threadId` or `kind`.
   *
   * Daemon: `sql.query` on `nodetool_memories` when `sql.v1` is advertised.
   */
  listMemories?: (args: {
    userId: string;
    limit: number;
    threadId?: string;
    kind?: string;
  }) => Promise<MemoryRecord[]>;
  /** Read one memory owned by the user, or null when missing. */
  getMemory?: (args: {
    userId: string;
    id: string;
  }) => Promise<MemoryRecord | null>;
  /** Record a durable memory owned by the user. */
  createMemory?: (args: {
    userId: string;
    threadId?: string;
    kind: string;
    title: string;
    content: string;
    resources?: MemoryResourceRecord[] | null;
  }) => Promise<MemoryRecord>;
  /** Update an owned memory; null when missing or not owned. */
  updateMemory?: (args: {
    userId: string;
    id: string;
    kind?: string;
    title?: string;
    content?: string;
    resources?: MemoryResourceRecord[] | null;
  }) => Promise<MemoryRecord | null>;
  /** Delete an owned memory. Returns false when missing or not owned. */
  deleteMemory?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /** Search the user's memories by text query, optionally filtered by `threadId` or `kind`. */
  searchMemories?: (args: {
    userId: string;
    query: string;
    threadId?: string;
    kind?: string;
    limit?: number;
  }) => Promise<MemoryRecord[]>;
  /**
   * The skills the user saved, the most recently changed first, at most
   * `limit` (100 when unset).
   *
   * Daemon: `sql.query` on `skills` when `sql.v1` is advertised.
   */
  listSkills?: (args: { userId: string; limit?: number }) => Promise<SkillRecord[]>;
  /** Load one owned skill by name, or null when missing. */
  getSkillByName?: (args: {
    userId: string;
    name: string;
  }) => Promise<SkillRecord | null>;
  /** Save a new skill owned by the user. */
  createSkill?: (args: {
    userId: string;
    name: string;
    description: string;
    content: string;
  }) => Promise<SkillRecord>;
  /** Update an owned skill; null when missing or not owned. */
  updateSkill?: (args: {
    userId: string;
    id: string;
    name?: string;
    description?: string;
    content?: string;
  }) => Promise<SkillRecord | null>;
  /** Delete an owned skill. Returns false when missing or not owned. */
  deleteSkill?: (args: {
    userId: string;
    id: string;
  }) => Promise<boolean>;
  /**
   * The newest generations of a thread the user owns, at most `limit`, with
   * whether older ones exist.
   *
   * Daemon: `rows.list {kind: "prediction", where: [thread_id = threadId],
   * order: [created_at desc], limit: limit + 1}`.
   */
  listThreadGenerations?: (args: {
    userId: string;
    threadId: string;
    limit: number;
  }) => Promise<{ generations: ThreadGenerationRecord[]; hasMore: boolean }>;
  /**
   * A workflow the user may run: one the user owns, a public one, or one
   * shared with the user. Null when there is none.
   *
   * Daemon: `rows.get {kind: "workflow", id}`. The daemon serves its owner's
   * rows only.
   */
  getRunnableWorkflow?: (args: {
    userId: string;
    id: string;
  }) => Promise<RunnableWorkflow | null>;
  /**
   * Create the job row of a workflow run.
   *
   * Daemon: no wire method yet (gap C3). A daemon store leaves it unset, and
   * the run keeps no history row.
   */
  createJob?: (args: { userId: string; job: JobCreate }) => Promise<void>;
  /**
   * Set the columns of `set` on an owned job, unless its status is one of
   * `unlessStatus`, which is a `conflict`. TypeScript picks every status
   * (rule R7).
   *
   * Daemon: no wire method yet (gap C3). A daemon store leaves it unset.
   */
  updateJob?: (args: {
    userId: string;
    id: string;
    set: JobUpdate;
    unlessStatus?: readonly string[];
  }) => Promise<ConditionalWrite>;
  /**
   * Register a run on its trace before it executes. The app run, job or
   * message that the run executes must exist and be the user's. A run that
   * is registered for the same source answers its record. A workflow run of
   * an inline graph names its workflow as a parent only when the workflow
   * row exists.
   *
   * Daemon: no run trace rows yet (gap C10). A daemon store leaves it unset,
   * and the run keeps no trace.
   */
  registerRunTrace?: (args: {
    userId: string;
    run: RunTraceRegistrationInput;
  }) => Promise<RunTraceRegistration>;
  /**
   * The user's run trace record of a run, or null when there is none.
   *
   * Daemon: no run trace rows yet (gap C10). A daemon store leaves it unset.
   */
  getRunTrace?: (args: {
    userId: string;
    runId: string;
  }) => Promise<RunTraceRegistration | null>;
  /**
   * Record the root span of a run that the user owns.
   *
   * Daemon: no run trace rows yet (gap C10). A daemon store leaves it unset.
   */
  setRunTraceRoot?: (args: {
    userId: string;
    runId: string;
    spanId: string;
  }) => Promise<void>;
  /**
   * Record the stored rows that a run copied content from, such as the
   * messages of its thread, on the run's trace.
   *
   * Daemon: no run trace rows yet (gap C10). A daemon store leaves it unset.
   */
  registerRunTraceParents?: (args: {
    userId: string;
    runId: string;
    parents: readonly RunTraceParent[];
  }) => Promise<void>;
  /**
   * Record how a run ended on its trace. A trace that already ended keeps
   * its status.
   *
   * Daemon: no run trace rows yet (gap C10). A daemon store leaves it unset.
   */
  settleRunTrace?: (args: {
    userId: string;
    runId: string;
    outcome: RunTraceOutcome;
  }) => Promise<void>;

  // ── The checks of a chat turn (sidecar.md section 5) ─────────────────────
  //
  // What a turn reads before it spends or runs a tool: credits, spend limits,
  // permissions, saved tool rules and the secrets of external MCP servers.
  // A store that leaves a spend method unset and is not local refuses the
  // spend: a missing method never means no limit.

  /**
   * True when the store serves one local user, its owner, as the daemon
   * store does. The owner is the admin of the store, holds every
   * permission, and spends with no credit balance and no spend limit.
   *
   * Daemon: set to true. No request.
   */
  isLocal?: boolean;
  /**
   * Whether the user's credit balance covers `estimatedUsd` of spend through
   * the managed provider on `models`, each of which the operator must
   * allow. `estimatedUsd` is finite and not negative.
   *
   * Daemon: none. A local store keeps no credit balance and sets `isLocal`.
   */
  checkCredits?: (args: {
    userId: string;
    estimatedUsd: number;
    models: readonly string[];
  }) => Promise<CreditCheck>;
  /**
   * The permission flags that cover spending, as an admin set them for the
   * user. An admin holds every flag.
   *
   * Daemon: none. The owner of a local store holds every flag.
   */
  getSpendPermissions?: (args: { userId: string }) => Promise<SpendPermissions>;
  /**
   * The spend limits in force for the user: the user's own, else the
   * server's default. Null when nothing limits the user.
   *
   * Daemon: none. A local store has no spend limit.
   */
  getSpendQuota?: (args: { userId: string }) => Promise<SpendQuota | null>;
  /**
   * What the user spent on the server's keys since the start of the UTC
   * `period` that holds `now`: the tokens of language-model calls and the
   * USD of media generations. Spend on a key the user saved does not count.
   *
   * Daemon: none. A local store has no spend limit.
   */
  getSpendUsage?: (args: {
    userId: string;
    period: SpendQuota["period"];
    now: Date;
  }) => Promise<SpendUsage>;
  /**
   * Whose key pays for a call to `provider`: "user" for a key the user
   * saved, "server" otherwise. Null when the store cannot tell.
   *
   * Daemon: none. A local store has no spend limit.
   */
  getProviderKeySource?: (args: {
    userId: string;
    provider: string;
  }) => Promise<"user" | "server" | null>;
  /**
   * Whether the user is an admin of the server.
   *
   * Daemon: none. The owner of a local store is its admin.
   */
  isAdmin?: (args: { userId: string }) => Promise<boolean>;
  /**
   * The tool rule keys that the user set to "Always allow", sorted.
   *
   * Daemon: `settings.toolRules` with the payload `{}`, which answers the
   * payload `{alwaysAllow}`.
   */
  listToolRules?: (args: { userId: string }) => Promise<string[]>;
  /**
   * Set one tool rule of the user, and answer the sorted "Always allow"
   * keys after the write. Writing "ask" for a key that has no rule writes
   * nothing.
   *
   * Daemon: `settings.setToolRule` with the payload `{name, rule}`, which
   * answers the payload `{alwaysAllow}`.
   */
  setToolRule?: (args: {
    userId: string;
    name: string;
    rule: "always_allow" | "ask";
  }) => Promise<string[]>;
  /**
   * The value that the user stored under the secret `key`, or null when
   * there is none or it does not decrypt. Never the environment: a
   * reference in the configuration of an external MCP server resolves to
   * the user's own secrets only.
   *
   * Daemon: `secrets.get {name: key}`, which answers `{value}`. The error
   * codes `not_found` and `corrupt` answer null.
   */
  getStoredSecret?: (args: { userId: string; key: string }) => Promise<string | null>;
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
  lora?: Entity["lora"] | null;
  palette?: Entity["palette"] | null;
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
 * interface. `isLocal` is a flag and takes none.
 */
export type ModelInterfaceArgs<K extends keyof ProcessingContextModelInterfaces> =
  Omit<
    Parameters<
      Extract<NonNullable<ProcessingContextModelInterfaces[K]>, (args: never) => unknown>
    >[0],
    "userId"
  >;
