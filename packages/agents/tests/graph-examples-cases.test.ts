/**
 * The generated `graph-examples` benchmark: every case points at a shipped
 * example, carries that example's input/output contract, and the held-out
 * split is what an eval hides from retrieval. Regeneration drift is checked by
 * `npm run generate:graph-example-cases --workspace=packages/agents -- --check`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GRAPH_EXAMPLE_EVAL_CASES,
  heldOutExampleKeys
} from "../src/evals/graph-examples.js";

const EXAMPLES_DIR = resolve(
  import.meta.dirname,
  "../../base-nodes/nodetool/examples/nodetool-base"
);

describe("graph-examples cases", () => {
  it("has about a hundred cases with unique ids and both splits", () => {
    expect(GRAPH_EXAMPLE_EVAL_CASES.length).toBeGreaterThanOrEqual(90);
    const ids = GRAPH_EXAMPLE_EVAL_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const heldOut = GRAPH_EXAMPLE_EVAL_CASES.filter((c) => c.split === "held-out");
    expect(heldOut.length).toBeGreaterThan(20);
    expect(GRAPH_EXAMPLE_EVAL_CASES.length - heldOut.length).toBeGreaterThan(20);
  });

  it("points every case at a shipped example and states its contract", () => {
    for (const c of GRAPH_EXAMPLE_EVAL_CASES) {
      // The key carries the example's own package_name; the file sits in the
      // nodetool-base examples directory either way.
      const name = c.referenceExample.slice(c.referenceExample.indexOf("/") + 1);
      expect(existsSync(join(EXAMPLES_DIR, `${name}.json`))).toBe(true);
      for (const name of c.expect.requiredOutputNames ?? []) {
        expect(c.objective).toContain(name);
      }
      for (const name of Object.keys(c.inputs ?? {})) {
        expect(c.objective).toContain(`- ${name} (`);
      }
      // Scored by validate, run and judge: no node-type matching against the
      // reference graph.
      expect(c.expectGraph?.requiredNodeTypePatterns).toBeUndefined();
      expect(c.skipJudge).toBeUndefined();
    }
  });

  it("hides exactly the held-out references", () => {
    const keys = heldOutExampleKeys();
    const heldOut = GRAPH_EXAMPLE_EVAL_CASES.filter((c) => c.split === "held-out");
    expect(keys.size).toBe(heldOut.length);
    for (const c of GRAPH_EXAMPLE_EVAL_CASES) {
      expect(keys.has(c.referenceExample)).toBe(c.split === "held-out");
    }
  });
});
