/**
 * `search_examples`: the BM25 index over the shipped examples, how a hit is
 * rendered, the capability over a run, the eval-side catalog filter, and the
 * authoring belt that offers it. Fake catalogs and a fake exporter — no files,
 * no network. The real corpus is covered in project-services
 * (`tests/example-dsl-corpus.test.ts`), which sits above `@nodetool-ai/dsl`.
 */
import { describe, it, expect } from "vitest";
import {
  ExampleSearchIndex,
  catalogWithout,
  exampleDocumentFromWorkflow,
  exampleIndexFor,
  exampleKey,
  renderExampleHit,
  tokenize,
  type ExampleDocument
} from "../src/examples/example-search.js";
import { UNGATED, createCapabilityRun } from "../src/capabilities/index.js";
import type { ExampleWorkflowCatalog } from "../src/tools/mcp-tool-support.js";
import type { WorkflowDslExporter } from "../src/tools/mcp-tools.js";
import { buildAuthoringBelt, buildAuthoringPreamble } from "../src/author-graph.js";
import { createMockContext } from "./_helpers/mock-context.js";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";

function workflow(
  name: string,
  description: string,
  types: string[],
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    name,
    description,
    tags: [],
    package_name: "nodetool-base",
    graph: {
      nodes: types.map((type, i) => ({ id: `n${i}`, type, properties: {} })),
      edges: types.slice(1).map((_, i) => ({
        source: `n${i}`,
        sourceHandle: "output",
        target: `n${i + 1}`,
        targetHandle: "value"
      }))
    },
    ...extra
  };
}

const WORKFLOWS = [
  workflow(
    "Action Items from a Meeting Recording",
    "Transcribe a meeting recording and list the action items.",
    [
      "nodetool.input.AudioInput",
      "nodetool.text.AutomaticSpeechRecognition",
      "nodetool.agents.Agent",
      "nodetool.output.Output"
    ]
  ),
  workflow("Thumbnail Maker", "Resize a photo into a square thumbnail.", [
    "nodetool.input.ImageInput",
    "nodetool.image.Resize",
    "nodetool.output.Output"
  ]),
  workflow(
    "Comfy Thumbnail",
    "Resize a photo into a thumbnail with ComfyUI.",
    ["comfy.LoadImage", "comfy.ImageScale", "comfy.SaveImage"]
  ),
  {
    ...workflow("Annotated Translate", "Translate text into German.", [
      "nodetool.input.StringInput",
      "nodetool.agents.Agent",
      "nodetool.output.Output"
    ]),
    tags: ["language"]
  }
];

function fakeCatalog(workflows = WORKFLOWS) {
  const gets: string[] = [];
  const catalog: ExampleWorkflowCatalog = {
    list: async ({ limit }) => {
      const light = workflows.map(({ graph: _graph, ...rest }) => rest);
      return limit === undefined ? light : light.slice(0, limit);
    },
    get: async (pkg, name) => {
      gets.push(`${pkg}/${name}`);
      return workflows.find((w) => w["name"] === name) ?? null;
    }
  };
  return { catalog, gets };
}

const fakeExporter: WorkflowDslExporter = (graph, options) => {
  const g = graph as { nodes: Array<{ type: string }> };
  return [
    `// ${options.target} ids=${String(options.includeIds)} defaults=${String(!options.omitDefaults)}`,
    ...g.nodes.map((n) => `// ${n.type}`),
    "return workflow();"
  ].join("\n");
};

function docs(): ExampleDocument[] {
  return WORKFLOWS.map((w) => exampleDocumentFromWorkflow(w)!);
}

describe("tokenize", () => {
  it("splits dotted and camelCase node types and strips plurals", () => {
    expect(tokenize("nodetool.image.Resize")).toEqual(["image", "resize"]);
    expect(tokenize("AutomaticSpeechRecognition")).toEqual([
      "automatic",
      "speech",
      "recognition"
    ]);
    expect(tokenize("the meetings and recordings")).toEqual([
      "meet",
      "record"
    ]);
    expect(tokenize("string things")).toEqual(["string", "thing"]);
  });
});

describe("exampleDocumentFromWorkflow", () => {
  it("drops Comment nodes from the graph and keeps their text as notes", () => {
    const doc = exampleDocumentFromWorkflow({
      name: "With a note",
      graph: {
        nodes: [
          { id: "c", type: "nodetool.workflows.base_node.Comment", properties: { comment: "Explains the trick" } },
          { id: "a", type: "nodetool.constant.String", properties: {} }
        ],
        edges: []
      }
    });
    expect(doc?.notes).toBe("Explains the trick");
    expect(doc?.graph.nodes.map((n) => n["id"])).toEqual(["a"]);
    expect(doc?.nodeTypes).toEqual(["nodetool.constant.String"]);
    expect(doc?.packageName).toBe("nodetool-base");
  });

  it("returns null for a workflow without a graph", () => {
    expect(exampleDocumentFromWorkflow({ name: "x" })).toBeNull();
    expect(exampleDocumentFromWorkflow(null)).toBeNull();
  });
});

describe("ExampleSearchIndex", () => {
  it("ranks the example whose words and node types match first", () => {
    const index = new ExampleSearchIndex(docs());
    const [top] = index.search("turn a meeting recording into action items");
    expect(top?.doc.name).toBe("Action Items from a Meeting Recording");
    expect(index.search("speech recognition")[0]?.doc.name).toBe(
      "Action Items from a Meeting Recording"
    );
  });

  it("prefers a native graph over a ComfyUI graph that matches as well", () => {
    const index = new ExampleSearchIndex(docs());
    const names = index.search("resize a photo thumbnail").map((h) => h.doc.name);
    expect(names.indexOf("Thumbnail Maker")).toBeLessThan(
      names.indexOf("Comfy Thumbnail")
    );
  });

  it("honours limit and exclude, and returns nothing for a query of stop words", () => {
    const index = new ExampleSearchIndex(docs());
    expect(index.search("photo", { limit: 1 })).toHaveLength(1);
    const hidden = new Set([exampleKey("nodetool-base", "Thumbnail Maker")]);
    expect(
      index.search("resize photo", { exclude: hidden }).map((h) => h.doc.name)
    ).not.toContain("Thumbnail Maker");
    expect(index.search("the and of")).toEqual([]);
  });
});

