/**
 * @nodetool-ai/protocol – Message Types
 *
 * TypeScript equivalents of the Python message types defined in:
 *   src/nodetool/workflows/types.py
 *   src/nodetool/types/job.py
 *   src/nodetool/metadata/types.py (Chunk)
 *   src/nodetool/types/prediction.py
 *
 * Every message is discriminated by a literal `type` field so that
 * consumers can switch on `msg.type` for exhaustive handling.
 *
 * Zod is the source of truth: every `ProcessingMessage` variant (and the
 * types it embeds) is defined as a Zod schema first, with its TypeScript
 * type derived via `z.infer`. Where Zod's inference can't reproduce a
 * shape exactly — index signatures, `unknown` fields whose optionality
 * must stay exact — the TypeScript interface is still hand-written and
 * exported as before, and the schema is annotated `z.ZodType<ThatType>`
 * so the two never drift silently.
 *
 * `processingMessageSchema` (a `z.discriminatedUnion` on `type`) is the
 * single runtime validator for the whole union; `packages/protocol`'s
 * build emits it as JSON Schema to `dist/processing-messages.schema.json`
 * (see `scripts/generate-processing-messages-schema.ts`) for non-TS
 * consumers (the Python worker, external SDKs) to validate against.
 */

import { z } from "zod";
import type { MusicGenerationRecord } from "./api-schemas/timeline.js";
import { missingRuntimeDetailsSchema } from "./missing-runtime-package.js";
import { missingPackDetailsSchema } from "./missing-pack.js";
import { isRecord, isString } from "./predicates.js";
import {
  supervisorDecisionSchema,
  supervisorEscalationSchema
} from "./supervisor.js";
import {
  clientToolManifestMessageInSchema,
  pingMessageInSchema,
  pongMessageOutSchema,
  rendererRegisteredMessageOutSchema,
  rendererToolCallMessageOutSchema,
  rendererToolResultMessageInSchema,
  resourceChangeMessageOutSchema,
  rpcErrorPayloadOutSchema,
  rpcResponseMessageOutSchema,
  systemStatsMessageOutSchema,
  toolResultMessageInSchema,
  type GenerateMediaRequest,
  type UnifiedCommandType
} from "./ws-commands.js";

export type { GenerateMediaRequest, UnifiedCommandType };

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export enum TaskUpdateEvent {
  TaskPlanned = "task_planned",
  TaskRemoved = "task_removed",
  TaskCreated = "task_created",
  StepStarted = "step_started",
  EnteredConclusionStage = "entered_conclusion_stage",
  StepCompleted = "step_completed",
  StepFailed = "step_failed",
  TaskCompleted = "task_completed",
  TaskFailed = "task_failed"
}

/** Zod schema for {@link TaskUpdateEvent}. */
export const taskUpdateEventSchema = z.enum(TaskUpdateEvent);

export const severitySchema = z.enum(["info", "warning", "error"]);
export type Severity = z.infer<typeof severitySchema>;

export const contentTypeSchema = z.enum([
  "text",
  "audio",
  "image",
  "video",
  "document",
  "tool_call",
  "agent_status"
]);
export type ContentType = z.infer<typeof contentTypeSchema>;

export type EdgeType = "data" | "control";

export type JobStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "error";

export type NodeStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "error";

export type EdgeStatus = "active" | "completed";

// ---------------------------------------------------------------------------
// Lightweight embedded types
// ---------------------------------------------------------------------------

/**
 * Minimal Task / Step references used by TaskUpdate and StepResult.
 * Full definitions live in the agent layer; here we keep only the
 * shape needed to transport messages. The known fields match the
 * Task / Step interfaces in api-types but are all optional because
 * the wire format varies between events.
 */
export interface TaskRef {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  instructions?: string;
  status?: string;
  steps?: StepRef[];
  result?: unknown;
  error?: string | null;
  [key: string]: unknown;
}

export interface StepRef {
  id?: string;
  name?: string;
  instructions?: string;
  status?: string;
  tool?: string | null;
  result?: unknown;
  error?: string | null;
  completed?: boolean;
  start_time?: number;
  [key: string]: unknown;
}

// `TaskRef`/`StepRef` are mutually recursive and carry an index signature
// (`[key: string]: unknown`) on top of explicit optional fields — a shape
// `z.infer` cannot reproduce exactly (Zod's `.catchall()` would also widen
// the explicit fields' key type). The interfaces above remain the source
// of truth for the TS types; these schemas are hand-annotated to them and
// validate the same shape at runtime. `z.lazy` breaks the recursive cycle.
export const stepRefSchema: z.ZodType<StepRef> = z.lazy(() =>
  z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      instructions: z.string().optional(),
      status: z.string().optional(),
      tool: z.string().nullable().optional(),
      result: z.unknown().optional(),
      error: z.string().nullable().optional(),
      completed: z.boolean().optional(),
      start_time: z.number().optional()
    })
    .catchall(z.unknown())
);

export const taskRefSchema: z.ZodType<TaskRef> = z.lazy(() =>
  z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      instructions: z.string().optional(),
      status: z.string().optional(),
      steps: z.array(stepRefSchema).optional(),
      result: z.unknown().optional(),
      error: z.string().nullable().optional()
    })
    .catchall(z.unknown())
);

