/**
 * The save schemas of JS scripts and applications. The `documents` module
 * imports this file only when it checks or answers a save of these kinds,
 * so a guest that never saves one never builds the application schemas.
 */

import { z } from "zod";
import * as sync from "@nodetool-ai/protocol/api-schemas/sync.js";
import {
  applicationResponse,
  patchApplicationInput
} from "@nodetool-ai/protocol/api-schemas/applications.js";
import {
  jsScriptResponse,
  patchJsScriptInput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

export { applicationResponse, jsScriptResponse };

// An intersection would hide the unknown keys of the strict document.
export const jsScriptUpdateInput = z
  .object({
    ...patchJsScriptInput.shape,
    id: z.string(),
    baseUpdatedAt: z.string().optional(),
    /** See `editingInstanceId` in the protocol's sync.ts. */
    editingInstance: sync.editingInstanceId.optional(),
    /** See `documentMutationId` in the protocol's sync.ts. */
    mutationId: sync.documentMutationId.optional()
  })
  .refine((value) => value.name !== undefined || value.document !== undefined, {
    message: "At least one field must be provided"
  });
export type JsScriptUpdateInput = z.infer<typeof jsScriptUpdateInput>;

/** The stored row, and whether the save was committed before. */
export const jsScriptUpdateOutput = jsScriptResponse.extend({
  replayed: z.literal(true).optional()
});
export type JsScriptUpdateOutput = z.infer<typeof jsScriptUpdateOutput>;

// An intersection would hide the unknown keys of the strict document.
export const updateApplicationInput = z
  .object({
    ...patchApplicationInput.shape,
    id: z.string(),
    baseUpdatedAt: z.string().optional(),
    /** See `editingInstanceId` in the protocol's sync.ts. */
    editingInstance: sync.editingInstanceId.optional(),
    /** See `documentMutationId` in the protocol's sync.ts. */
    mutationId: sync.documentMutationId.optional()
  })
  .refine(
    (value) =>
      value.name !== undefined || value.description !== undefined || value.document !== undefined,
    { message: "At least one field must be provided" }
  );
export type UpdateApplicationInput = z.infer<typeof updateApplicationInput>;

/** The stored row, and whether the save was committed before. */
export const updateApplicationOutput = applicationResponse.extend({
  replayed: z.literal(true).optional()
});
export type UpdateApplicationOutput = z.infer<typeof updateApplicationOutput>;
