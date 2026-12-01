/**
 * The authoring half of the graph e2e eval: the graph judge, type issues,
 * run-failure causes and capability classes. A scripted provider replays a
 * DSL action and answers the judges; no network and no kernel.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  capabilityClassOf,
  classifyRunFailure,
  formatGraphE2eReport,
  runGraphE2eEval,
  type GraphE2eEvalCase
} from "../src/evals/graph-e2e-eval.js";
import {
  parseGraphIssues,
  renderGraphForJudge
} from "../src/evals/graph-judge.js";
import { GRAPH_EXAMPLE_EVAL_CASES } from "../src/evals/graph-examples-cases.js";
import { GRAPH_DSL_PACKAGE } from "../src/codeact/graph-dsl-package.js";
import { shippedPackCatalog } from "../src/evals/codeact-sandbox-pack-cases.js";
import type {
  BaseProvider,
  Message,
  ProviderStreamItem
} from "@nodetool-ai/runtime";
import { setProcessSandboxModuleCatalog } from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { GraphData } from "@nodetool-ai/protocol";

const stubRegistry = {
  has: () => true,
  getMetadata: () => undefined,
  listMetadata: () => []
} as unknown as NodeRegistry;

beforeAll(() => {
  setProcessSandboxModuleCatalog(shippedPackCatalog());
});

const PROGRAM = [
  `import { workflow } from "${GRAPH_DSL_PACKAGE}";`,
  `import { stringInput } from "${GRAPH_DSL_PACKAGE}/nodetool.input";`,
  `import { agent } from "${GRAPH_DSL_PACKAGE}/nodetool.agents";`,
  `import { output } from "${GRAPH_DSL_PACKAGE}/nodetool.output";`,
  'const t = stringInput({ name: "text" });',
  'const s = agent({ prompt: t.output() });',
  'const graph = workflow(output({ name: "summary", value: s.output("text") }));',
  "await finish(graph);"
].join("\n");

/** Replays {@link PROGRAM}; answers judge calls in order. */
function scriptedProvider(answers: string[]): {
  provider: BaseProvider;
  prompts: string[];
} {
  const prompts: string[] = [];
  let index = 0;
  const provider = {
    provider: "scripted",
    hasToolSupport: async () => true,
    getTotalCost: () => 0,
    async generateMessageTraced(args: { messages: Message[] }): Promise<Message> {
      prompts.push(String(args.messages.at(-1)?.content ?? ""));
      const answer = answers[index] ?? answers.at(-1) ?? "{}";
      index++;
      return { role: "assistant", content: answer } as Message;
    },
    async *generateLoop(args: {
      tools?: Array<{
        name: string;
        execute?: (a: Record<string, unknown>, id: string) => Promise<unknown>;
      }>;
    }): AsyncGenerator<ProviderStreamItem> {
      const tool = (args.tools ?? []).find((t) => t.name === "execute_code");
      const call = { title: "Author the graph", code: PROGRAM };
      yield { id: "call_1", name: "execute_code", args: call } as unknown as ProviderStreamItem;
      await tool?.execute?.(call, "call_1");
      yield { type: "chunk", content: "", done: true };
    }
  } as unknown as BaseProvider;
  return { provider, prompts };
}

const CASE: GraphE2eEvalCase = {
  id: "summarize",
  description: "summarize",
  objective: "Summarize the input text.",
  goal: "The summary output summarizes the input.",
  inputs: { text: "hello" },
  referenceNodeTypes: ["nodetool.agents.Summarizer", "nodetool.input.StringInput"],
  modelKinds: ["language_model"],
  expectGraph: { requiredInputNames: ["text"] },
  expect: { requiredOutputNames: ["summary"] }
};

const SOUND = '{"achieved": true, "score": 1, "reasoning": "Input feeds the agent.", "issues": []}';
const UNSOUND =
  '{"achieved": false, "score": 0.2, "reasoning": "Prompt drops the input.", "issues": ["prompt-loses-intent", "made-up-tag"]}';
const GOAL_MET = '{"achieved": true, "score": 1, "reasoning": "ok"}';

