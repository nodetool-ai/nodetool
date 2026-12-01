import type { GraphE2eEvalCase } from "./graph-e2e-eval.js";

/**
 * A `graph-e2e` case generated from a shipped example
 * (`scripts/generate-graph-example-cases.ts`). `referenceExample` is always
 * set, and `split` keeps a held-out set the authoring work is not tuned on.
 */
export interface GraphExampleEvalCase extends GraphE2eEvalCase {
  split: "dev" | "held-out";
  referenceExample: string;
}
