// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";

// Kie AI — kie.dynamic_schema.KieAI
export type KieAIInputs = {
  /** Paste the full API documentation from the kie.ai model page. */
  model_info?: string;
};

export interface KieAIOutputs {
  [name: string]: any;
}

/**
 * Dynamic Kie.ai node for running any kie.ai model.
 * kie, dynamic, schema, api, inference, runtime, model
 *
 * Use cases:
 * - Call any kie.ai model without a dedicated Python node
 * - Prototype workflows with new models as they appear
 * - Run models by pasting their API documentation
 * - Access the full kie.ai catalog dynamically
 */
export function kieAI(inputs: KieAIInputs): Promise<KieAIOutputs> {
  return callNode<KieAIOutputs>("kie.dynamic_schema.KieAI", inputs);
}
