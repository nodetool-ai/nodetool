/**
 * The `graph-examples` benchmark: `graph-e2e` cases generated from the shipped
 * examples (`scripts/generate-graph-example-cases.ts`), split into a dev set
 * and a held-out set.
 */
import { GRAPH_EXAMPLE_EVAL_CASES } from "./graph-examples-cases.js";

export { GRAPH_EXAMPLE_EVAL_CASES };
export type { GraphExampleEvalCase } from "./graph-examples-cases-types.js";

/**
 * `<package>/<name>` of every held-out case's reference example. An eval that
 * gives the author `search_examples` removes these from the catalog, so no
 * case, dev or held-out, can retrieve a held-out answer.
 */
export function heldOutExampleKeys(): ReadonlySet<string> {
  return new Set(
    GRAPH_EXAMPLE_EVAL_CASES.filter((c) => c.split === "held-out").map(
      (c) => c.referenceExample
    )
  );
}