describe("renderExampleHit", () => {
  it("asks the exporter for a sandbox program without ids or defaults", () => {
    const index = new ExampleSearchIndex(docs());
    const rendered = renderExampleHit(index.search("translate german")[0]!, fakeExporter);
    expect(rendered.name).toBe("Annotated Translate");
    expect(rendered.dsl).toContain("// sandbox ids=false defaults=false");
    expect(rendered.node_types).toContain("nodetool.agents.Agent");
    expect(rendered.truncated).toBeUndefined();
  });

  it("cuts a long program at a line and says how to get the rest", () => {
    const index = new ExampleSearchIndex(docs());
    const hit = index.search("meeting")[0]!;
    const rendered = renderExampleHit(hit, fakeExporter, 60);
    expect(rendered.truncated).toBe(true);
    expect(rendered.dsl).toContain("more lines cut");
    expect(rendered.dsl).toContain("nodetool.workflows.example");
  });

  it("reports an exporter failure instead of throwing", () => {
    const index = new ExampleSearchIndex(docs());
    const hit = index.search("meeting")[0]!;
    const rendered = renderExampleHit(hit, () => {
      throw new Error("control edges");
    });
    expect(rendered.dsl).toBeUndefined();
    expect(rendered.dsl_error).toBe("control edges");
    expect(renderExampleHit(hit, undefined).dsl_error).toContain("example()");
  });
});

describe("exampleIndexFor", () => {
  it("builds once per catalog and skips duplicate list entries", async () => {
    const { catalog, gets } = fakeCatalog([...WORKFLOWS, WORKFLOWS[0]!]);
    const a = await exampleIndexFor(catalog);
    const b = await exampleIndexFor(catalog);
    expect(a).toBe(b);
    expect(a.size).toBe(WORKFLOWS.length);
    expect(gets).toHaveLength(WORKFLOWS.length);
  });
});

describe("catalogWithout", () => {
  it("hides an example from list and get", async () => {
    const { catalog } = fakeCatalog();
    const hidden = catalogWithout(
      catalog,
      new Set([exampleKey("nodetool-base", "Thumbnail Maker")])
    );
    const names = (await hidden.list({})).map(
      (w) => (w as Record<string, unknown>)["name"]
    );
    expect(names).not.toContain("Thumbnail Maker");
    expect(names).toHaveLength(WORKFLOWS.length - 1);
    expect(await hidden.get("nodetool-base", "Thumbnail Maker")).toBeNull();
    expect(await hidden.get("nodetool-base", "Comfy Thumbnail")).not.toBeNull();
    expect(catalogWithout(catalog, new Set())).toBe(catalog);
  });
});

describe("search_examples capability", () => {
  function run(examples?: ExampleWorkflowCatalog) {
    return createCapabilityRun({
      context: createMockContext() as unknown as ProcessingContext,
      gate: UNGATED,
      ...(examples ? { examples, exportDsl: fakeExporter } : {})
    });
  }

  it("returns ranked examples with their DSL programs", async () => {
    const { catalog } = fakeCatalog();
    const result = (await run(catalog).invoke("search_examples", {
      query: "transcribe a meeting",
      limit: 2
    })) as {
      indexed: number;
      examples: Array<{ name: string; dsl?: string }>;
    };
    expect(result.indexed).toBe(WORKFLOWS.length);
    expect(result.examples[0]?.name).toBe(
      "Action Items from a Meeting Recording"
    );
    expect(result.examples[0]?.dsl).toContain("return workflow();");
    expect(result.examples.length).toBeLessThanOrEqual(2);
  });

  it("clamps the limit, says when nothing matched, and needs a catalog", async () => {
    const { catalog } = fakeCatalog();
    const many = (await run(catalog).invoke("search_examples", {
      query: "nodetool output",
      limit: 50
    })) as { examples: unknown[] };
    expect(many.examples.length).toBeLessThanOrEqual(5);
    const none = (await run(catalog).invoke("search_examples", {
      query: "zebra"
    })) as { examples: unknown[]; note?: string };
    expect(none.examples).toEqual([]);
    expect(none.note).toContain("search_nodes");
    const missing = (await run().invoke("search_examples", {
      query: "anything"
    })) as { error?: string };
    expect(missing.error).toContain("not available");
  });
});

describe("authoring belt", () => {
  const registry = {
    has: () => true,
    getMetadata: () => undefined,
    listMetadata: () => []
  } as unknown as NodeRegistry;
  const base = {
    context: createMockContext() as unknown as ProcessingContext,
    provider: {} as never,
    model: "m",
    registry
  };

  it("offers search_examples and says so only when examples are given", () => {
    const { catalog } = fakeCatalog();
    const withExamples = { ...base, examples: catalog, exportDsl: fakeExporter };
    expect(buildAuthoringBelt(withExamples).map((t) => t.name)).toContain(
      "search_examples"
    );
    expect(buildAuthoringPreamble(withExamples)).toContain("searchExamples");
    expect(buildAuthoringBelt(base).map((t) => t.name)).not.toContain(
      "search_examples"
    );
    expect(buildAuthoringPreamble(base)).not.toContain("searchExamples");
  });
});
