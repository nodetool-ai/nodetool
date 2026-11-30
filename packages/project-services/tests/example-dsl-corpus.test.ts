/**
 * The shipped examples as sandbox DSL: every example `search_examples` can
 * return must export, and every exported program must rebuild the same graph
 * when the guest runs it. This is the corpus gate for example retrieval — a
 * node-type rename, an exporter change or a pack change that breaks one
 * example's program fails here, not in an agent's context window.
 *
 * Real catalog, real exporter, real QuickJS sandbox over the real pack. No
 * network, no model. The whole corpus runs in about 20 seconds.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  createChatCodeActSession,
  loadExampleDocuments,
  shippedPackCatalog,
  type ExampleDocument
} from "@nodetool-ai/agents";
import { exampleSearchDeps } from "../src/mcp-tool-host-deps.js";

/**
 * Examples the DSL cannot express, with the reason. Shrink this list; a new
 * entry needs a reason a reviewer accepts.
 */
const KNOWN_EXPORT_FAILURES: Record<string, string> = {
  "Workflow As A Tool": "control edges"
};

type Signature = { types: string[]; edges: string[] };

/** Node types and typed edges, ids aside: the DSL assigns its own ids. */
function signature(graph: ExampleDocument["graph"]): Signature {
  const typeOf = new Map(graph.nodes.map((n) => [String(n["id"]), String(n["type"])]));
  return {
    types: graph.nodes.map((n) => String(n["type"])).sort(),
    edges: graph.edges
      .map(
        (e) =>
          `${typeOf.get(String(e["source"]))}.${String(e["sourceHandle"])}>` +
          `${typeOf.get(String(e["target"]))}.${String(e["targetHandle"])}`
      )
      .sort()
  };
}

/**
 * Swap the program's `return workflow(...)` for a comparison done in the
 * guest: an observation is capped, and a large graph does not fit in one.
 */
function comparingProgram(program: string, expected: Signature): string {
  const tail =
    "const __graph = workflow($1);\n" +
    "const __type = new Map(__graph.nodes.map((n) => [n.id, n.type]));\n" +
    "const __actual = JSON.stringify({\n" +
    "  types: __graph.nodes.map((n) => n.type).sort(),\n" +
    "  edges: __graph.edges.map((e) => __type.get(e.source) + \".\" + e.sourceHandle + \">\" + __type.get(e.target) + \".\" + e.targetHandle).sort()\n" +
    "});\n" +
    "return { same: __actual === __expected, nodes: __graph.nodes.length, edges: __graph.edges.length };";
  const rewritten = program.replace(/return workflow\(([^)]*)\);\s*$/, tail);
  if (rewritten === program) throw new Error("program does not end in return workflow(...)");
  return `const __expected = ${JSON.stringify(JSON.stringify(expected))};\n${rewritten}`;
}

describe("shipped examples as sandbox DSL", () => {
  const { examples, exportDsl } = exampleSearchDeps();
  let docs: ExampleDocument[] = [];

  beforeAll(async () => {
    docs = await loadExampleDocuments(examples);
  });

  it("finds the shipped corpus", () => {
    // An empty catalog would pass every check below.
    expect(docs.length).toBeGreaterThan(500);
  });

  it("exports every example but the known exceptions, and rebuilds each graph exactly", async () => {
    const session = createChatCodeActSession({
      tools: ["create_workflow", "validate_workflow", "run_workflow"].map((name) => ({
        name,
        description: name,
        inputSchema: { type: "object", properties: {} }
      })),
      executeTool: async () => "{}",
      sandboxModuleCatalog: shippedPackCatalog()
    });

    const exportFailures: Record<string, string> = {};
    const rebuildFailures: string[] = [];
    let rebuilt = 0;
    for (const doc of docs) {
      let program: string;
      try {
        program = exportDsl(doc.graph, {
          target: "sandbox",
          includeIds: false,
          omitDefaults: true
        });
      } catch (error) {
        exportFailures[doc.name] = error instanceof Error ? error.message : String(error);
        continue;
      }
      const observation = JSON.parse(
        await session.executeAction({
          code: comparingProgram(program, signature(doc.graph))
        })
      ) as { ok: boolean; error?: string; result?: { same: boolean } };
      if (!observation.ok || !observation.result?.same) {
        rebuildFailures.push(
          `${doc.name}: ${observation.error ?? "rebuilt graph differs"}`
        );
        continue;
      }
      rebuilt++;
    }

    expect(Object.keys(exportFailures).sort()).toEqual(
      Object.keys(KNOWN_EXPORT_FAILURES).sort()
    );
    expect(rebuildFailures).toEqual([]);
    expect(rebuilt).toBe(docs.length - Object.keys(KNOWN_EXPORT_FAILURES).length);
  }, 300_000);
});
