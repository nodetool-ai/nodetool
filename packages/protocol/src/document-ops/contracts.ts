/**
 * Operation, delta, `NodeTypeContract`, and deterministic ID minting contracts
 * shared across C++20 cores, N-API/WASM bindings, `DocumentBackend`, and
 * `OptimisticDocumentSession` (D2 §1, D2 §2, D4 §1).
 */
import { z } from "zod";
import { sha256Hex } from "../sha256.js";
import { liveDocumentKindSchema } from "./kinds.js";

/** Property descriptor inside a caller-supplied `NodeTypeContract`. */
export const nodePropertyContractSchema = z.object({
  name: z.string().min(1),
  type: z.union([z.string(), z.record(z.string(), z.unknown())]),
  default: z.unknown().optional(),
  collectsEdges: z.boolean().optional()
});
export type NodePropertyContract = z.infer<typeof nodePropertyContractSchema>;

/** Output slot descriptor inside a caller-supplied `NodeTypeContract`. */
export const nodeOutputContractSchema = z.object({
  name: z.string().min(1),
  type: z.union([z.string(), z.record(z.string(), z.unknown())])
});
export type NodeOutputContract = z.infer<typeof nodeOutputContractSchema>;

/**
 * Compact node-type contract supplied by callers for the six graph-mutating
 * metadata families (D4 §1, Q5):
 * 1. `properties` (defaults + `collectsEdges`)
 * 2. `outputs` (edge validation)
 * 3. `inline_fields` / `input_fields` (`exposeConnectedInput`)
 * 4. `supports_dynamic_inputs` / `supports_dynamic_outputs`
 * 5. `allowed_dynamic_slot_types`
 * 6. Static port names (collision checks) and optional loop feedback ports
 */
export const nodeTypeContractSchema = z.object({
  type: z.string().min(1).optional(),
  properties: z.array(nodePropertyContractSchema).default([]),
  outputs: z.array(nodeOutputContractSchema).default([]),
  inline_fields: z.array(z.string()).optional(),
  input_fields: z.array(z.string()).optional(),
  supports_dynamic_inputs: z.boolean().optional(),
  supports_dynamic_outputs: z.boolean().optional(),
  allowed_dynamic_slot_types: z.array(z.string()).optional(),
  static_input_names: z.array(z.string()).optional(),
  static_output_names: z.array(z.string()).optional(),
  loop_feedback_ports: z.array(z.string()).optional()
});
export type NodeTypeContract = z.infer<typeof nodeTypeContractSchema>;

/**
 * One live document operation. Concrete per-kind op schemas narrow `op`
 * while preserving forward-compatible extra fields.
 */
export const documentOperationSchema = z.looseObject({
  op: z.string().min(1)
});
export type DocumentOperation = z.infer<typeof documentOperationSchema>;

/** Incremental document change delta produced by a live document core or reducer. */
export const documentDeltaSchema = z.looseObject({
  kind: liveDocumentKindSchema
});
export type DocumentDelta = z.infer<typeof documentDeltaSchema>;

/** Structured incremental delta emitted for `workflow` live mutations (D4 §1). */
export const workflowDocumentDeltaSchema = z.object({
  kind: z.literal("workflow"),
  nodes: z
    .object({
      removed: z.array(z.string()),
      upserted: z.array(z.record(z.string(), z.unknown()))
    })
    .optional(),
  edges: z
    .object({
      removed: z.array(z.string()),
      upserted: z.array(z.record(z.string(), z.unknown()))
    })
    .optional(),
  links: z
    .object({
      removed: z.array(z.string()),
      upserted: z.array(z.record(z.string(), z.unknown()))
    })
    .optional(),
  meta: z
    .object({
      set: z.record(z.string(), z.unknown()),
      unset: z.array(z.string())
    })
    .optional()
});
export type WorkflowDocumentDelta = z.infer<typeof workflowDocumentDeltaSchema>;

/**
 * Deterministic 32-hex entity ID derivation specified in D2 §2:
 * `SHA-256(idSeed || ":" || batchOpIndex || ":" || mintOrdinal)[0..32)`.
 */
export function deriveDeterministicDocumentId(
  idSeed: string,
  batchOpIndex: number,
  mintOrdinal: number
): string {
  if (!Number.isInteger(batchOpIndex) || batchOpIndex < 0) {
    throw new Error(`batchOpIndex must be a non-negative integer (got ${batchOpIndex})`);
  }
  if (!Number.isInteger(mintOrdinal) || mintOrdinal < 0) {
    throw new Error(`mintOrdinal must be a non-negative integer (got ${mintOrdinal})`);
  }
  return sha256Hex(`${idSeed}:${batchOpIndex}:${mintOrdinal}`).slice(0, 32);
}
