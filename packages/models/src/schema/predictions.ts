import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex
} from "drizzle-orm/sqlite-core";
import { jsonText } from "./helpers.js";

export const predictions = sqliteTable(
  "nodetool_predictions",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id").notNull(),
    node_id: text("node_id").notNull().default(""),
    node_type: text("node_type").notNull().default(""),
    provider: text("provider").notNull().default(""),
    model: text("model").notNull().default(""),
    workflow_id: text("workflow_id"),
    /**
     * The project the spend belongs to, when the run knew one. Null on every
     * row written before projects existed, and on any run outside a project.
     */
    project_id: text("project_id"),
    /** The project document the spend belongs to, when the run named one. */
    document_id: text("document_id"),
    error: text("error"),
    logs: text("logs"),
    status: text("status").notNull().default("pending"),
    cost: real("cost"),
    input_tokens: integer("input_tokens"),
    output_tokens: integer("output_tokens"),
    total_tokens: integer("total_tokens"),
    cached_tokens: integer("cached_tokens"),
    reasoning_tokens: integer("reasoning_tokens"),
    // Unit-based billing provenance (e.g. FAL image/video/audio generation).
    // cost = unit_price * quantity, expressed in `currency`.
    billing_unit: text("billing_unit"),
    quantity: real("quantity"),
    unit_price: real("unit_price"),
    currency: text("currency"),
    // Provider-side request id (e.g. FAL queue request id) used to reconcile
    // the estimated cost against the provider's actual billed amount.
    provider_request_id: text("provider_request_id"),
    /** The `ProviderCapability` the generation ran (`text_to_image`, …). */
    capability: text("capability"),
    /** Which surface asked: workflow, capability, chat, rpc, cli. */
    surface: text("surface"),
    /** The chat turn that asked, when one did. */
    thread_id: text("thread_id"),
    /** The capability call that asked, when one did. */
    tool_call_id: text("tool_call_id"),
    /**
     * The RPC request the client correlates on, for the `rpc` surface.
     *
     * A `generate_media` reply goes to the socket that asked and is dropped
     * if that socket has gone, so a client that reloads cannot receive it.
     * This is what lets it ask instead: the id it persisted before sending,
     * indexed, beside the status and the assets the call produced.
     */
    request_id: text("request_id"),
    /** Client idempotency and canonical input identity for durable work. */
    idempotency_key: text("idempotency_key"),
    input_fingerprint: text("input_fingerprint"),
    lifecycle_owner: text("lifecycle_owner").notNull().default("legacy"),
    submission_status: text("submission_status").notNull().default("accepted"),
    provider_status: text("provider_status").notNull().default("unknown"),
    output_status: text("output_status").notNull().default("pending"),
    attachment_status: text("attachment_status").notNull().default("pending"),
    accepted_at: text("accepted_at"),
    lease_owner: text("lease_owner"),
    lease_expires_at: text("lease_expires_at"),
    lease_version: integer("lease_version").notNull().default(0),
    next_check_at: text("next_check_at"),
    attempt_count: integer("attempt_count").notNull().default(0),
    cancel_requested_at: text("cancel_requested_at"),
    /** The run that asked, when one did. */
    job_id: text("job_id"),
    /** Assets the generation produced — the outcome next to the charge. */
    asset_ids: jsonText<string[]>()("asset_ids"),
    /** When the estimate was replaced by the billed amount, or given up on. */
    reconciled_at: text("reconciled_at"),
    reconcile_attempts: integer("reconcile_attempts").notNull().default(0),
    created_at: text("created_at"),
    started_at: text("started_at"),
    completed_at: text("completed_at"),
    duration: real("duration"),
    hardware: text("hardware"),
    input_size: integer("input_size"),
    output_size: integer("output_size"),
    preset_ids: jsonText<string[]>()("preset_ids"),
    preset_warnings: jsonText<string[]>()("preset_warnings"),
    parameters: jsonText<Record<string, unknown>>()("parameters"),
    metadata: jsonText<Record<string, unknown>>()("metadata"),
    /**
     * Whose provider key paid: "user" for a key the user saved, "server" for
     * the server's own key or no key at all. Null on rows written before this
     * column existed, and those count as "server" against a quota.
     */
    key_source: text("key_source"),
    /**
     * The write count of the daemon (sidecar-contracts.md, contract B): a
     * put stores 0 and each patch adds 1, so an `expect` on it fences a
     * read. The Drizzle store leaves it alone.
     */
    row_version: integer("row_version").notNull().default(0)
  },
  (table) => [
    index("idx_predictions_user_id").on(table.user_id),
    index("idx_predictions_user_provider").on(table.user_id, table.provider),
    index("idx_prediction_created_at").on(table.created_at),
    index("idx_prediction_user_model").on(table.user_id, table.model),
    index("idx_prediction_user_project").on(table.user_id, table.project_id),
    index("idx_prediction_user_status").on(table.user_id, table.status),
    index("idx_prediction_user_thread").on(table.user_id, table.thread_id),
    index("idx_prediction_job").on(table.job_id),
    // Scoped by user: a lookup answers only for the caller's own rows.
    index("idx_prediction_user_request").on(table.user_id, table.request_id),
    uniqueIndex("idx_prediction_user_idempotency").on(
      table.user_id,
      table.idempotency_key
    ),
    index("idx_prediction_durable_due").on(
      table.lifecycle_owner,
      table.next_check_at
    ),
    index("idx_prediction_lease").on(table.lease_expires_at)
  ]
);
