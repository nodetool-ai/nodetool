import type { Prediction } from "./prediction.js";

/**
 * Maps a `Prediction` row to the plain generation record the store port
 * returns. Request parameters can embed media, so they are copied only when
 * `includeParameters` is set.
 */
export function toGenerationRecord(row: Prediction, includeParameters = false) {
  const record = {
    id: row.id,
    user_id: row.user_id,
    provider: row.provider,
    model: row.model,
    node_id: row.node_id,
    capability: row.capability ?? null,
    workflow_id: row.workflow_id ?? null,
    project_id: row.project_id ?? null,
    document_id: row.document_id ?? null,
    surface: row.surface ?? null,
    thread_id: row.thread_id ?? null,
    tool_call_id: row.tool_call_id ?? null,
    request_id: row.request_id ?? null,
    job_id: row.job_id ?? null,
    metadata: row.metadata ?? null,
    status: row.status,
    error: row.error ?? null,
    asset_ids: row.asset_ids ?? null,
    provider_request_id: row.provider_request_id ?? null,
    idempotency_key: row.idempotency_key ?? null,
    input_fingerprint: row.input_fingerprint ?? null,
    lifecycle_owner: row.lifecycle_owner,
    submission_status: row.submission_status,
    provider_status: row.provider_status,
    output_status: row.output_status,
    attachment_status: row.attachment_status,
    accepted_at: row.accepted_at ?? null,
    lease_owner: row.lease_owner ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    lease_version: row.lease_version,
    next_check_at: row.next_check_at ?? null,
    cancel_requested_at: row.cancel_requested_at ?? null,
    created_at: row.created_at ?? null,
    completed_at: row.completed_at ?? null,
    node_type: row.node_type ?? "",
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    duration: row.duration ?? null,
    started_at: row.started_at ?? null,
    reconciled_at: row.reconciled_at ?? null,
    reconcile_attempts: row.reconcile_attempts ?? 0,
    preset_ids: row.preset_ids ?? null,
    preset_warnings: row.preset_warnings ?? null
  };
  return includeParameters
    ? { ...record, parameters: row.parameters ?? null }
    : record;
}
