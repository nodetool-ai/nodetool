// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Kie AI — kie.dynamic_schema.KieAI
export type KieAIInputs = {
  /** Paste the full API documentation from the kie.ai model page. */
  model_info?: Connectable<string>;
  [name: string]: unknown;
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
export function kieAI(inputs: KieAIInputs, options?: NodeOptions): NodeWithOutputs<KieAIOutputs> {
  return createNode("kie.dynamic_schema.KieAI", inputs, { id: options?.id, outputNames: [], outputTypes: {}, supportsDynamicOutputs: true });
}