describe("graph e2e authoring verdict", () => {
  it("counts a sound, valid, typed graph as authored even when the run is blocked", async () => {
    const { provider, prompts } = scriptedProvider([SOUND]);
    const report = await runGraphE2eEval({
      provider,
      model: "m",
      registry: stubRegistry,
      validateGraph: async () => [],
      typecheckProgram: async () => [],
      runGraph: async () => ({
        ok: false,
        status: "failed",
        error: "No API key for provider fal (FAL_API_KEY)",
        outputs: []
      }),
      cases: [CASE]
    });
    const result = report.cases[0];
    expect(result.authored).toBe(true);
    expect(result.typeClean).toBe(true);
    expect(result.graphJudge?.sound).toBe(true);
    expect(result.executed).toBe(false);
    expect(result.runFailure).toBe("provider");
    expect(result.success).toBe(false);
    expect(result.capabilityClass).toBe("llm");
    expect(report.summary.authoredRate).toBe(1);
    expect(report.summary.runFailures).toEqual({ provider: 1 });
    expect(report.summary.byCapability.llm).toEqual({
      ran: 1,
      authored: 1,
      executed: 0,
      success: 0
    });
    // The judge saw the graph and the reference design.
    expect(prompts[0]).toContain("nodetool.input.StringInput");
    expect(prompts[0]).toContain("REFERENCE DESIGN");
    expect(formatGraphE2eReport(report)).toContain("authored 1/1 (100%)");
  });

  it("does not count a graph the judge calls unsound, and tallies its issues", async () => {
    const { provider } = scriptedProvider([UNSOUND, GOAL_MET]);
    const report = await runGraphE2eEval({
      provider,
      model: "m",
      registry: stubRegistry,
      validateGraph: async () => [],
      typecheckProgram: async () => [],
      runGraph: async () => ({
        ok: true,
        status: "completed",
        outputs: [{ name: "summary", value: "x" }]
      }),
      cases: [CASE]
    });
    const result = report.cases[0];
    expect(result.authored).toBe(false);
    expect(result.success).toBe(true);
    expect(result.graphJudge?.issues).toEqual(["prompt-loses-intent"]);
    expect(report.summary.graphIssues).toEqual({ "prompt-loses-intent": 1 });
  });

  it("type-checks the program that built the graph", async () => {
    const { provider } = scriptedProvider([SOUND]);
    const seen: string[] = [];
    const report = await runGraphE2eEval({
      provider,
      model: "m",
      registry: stubRegistry,
      validateGraph: async () => [],
      typecheckProgram: async (code) => {
        seen.push(code);
        return ["type_error line 6:11 bad input"];
      },
      runGraph: async () => ({ ok: true, status: "completed", outputs: [] }),
      cases: [{ ...CASE, expect: {} }],
      judgeGraphs: false
    });
    expect(seen).toEqual([PROGRAM]);
    const result = report.cases[0];
    expect(result.typeClean).toBe(false);
    expect(result.authored).toBe(false);
    expect(result.checks.find((c) => c.name === "type-clean")?.pass).toBe(false);
  });
});

describe("classifyRunFailure", () => {
  it.each([
    ["failed No API key for provider fal", "provider"],
    ["failed Select a model", "provider"],
    ["failed 401 Unauthorized", "provider"],
    ["failed ENOENT: package://nodetool-base/recipe-inputs/coffee.jpg", "media"],
    ["failed run timed out after 300000ms", "timeout"],
    ["failed Workflow leaves model properties unselected. Pick a model", "provider"],
    ["failed No WebGPU adapter available (Node/Dawn)", "gpu"],
    ["failed Subgraph requires a resolveExecutor on the ProcessingContext", "harness"],
    ["failed Node \"code\" failed: TypeError: fetch failed", "network"],
    ["failed TypeError: cannot read properties of undefined", "graph"]
  ])("%s -> %s", (message, kind) => {
    expect(classifyRunFailure(message)).toBe(kind);
  });
});

describe("capabilityClassOf", () => {
  const base = { id: "x", description: "", objective: "", goal: "", expect: {} };
  it("ranks the most demanding model kind", () => {
    expect(capabilityClassOf({ ...base, modelKinds: ["language_model", "video_model"] })).toBe("video");
    expect(capabilityClassOf({ ...base, modelKinds: ["image_model"] })).toBe("image");
    expect(capabilityClassOf({ ...base, modelKinds: ["tts_model"] })).toBe("audio");
    expect(capabilityClassOf({ ...base, needsModelProviders: true })).toBe("llm");
    expect(capabilityClassOf(base)).toBe("deterministic");
  });

  it("classifies every generated example case", () => {
    const classes = new Set(GRAPH_EXAMPLE_EVAL_CASES.map(capabilityClassOf));
    expect(classes.has("deterministic")).toBe(true);
    expect(classes.has("video")).toBe(true);
    expect(GRAPH_EXAMPLE_EVAL_CASES.every((c) => (c.referenceNodeTypes ?? []).length > 0)).toBe(true);
  });
});

describe("graph judge rendering", () => {
  it("renders nodes, intent-bearing props and edges, and skips empty values", () => {
    const graph = {
      nodes: [
        { id: "a", type: "nodetool.input.StringInput", properties: { name: "text", value: "" } },
        {
          id: "b",
          type: "nodetool.agents.Agent",
          properties: { prompt: "Summarize", model: { type: "language_model", provider: "", id: "" } }
        }
      ],
      edges: [{ source: "a", sourceHandle: "output", target: "b", targetHandle: "prompt" }]
    } as unknown as GraphData;
    const text = renderGraphForJudge(graph);
    expect(text).toContain('- a nodetool.input.StringInput { name="text" }');
    expect(text).toContain('- b nodetool.agents.Agent { prompt="Summarize" }');
    expect(text).toContain("- a.output -> b.prompt");
  });

  it("keeps only known issue tags", () => {
    expect(parseGraphIssues(UNSOUND)).toEqual(["prompt-loses-intent"]);
    expect(parseGraphIssues("no json")).toEqual([]);
  });
});
