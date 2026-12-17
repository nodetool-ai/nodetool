/**
 * The status a person sees for a generation, derived from the durable state
 * columns. The models layer and the generation services share it, so the
 * server and the sidecar answer `lookup_generations` the same way.
 */

export type DurablePublicGenerationStatus =
  | "pending"
  | "running"
  | "recovering"
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_attention"
  | "interrupted";

/** Derive the user-facing state without conflating provider success and saving. */
export function deriveGenerationStatus(row: {
  status: string;
  lifecycle_owner?: string | null;
  submission_status: string;
  provider_status: string;
  output_status: string;
  attachment_status: string;
  cancel_requested_at?: string | null;
}): DurablePublicGenerationStatus {
  if (row.status === "interrupted") return "interrupted";
  if (row.lifecycle_owner && row.lifecycle_owner !== "durable") {
    return row.status as DurablePublicGenerationStatus;
  }
  if (
    row.output_status === "ready" &&
    (row.provider_status === "failed" ||
      row.provider_status === "cancelled" ||
      row.status === "failed")
  )
    return "needs_attention";
  if (row.provider_status === "succeeded" && row.output_status === "ready") {
    return "completed";
  }
  if (row.provider_status === "cancelled") return "cancelled";
  if (row.status === "cancelled") {
    return row.provider_status === "succeeded" ? "recovering" : "cancelled";
  }
  if (row.status === "failed" || row.provider_status === "failed")
    return "failed";
  if (
    row.output_status === "unavailable" ||
    row.output_status === "retrying" ||
    (row.attachment_status === "retrying" && row.output_status === "pending") ||
    row.submission_status === "submission_unknown"
  )
    return "needs_attention";
  if (row.status === "needs_attention") return "needs_attention";
  if (row.status === "completed" || row.provider_status === "succeeded")
    return "recovering";
  if (
    row.provider_status === "running" ||
    row.provider_status === "queued" ||
    row.submission_status === "submitted"
  )
    return "running";
  return row.cancel_requested_at ? "running" : "pending";
}