// ---------------------------------------------------------------------------
// Server → Client messages
// ---------------------------------------------------------------------------

export const validationIssueSchema = z.object({
  node_id: z.string(),
  node_type: z.string().nullable().optional(),
  property: z.string(),
  message: z.string()
});
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

export const jobUpdateSchema = z.object({
  type: z.literal("job_update"),
  status: z.string(),
  job_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  traceback: z.string().nullable().optional(),
  duration: z.number().nullable().optional(),
  /**
   * 1-based position in the server's pending-run queue. Present when
   * `status === "queued"` because the client already has
   * `MAX_CONCURRENT_JOBS` runs in flight. The run starts automatically
   * (a `running` update follows) once an earlier run finishes.
   */
  queue_position: z.number().nullable().optional(),
  /**
   * Per-property issues from pre-flight graph validation. Present when
   * `status === "failed"` and the failure was caused by a validation error
   * (not a runtime exception). Frontend uses this to highlight specific
   * fields on the offending nodes instead of showing a node-level banner.
   */
  validation_issues: z.array(validationIssueSchema).nullable().optional(),
  /**
   * Machine-readable reason for a `failed` status, when one exists. Set to
   * `BUDGET_EXCEEDED` when an app's spend budget refused the run — a websocket
   * client has no other way to tell that apart from a node crash, since both
   * arrive as `failed` with prose in `error`. Absent for ordinary failures.
   */
  error_code: z.string().nullable().optional(),
  missing_pack: missingPackDetailsSchema.nullable().optional()
});
export type JobUpdate = z.infer<typeof jobUpdateSchema>;

/**
 * Media generation tracking (docs/media-generation-tracking-design.md).
 *
 * A generation is one provider call that produces media, tracked as a row
 * from before the call to its terminal state. These schemas travel on the
 * `prediction` message and into the ledger row.
 */
export const generationSurfaceSchema = z.enum([
  "workflow",
  "capability",
  "chat",
  "rpc",
  "cli"
]);
export type GenerationSurface = z.infer<typeof generationSurfaceSchema>;

/**
 * Public generation status derived from the durable lifecycle dimensions.
 * `interrupted` remains readable for rows written by the legacy startup sweep.
 */
