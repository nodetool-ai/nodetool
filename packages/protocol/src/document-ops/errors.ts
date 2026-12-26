/**
 * Canonical conflict and validation error codes for `documents.live.v1` (D2 §1, §4).
 */
import { z } from "zod";

export const DOCUMENT_CONFLICT_CODES = [
  "revision_conflict",
  "mutation_id_reused",
  "dependency_failed",
  "cross_user_undo_confirmation_required",
  "undo_target_changed",
  "missing_node_type_contract"
] as const;

export const documentConflictCodeSchema = z.enum(DOCUMENT_CONFLICT_CODES);
export type DocumentConflictCode = z.infer<typeof documentConflictCodeSchema>;

export const documentErrorEnvelopeSchema = z.object({
  code: documentConflictCodeSchema,
  message: z.string(),
  currentRevision: z.number().int().nonnegative().optional(),
  currentUpdatedAt: z.string().optional(),
  failedIndex: z.number().int().nonnegative().optional(),
  details: z.record(z.string(), z.unknown()).optional()
});
export type DocumentErrorEnvelope = z.infer<typeof documentErrorEnvelopeSchema>;