export const generationStatusSchema = z.enum([
  "pending",
  "running",
  "recovering",
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);
export type GenerationStatus = z.infer<typeof generationStatusSchema>;

export const generationSubmissionStatusSchema = z.enum([
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown"
]);
export type GenerationSubmissionStatus = z.infer<
  typeof generationSubmissionStatusSchema
>;

export const generationProviderStatusSchema = z.enum([
  "unknown",
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled"
]);
export type GenerationProviderStatus = z.infer<
  typeof generationProviderStatusSchema
>;

export const generationOutputStatusSchema = z.enum([
  "pending",
  "saving",
  "ready",
  "retrying",
  "unavailable"
]);
export type GenerationOutputStatus = z.infer<
  typeof generationOutputStatusSchema
>;

export const generationAttachmentStatusSchema = z.enum([
  "pending",
  "attached",
  "superseded",
  "target_deleted",
  "retrying"
]);
export type GenerationAttachmentStatus = z.infer<
  typeof generationAttachmentStatusSchema
>;

/** Who asked for the generation; every field the row carries back. */
export const generationOriginSchema = z.object({
  surface: generationSurfaceSchema,
  thread_id: z.string().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  /**
   * The RPC request the client correlates the reply on, for the `rpc` surface.
   *
   * A `generate_media` reply is an `rpc_response` carrying no `job_id` and no
   * `thread_id`, so it is written to the socket that asked and dropped if that
   * socket has gone — a browser reload loses it. Naming the request id here
   * puts it on the row beside the outcome, so a client that reconnects can ask
   * what became of the request it persisted instead of re-subscribing to an id
   * whose reply was already delivered to a dead socket.
   */
  request_id: z.string().nullable().optional()
});
export type GenerationOrigin = z.infer<typeof generationOriginSchema>;

/**
 * What the provider said about the call: its own request id, and its own
 * charge when it states one. A stated charge wins over the catalog estimate.
 */
export const generationReceiptSchema = z.object({
  provider_request_id: z.string().nullable().optional(),
  cost: z
    .object({
      amount: z.number(),
      currency: z.string().nullable().optional(),
      billing_unit: z.string().nullable().optional(),
      quantity: z.number().nullable().optional(),
      unit_price: z.number().nullable().optional()
    })
    .nullable()
    .optional()
});
export type GenerationReceipt = z.infer<typeof generationReceiptSchema>;

export const providerCostSchema = z.object({
  provider: z.string(),
  amount: z.number(),
  unit: z.string(),
  /** Provider model / endpoint the charge applies to (e.g. a FAL endpoint id). */
  model: z.string().nullable().optional(),
  /** Billing unit the provider prices by (e.g. "megapixels", "seconds", "images"). */
  billing_unit: z.string().nullable().optional(),
  /** Number of billing units consumed. */
  quantity: z.number().nullable().optional(),
  /** Price per billing unit, in `unit`/currency terms. */
  unit_price: z.number().nullable().optional(),
  /** ISO 4217 currency of `amount`/`unit_price` (e.g. "USD"). */
  currency: z.string().nullable().optional(),
  /**
   * Token counts behind a token-billed charge. A model call reports these so
   * the ledger row is auditable the same way a chat turn's row is; a
   * per-output generation (FAL, kie) leaves them unset.
   */
  input_tokens: z.number().nullable().optional(),
  output_tokens: z.number().nullable().optional(),
  cached_tokens: z.number().nullable().optional(),
  /**
   * Provider-side request identifier (e.g. a FAL queue request id). Lets the
   * runner reconcile the initial estimate against the provider's actual billed
   * cost after the fact. `amount` is an estimate until reconciled.
   */
  provider_request_id: z.string().nullable().optional()
});
export type ProviderCost = z.infer<typeof providerCostSchema>;

/**
 * Machine-readable companion to `node_update.error`. Lets a surface act on a
 * failure — reopen provider onboarding on the offending key, say — without
 * matching the prose the provider layer wrote.
 */
export const nodeErrorDetailSchema = z.object({
  /**
   * `provider_auth`: the provider refused the credential (401/403).
   * `missing_runtime_package`: an optional package is not installed.
   * `missing_pack`: a node pack needed by this invocation is not installed.
   */
  code: z.string(),
  /** Runtime package to install, for `missing_runtime_package`. */
  runtime_package: z.string().nullable().optional(),
  missing_runtime: missingRuntimeDetailsSchema.nullable().optional(),
  missing_pack: missingPackDetailsSchema.nullable().optional(),
  /** Provider id as the runtime knows it (e.g. `openai`). */
  provider: z.string().nullable().optional(),
  /** Secret key holding that provider's credential (e.g. `OPENAI_API_KEY`). */
  secret_key: z.string().nullable().optional()
});
export type NodeErrorDetail = z.infer<typeof nodeErrorDetailSchema>;

export const nodeUpdateSchema = z.object({
  type: z.literal("node_update"),
  node_id: z.string(),
  node_name: z.string(),
  node_type: z.string(),
  status: z.string(),
  error: z.string().nullable().optional(),
  /** Structured cause behind `error`, when the failure has one. */
  error_detail: nodeErrorDetailSchema.nullable().optional(),
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  /** Actual provider charge for the last completed run (when reported by the node). */
  provider_cost: providerCostSchema.nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  /**
   * Run identity. Stamped downstream by the relay (the unified websocket runner
   * and the browser runner), not by the kernel actor, so it is optional on the
   * wire. Consumers that can see more than one run at a time — mini apps, a
   * second tab, the editor running the same workflow — key off this to keep
   * runs from contaminating each other.
   */
  job_id: z.string().nullable().optional()
});
export type NodeUpdate = z.infer<typeof nodeUpdateSchema>;

/**
 * A generator committed one complete artifact (one `process()` result, or one
 * `genProcess` stream-end). Authoritative variant carrier — never suppressed.
 *
 * The kernel actor emits a BARE event: `node_id`, `node_name`, `node_type`,
 * `outputs`. `job_id` and `index` are stamped DOWNSTREAM by the relay (the
 * unified websocket runner / browser runner), so both are optional on the wire
 * — see the generation-events RFC §4.2 / §5 / Decision 8.
 */
export const generationCompleteSchema = z.object({
  type: z.literal("generation_complete"),
  node_id: z.string(),
  node_name: z.string(),
  node_type: z.string(),
  /**
   * k-th committed generation of this node in this run. Stamped downstream by
   * the relay (DB ordering on the server, arrival order in the browser), absent
   * on the bare actor emit.
   */
  index: z.number().optional(),
  /** The complete result dict for this artifact (same shape as a process() return). */
  outputs: z.record(z.string(), z.unknown()),
  /**
   * Scalar input properties resolved for this run — declared props, user-typed
   * dynamic props, and edge inputs, filtered to strings/numbers/booleans. The
   * actor stamps these so the relay can persist generation params (notably the
   * `prompt` that produced an image) into auto-saved asset metadata. Absent when
   * the node has no scalar inputs.
   */
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  /** Stamped downstream by the runner relay, NOT by the actor. */
  job_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional()
});
export type GenerationComplete = z.infer<typeof generationCompleteSchema>;

export const nodeProgressSchema = z.object({
  type: z.literal("node_progress"),
  node_id: z.string(),
  progress: z.number(),
  total: z.number(),
  chunk: z.string().optional(),
  workflow_id: z.string().nullable().optional(),
  /** Run identity, stamped downstream by the relay. See {@link NodeUpdate.job_id}. */
  job_id: z.string().nullable().optional()
});
export type NodeProgress = z.infer<typeof nodeProgressSchema>;

export const edgeUpdateSchema = z.object({
  type: z.literal("edge_update"),
  // Both ids are stamped by the unified websocket runner if absent. The kernel
  // emits `job_id` (the run id); `workflow_id` is backfilled from the active
  // run. Edge animations are scoped per run, so consumers key off `job_id`.
  workflow_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  edge_id: z.string(),
  status: z.string(),
  counter: z.number().nullable().optional()
});
export type EdgeUpdate = z.infer<typeof edgeUpdateSchema>;

export const outputUpdateSchema = z.object({
  type: z.literal("output_update"),
  node_id: z.string(),
  node_name: z.string(),
  output_name: z.string(),
  value: z.unknown(),
  output_type: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  /**
   * NEW. "append" = `value` is a chunk to concatenate onto the live display
   * buffer; "replace" = `value` is a whole snapshot that overwrites it. Absent
   * ⇒ treated as "append" (today's behavior) for back-compat.
   */
  disposition: z.enum(["append", "replace"]).optional(),
  /** NEW (optional). Marks the final chunk of an append stream. */
  done: z.boolean().optional(),
  workflow_id: z.string().nullable().optional(),
  /** Run identity, stamped downstream by the relay. See {@link NodeUpdate.job_id}. */
  job_id: z.string().nullable().optional()
});
export type OutputUpdate = z.infer<typeof outputUpdateSchema>;

export const saveUpdateSchema = z.object({
  type: z.literal("save_update"),
  node_id: z.string(),
  name: z.string(),
  value: z.unknown(),
  output_type: z.string(),
  metadata: z.record(z.string(), z.unknown())
});
export type SaveUpdate = z.infer<typeof saveUpdateSchema>;

// `binary: Uint8Array` needs `z.instanceof`, which Zod infers exactly as
// `Uint8Array` — plain `z.infer` is fine here, no hand-written type needed.
export const binaryUpdateSchema = z.object({
  type: z.literal("binary_update"),
  node_id: z.string(),
  output_name: z.string(),
  binary: z.instanceof(Uint8Array)
});
export type BinaryUpdate = z.infer<typeof binaryUpdateSchema>;

export const logUpdateSchema = z.object({
  type: z.literal("log_update"),
  node_id: z.string(),
  node_name: z.string(),
  content: z.string(),
  severity: severitySchema,
  workflow_id: z.string().nullable().optional()
});
export type LogUpdate = z.infer<typeof logUpdateSchema>;

export const notificationSchema = z.object({
  type: z.literal("notification"),
  node_id: z.string(),
  content: z.string(),
  severity: severitySchema,
  workflow_id: z.string().nullable().optional()
});
export type Notification = z.infer<typeof notificationSchema>;

export const errorMessageSchema = z.object({
  type: z.literal("error"),
  message: z.string(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional()
});
export type ErrorMessage = z.infer<typeof errorMessageSchema>;

export const toolCallUpdateSchema = z.object({
  type: z.literal("tool_call_update"),
  node_id: z.string().nullable().optional(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()),
  message: z.string().nullable().optional(),
  step_id: z.string().nullable().optional(),
  agent_execution_id: z.string().nullable().optional(),
  /**
   * The tool_call_id of an enclosing `run_subtask` call, if this event was
   * emitted from inside a subtask. Null/undefined at the root level. Used by
   * the renderer to nest tool-call cards.
   */
  parent_tool_call_id: z.string().nullable().optional(),
  /**
   * Recursion depth: 0 at the chat root, 1 inside a top-level run_subtask, etc.
   * Optional — renderers that don't care can ignore it.
   */
  subtask_depth: z.number().nullable().optional()
});
export type ToolCallUpdate = z.infer<typeof toolCallUpdateSchema>;

export const toolResultUpdateSchema = z.object({
  type: z.literal("tool_result_update"),
  node_id: z.string(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  result: z.record(z.string(), z.unknown()),
  tool_call_id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  is_error: z.boolean().optional(),
  parent_tool_call_id: z.string().nullable().optional(),
  subtask_depth: z.number().nullable().optional()
});
export type ToolResultUpdate = z.infer<typeof toolResultUpdateSchema>;

export const taskUpdateSchema = z.object({
  type: z.literal("task_update"),
  node_id: z.string().nullable().optional(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  task: taskRefSchema,
  step: stepRefSchema.nullable().optional(),
  event: taskUpdateEventSchema
});
export type TaskUpdate = z.infer<typeof taskUpdateSchema>;

export const stepResultSchema = z.object({
  type: z.literal("step_result"),
  step: stepRefSchema,
  result: z.unknown(),
  error: z.string().nullable().optional(),
  is_task_result: z.boolean().optional(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional()
});
export type StepResult = z.infer<typeof stepResultSchema>;

export const planningUpdateSchema = z.object({
  type: z.literal("planning_update"),
  node_id: z.string().nullable().optional(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  phase: z.string(),
  status: z.string(),
  content: z.string().nullable().optional()
});
export type PlanningUpdate = z.infer<typeof planningUpdateSchema>;

export const chunkSchema = z.object({
  type: z.literal("chunk"),
  node_id: z.string().nullable().optional(),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  /**
   * Run identity, stamped downstream by the relay for workflow-sourced chunks.
   * Absent on chat chunks, which are scoped by `thread_id` instead.
   * See {@link NodeUpdate.job_id}.
   */
  job_id: z.string().nullable().optional(),
  content_type: contentTypeSchema.optional(),
  /**
   * Text chunks and externally-sourced audio carry a string (base64 for
   * binary payloads). In-process audio/CV chunks carry their samples as a
   * native interleaved `Float32Array` — no per-hop encode/decode. The
   * websocket transport encodes native samples to base64 (`encoding:
   * "f32le"`) at the wire boundary; worker postMessage structured-clones
   * them natively.
   */
  content: z.union([z.string(), z.instanceof(Float32Array)]),
  content_metadata: z.record(z.string(), z.unknown()).optional(),
  done: z.boolean().optional(),
  thinking: z.boolean().optional(),
  /**
   * The tool_call_id of an enclosing `run_subtask` call when this chunk was
   * emitted from inside a subtask. Null/undefined at the root.
   */
  parent_tool_call_id: z.string().nullable().optional(),
  /** Recursion depth: 0 at the chat root, 1 inside run_subtask, etc. */
  subtask_depth: z.number().nullable().optional()
});
export type Chunk = z.infer<typeof chunkSchema>;

/** Wire-encoded `Chunk` payload (JSON/MsgPack transport; audio arrives as base64 string). */
export const wireChunkContentMetadataSchema = z
  .object({
    sample_rate: z.number().optional(),
    channels: z.number().optional(),
    encoding: z.string().optional()
  })
  .passthrough();

export const wireChunkSchema = z
  .object({
    type: z.literal("chunk"),
    node_id: z.string().nullable().optional(),
    thread_id: z.string().nullable().optional(),
    workflow_id: z.string().nullable().optional(),
    job_id: z.string().nullable().optional(),
    content_type: contentTypeSchema.optional(),
    content: z.string(),
    content_metadata: wireChunkContentMetadataSchema.optional(),
    done: z.boolean().optional(),
    thinking: z.boolean().optional(),
    parent_tool_call_id: z.string().nullable().optional(),
    subtask_depth: z.number().nullable().optional()
  })
  .passthrough();
export type WireChunk = z.infer<typeof wireChunkSchema>;

/**
 * Opaque, provider-agnostic continuation token for resuming an upstream
 * conversation session across turns. Persisted on the ASSISTANT message that
 * concluded the turn (it records the state *after* this turn). On the next turn
 * a provider that supports server/SDK-side sessions resumes from this token and
 * sends only the new user delta instead of replaying the whole transcript;
 * stateless providers ignore it.
 *
 * Provider-agnostic by design. For the Claude Agent SDK, `token` is the SDK
 * `session_id`. An OpenAI Responses provider reuses this exact shape: store the
 * Responses `previous_response_id` as `token`, send the request with
 * `store: true`, then on each subsequent turn pass `previous_response_id =
 * token` and submit only the delta — reading and writing the token on the same
 * `provider_session` message column. The semantics are identical and
 * best-effort: a token may have expired or been pruned (Responses state lapses
 * after ~30 days; the Agent SDK's session JSONL can be deleted), so a failed
 * resume must fall back to a fresh session rather than erroring.
 */
export const providerSessionSchema = z.object({
  /** Provider that owns the token (e.g. `PROVIDER_IDS.CLAUDE_AGENT_SDK`). */
  providerId: z.string(),
  /** Model the session was created with; a mismatch forces a fresh session. */
  model: z.string(),
  /**
   * The opaque continuation token: the Agent SDK `session_id` here;
   * `previous_response_id` for an OpenAI Responses provider.
   */
  token: z.string(),
  /**
   * Count of conversation messages already absorbed by this session — the
   * resume cut point. The next turn sends only `messages.slice(checkpoint)`.
   */
  checkpoint: z.number(),
  /** Optional hash of the system prompt; a mismatch invalidates the session. */
  systemHash: z.string().optional(),
  /** The upstream session contains protected third-party tool content. */
  traceContentSuppressed: z.boolean().optional()
});
export type ProviderSession = z.infer<typeof providerSessionSchema>;

export const todoStatusSchema = z.enum(["pending", "in_progress", "completed"]);
export type TodoStatus = z.infer<typeof todoStatusSchema>;

export const todoItemSchema = z.object({
  content: z.string(),
  status: todoStatusSchema
});
export type TodoItem = z.infer<typeof todoItemSchema>;

export const todoUpdateSchema = z.object({
  type: z.literal("todo_update"),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  todos: z.array(todoItemSchema)
});
export type TodoUpdate = z.infer<typeof todoUpdateSchema>;

export const generationBatchItemStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed"
]);
export type GenerationBatchItemStatus = z.infer<
  typeof generationBatchItemStatusSchema
>;

/** One request of a `generate_batch` call. Times are epoch milliseconds. */
export const generationBatchItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** The media tool the request runs: `generate_image`, `animate_image`, … */
  tool: z.string(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  prompt: z.string().nullable().optional(),
  status: generationBatchItemStatusSchema,
  /** Expected run time, from this model's past generations or a default. */
  estimate_seconds: z.number(),
  started_at: z.number().nullable().optional(),
  finished_at: z.number().nullable().optional(),
  uri: z.string().nullable().optional(),
  media_type: z.string().nullable().optional(),
  error: z.string().nullable().optional()
});
export type GenerationBatchItem = z.infer<typeof generationBatchItemSchema>;

/**
 * The whole state of one `generate_batch` call, sent again on every change.
 * `tool_call_id` is the call's own id, so a client puts the progress on that
 * call's row.
 */
export const generationBatchUpdateSchema = z.object({
  type: z.literal("generation_batch_update"),
  thread_id: z.string().nullable().optional(),
  workflow_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  tool_call_id: z.string(),
  concurrency: z.number(),
  items: z.array(generationBatchItemSchema)
});
export type GenerationBatchUpdate = z.infer<typeof generationBatchUpdateSchema>;

/**
 * `Prediction` mixes fully-typed known fields with an index signature for
 * provider-specific extras. `.catchall(z.unknown())` matches that shape.
 */
export const predictionSchema = z
  .object({
    type: z.literal("prediction"),
    id: z.string(),
    user_id: z.string(),
    node_id: z.string(),
    workflow_id: z.string().nullable().optional(),
    provider: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    capability: z.string().nullable().optional(),
    version: z.string().nullable().optional(),
    node_type: z.string().nullable().optional(),
    status: generationStatusSchema,
    submission_status: generationSubmissionStatusSchema.optional(),
    provider_status: generationProviderStatusSchema.optional(),
    output_status: generationOutputStatusSchema.optional(),
    attachment_status: generationAttachmentStatusSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    data: z.unknown().nullable().optional(),
    cost: z.number().nullable().optional(),
    logs: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    duration: z.number().nullable().optional(),
    created_at: z.string().nullable().optional(),
    started_at: z.string().nullable().optional(),
    completed_at: z.string().nullable().optional(),
    /** Who asked. Present on every message the generation seam emits. */
    origin: generationOriginSchema.optional(),
    /** Assets the seam persisted; on `completed` only. */
    asset_ids: z.array(z.string()).optional(),
    /** The provider's own request id and charge, when it stated them. */
    receipt: generationReceiptSchema.nullable().optional()
  })
  .catchall(z.unknown());
export type Prediction = z.infer<typeof predictionSchema>;

export const llmCallUpdateSchema = z.object({
  type: z.literal("llm_call"),
  node_id: z.string(),
  node_name: z.string().nullable().optional(),
  provider: z.string(),
  model: z.string(),
  /** The provider method for a non-chat call (`textToImage`, `textToSpeech`, …). Absent for chat. */
  operation: z.string().nullable().optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  response: z.unknown(),
  tool_calls: z
    .array(z.object({ id: z.string(), name: z.string(), args: z.unknown() }))
    .nullable()
    .optional(),
  tokens_input: z.number().nullable().optional(),
  tokens_output: z.number().nullable().optional(),
  cost: z.number().nullable().optional(),
  duration_ms: z.number(),
  error: z.string().nullable().optional(),
  timestamp: z.string()
});
export type LLMCallUpdate = z.infer<typeof llmCallUpdateSchema>;

/**
 * One provider call that failed, with everything a maintainer needs to
 * reproduce it. Emitted once per failure from `BaseProvider`'s central failure
 * paths, so chat, workflow nodes and the media surfaces all report the same
 * record instead of each re-deriving it from the error prose.
 */
export const providerCallFailedSchema = z.object({
  type: z.literal("provider_call_failed"),
  /** Provider id as the runtime knows it (e.g. `openai`). */
  provider: z.string(),
  /** Model the call asked for, when it named one. */
  model: z.string().nullable().optional(),
  /** Provider method that threw (e.g. `generateMessages`, `textToImage`). */
  operation: z.string(),
  /**
   * Failure class, derived once on the server: `auth`, `payment`,
   * `not_found`, `rate_limit`, `timeout`, `server`, `network`, `client` or
   * `unknown`. Surfaces branch on this instead of matching prose.
   */
  kind: z.string(),
  /** HTTP status, when the failure carried one. */
  status: z.number().nullable().optional(),
  /** Error message as the provider wrote it, plus NodeTool's remedy hint. */
  message: z.string(),
  /** Error class name, when the provider threw a typed error. */
  error_name: z.string().nullable().optional(),
  /** Provider-side request id, when the error carried one. */
  request_id: z.string().nullable().optional(),
  /** Milliseconds from the call starting to the throw. */
  duration_ms: z.number().nullable().optional(),
  /** `wire` when the payload below is the body the provider sent. */
  request_source: z.string().nullable().optional(),
  /** The request, redacted and size-bounded. Secrets never reach this. */
  request: z.unknown().nullable().optional(),
  /**
   * The run the call belonged to. Stamped downstream by the relay, not by the
   * provider — which knows nothing about workflows.
   */
  workflow_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  timestamp: z.string()
});
export type ProviderCallFailed = z.infer<typeof providerCallFailedSchema>;

// ---------------------------------------------------------------------------
// Unified websocket command/control/update types
// ---------------------------------------------------------------------------

export type WebSocketMode = "binary" | "text";

/**
 * Read-only RPC commands that require a `request_id` and return a single
 * `rpc_response` frame. Distinguished from streaming commands (run_job,
 * chat_message, etc.) which fire-and-forget and stream results back.
 *
 * `generate_media` is included here because the sketch editor and other
 * non-chat callers want a single asset id back, not a streamed Message row.
 * `generate_text` is its text twin: one answer, or one object matching a
 * JSON schema, with no thread and no workflow behind it.
 * `transcribe_audio` likewise returns word-level caption timing in one shot.
 */
export type RpcCommandType =
  | "list_workflows"
  | "get_workflow"
  | "list_assets"
  | "get_asset"
  | "list_nodes"
  | "get_node"
  | "generate_media"
  | "generate_text"
  | "transcribe_audio";

export interface WebSocketCommandEnvelope<
  C extends UnifiedCommandType = UnifiedCommandType,
  D extends Record<string, unknown> = Record<string, unknown>
> {
  command: C;
  data: D;
  /**
   * Opaque client-generated id, echoed back in the `rpc_response` frame.
   * REQUIRED for RPC commands (list_*, get_*); ignored for streaming
   * commands (run_job, chat_message, …).
   */
  request_id?: string;
}

// ── RPC request payloads ──────────────────────────────────────────
// Mirror the Zod input schemas in api-schemas/{workflows,assets,nodes}.ts.
// Kept loose (Record<string, unknown>) so adding optional filters in the
// underlying procedures doesn't require updating these envelopes.

export interface ListWorkflowsRequest {
  limit?: number;
  run_mode?: string;
  tag?: string;
  cursor?: string;
}

export interface GetWorkflowRequest {
  id: string;
}

export interface ListWorkflowSummariesRequest {
  limit?: number;
  cursor?: string;
}

export interface GetWorkflowInterfaceRequest {
  id: string;
  version: 1;
}

export interface GetWorkflowInterfacesRequest {
  ids: string[];
  version: 1;
}

export interface ListAssetsRequest {
  parent_id?: string;
  content_type?: string;
  workflow_id?: string;
  node_id?: string;
  job_id?: string;
  page_size?: number;
}

export interface GetAssetRequest {
  id: string;
}

export interface ListNodesRequest {
  namespace?: string;
  query?: string;
  fields?: "summary" | "full";
  limit?: number;
}

export interface GetNodeRequest {
  node_type: string;
}

export interface GenerateMediaResponse {
  asset_ids: string[];
  existing_generation_id?: string;
  /** Music mode takes, candidate by candidate and segment by segment. */
  music_takes?: MusicTakeResult[];
  /** Music mode backend timing. */
  timing?: MusicGenerationTiming;
}

/** One take of a music mode response (MUSIC-MODE.md section 10). */
export interface MusicTakeResult {
  asset_id: string;
  candidate: number;
  segment: number;
  /** Generation parameters and provider facts for this take. */
  record: MusicGenerationRecord;
}

export interface MusicGenerationTiming {
  queue_ms: number;
  run_ms: number;
}

/**
 * Answer to a `generate_text` request. The request payload itself is
 * `GenerateTextRequest` in `ws-commands.ts`, derived from the Zod schema that
 * validates the frame.
 */
export interface GenerateTextResponse {
  /** The model's text answer. Empty on a structured call answered by tool. */
  text: string;
  /**
   * The parsed object, on a request that carried a `schema`. Null when the
   * model produced neither a tool call nor JSON the fallback could read —
   * the caller decides whether that is an error or a reason to fall back.
   */
  data: Record<string, unknown> | null;
}

/**
 * The frames below are declared once, as Zod schemas in `ws-commands.ts`, and
 * derived here. The schemas are what the server actually validates on the
 * wire; a type restated by hand beside them drifted twice before (see
 * `RpcResponseMessage.command` and `ClientToolManifestMessage.tools`).
 */

export type RpcErrorPayload = z.infer<typeof rpcErrorPayloadOutSchema>;

/**
 * Single response frame for RPC commands. Either `result` or `error` is
 * set; both are absent only for malformed requests where the server
 * couldn't route the response (those use the legacy `{ error }` shape).
 *
 * `command` is a plain string, not `UnifiedCommandType`: `runRpc` in
 * `packages/websocket/src/session/commands.ts` takes the command name as a
 * string and echoes whatever it was called with.
 */
export type RpcResponseMessage = z.infer<typeof rpcResponseMessageOutSchema>;

export type PingMessage = z.infer<typeof pingMessageInSchema>;

export type PongMessage = z.infer<typeof pongMessageOutSchema>;

/**
 * `tools` is optional and its elements are `unknown`: the receiver
 * (`websocket-client-session.ts`) does `Array.isArray(data.tools) ? … : []`
 * and validates each entry itself.
 */
export type ClientToolManifestMessage = z.infer<
  typeof clientToolManifestMessageInSchema
>;

/** Server-assigned identity for the browser/editor on this /ws connection. */
export type RendererRegisteredMessage = z.infer<
  typeof rendererRegisteredMessageOutSchema
>;

/** A frontend-tool request that is independent of a chat thread. */
export type RendererToolCallMessage = z.infer<
  typeof rendererToolCallMessageOutSchema
>;

/** Result for a connection-level frontend-tool request. */
export type RendererToolResultMessage = z.infer<
  typeof rendererToolResultMessageInSchema
>;

export type ToolResultMessage = z.infer<typeof toolResultMessageInSchema>;

export type SystemStatsMessage = z.infer<typeof systemStatsMessageOutSchema>;

export type ResourceChangeMessage = z.infer<
  typeof resourceChangeMessageOutSchema
>;

export type RunTraceMessage = import("./run-trace.js").StoredRunTraceUpdate & { type: "run_trace"; resnapshot_required?: boolean };

export type WebSocketControlMessage =
  | PingMessage
  | ClientToolManifestMessage
  | RendererToolResultMessage
  | ToolResultMessage;

export type DocumentProposalMessage = import("./api-types.js").DocumentProposalEvent;

export type WebSocketServerMessage =
  | ProcessingMessage
  | PongMessage
  | RendererRegisteredMessage
  | RendererToolCallMessage
  | SystemStatsMessage
  | ResourceChangeMessage
  | RunTraceMessage
  | DocumentProposalMessage
  | RpcResponseMessage
  | Record<string, unknown>;

// ---------------------------------------------------------------------------
// Discriminated union – matches Python ProcessingMessage
// ---------------------------------------------------------------------------

/**
 * Single runtime validator for the whole `ProcessingMessage` union,
 * discriminated on `type`. `packages/protocol`'s build converts this to
 * JSON Schema (see `scripts/generate-processing-messages-schema.ts`) so
 * non-TypeScript consumers can validate the same shapes.
 */
export const processingMessageSchema = z.discriminatedUnion("type", [
  jobUpdateSchema,
  nodeUpdateSchema,
  generationCompleteSchema,
  nodeProgressSchema,
  edgeUpdateSchema,
  outputUpdateSchema,
  saveUpdateSchema,
  binaryUpdateSchema,
  logUpdateSchema,
  notificationSchema,
  errorMessageSchema,
  toolCallUpdateSchema,
  toolResultUpdateSchema,
  taskUpdateSchema,
  stepResultSchema,
  planningUpdateSchema,
  chunkSchema,
  predictionSchema,
  llmCallUpdateSchema,
  providerCallFailedSchema,
  todoUpdateSchema,
  generationBatchUpdateSchema,
  supervisorEscalationSchema,
  supervisorDecisionSchema
]);

export type ProcessingMessage = z.infer<typeof processingMessageSchema>;

/**
 * Literal union of every `type` discriminator value.
 */
export type MessageType = ProcessingMessage["type"];

/**
 * Extract a specific message variant by its type discriminator.
 *
 * @example
 *   type JU = MessageOfType<"job_update">; // JobUpdate
 */
export type MessageOfType<T extends MessageType> = Extract<
  ProcessingMessage,
  { type: T }
>;

// ---------------------------------------------------------------------------
// Per-type schema lookup + type guards
// ---------------------------------------------------------------------------

/** Every per-type schema, keyed by its `type` discriminator. */
export const processingMessageSchemas = {
  job_update: jobUpdateSchema,
  node_update: nodeUpdateSchema,
  generation_complete: generationCompleteSchema,
  node_progress: nodeProgressSchema,
  edge_update: edgeUpdateSchema,
  output_update: outputUpdateSchema,
  save_update: saveUpdateSchema,
  binary_update: binaryUpdateSchema,
  log_update: logUpdateSchema,
  notification: notificationSchema,
  error: errorMessageSchema,
  tool_call_update: toolCallUpdateSchema,
  tool_result_update: toolResultUpdateSchema,
  task_update: taskUpdateSchema,
  step_result: stepResultSchema,
  planning_update: planningUpdateSchema,
  chunk: chunkSchema,
  prediction: predictionSchema,
  llm_call: llmCallUpdateSchema,
  provider_call_failed: providerCallFailedSchema,
  todo_update: todoUpdateSchema,
  generation_batch_update: generationBatchUpdateSchema,
  supervisor_escalation: supervisorEscalationSchema,
  supervisor_decision: supervisorDecisionSchema
} as const satisfies Record<MessageType, z.ZodType<ProcessingMessage>>;

/**
 * Cheap discriminant check shared by every `is*` guard below: narrows on
 * `type` alone (no field validation) so guards stay usable in hot paths.
 * Use `processingMessageSchemas[type].safeParse(value)` when a caller needs
 * full structural validation instead of just narrowing an already-trusted
 * `ProcessingMessage`.
 */
function hasType<T extends MessageType>(
  value: unknown,
  type: T
): value is { type: T } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === type
  );
}

export function isJobUpdate(value: unknown): value is JobUpdate {
  return hasType(value, "job_update");
}
export function isNodeUpdate(value: unknown): value is NodeUpdate {
  return hasType(value, "node_update");
}
export function isOutputUpdate(value: unknown): value is OutputUpdate {
  return hasType(value, "output_update");
}
export function isChunk(value: unknown): value is Chunk {
  return hasType(value, "chunk");
}
export function isProviderCallFailed(
  value: unknown
): value is ProviderCallFailed {
  return hasType(value, "provider_call_failed");
}

/** True when `value` is a structurally valid `ProcessingMessage`. */
export function isProcessingMessage(
  value: unknown
): value is ProcessingMessage {
  return processingMessageSchema.safeParse(value).success;
}

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively sanitize memory:// URIs from a message payload.
 * Replaces any string starting with "memory://" with an empty string.
 * Mirrors Python's sanitize_memory_uris_for_client().
 */
export function sanitizeMemoryUris<T>(value: T): T {
  if (isString(value)) {
    return (value.startsWith("memory://") ? "" : value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeMemoryUris) as T;
  }
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const sanitized = sanitizeMemoryUris(v);
      if (k === "__proto__") {
        Object.defineProperty(result, k, {
          value: sanitized,
          enumerable: true,
          writable: true,
          configurable: true
        });
      } else {
        result[k] = sanitized;
      }
    }
    return result as T;
  }
  return value;
}
