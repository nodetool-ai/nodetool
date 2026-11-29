/**
 * The recipes in `recipes/` ship with the package as the reference for the
 * constructs that are easy to get wrong. Each one must type-check with the
 * compiler options a `nodetool workflows init` project uses, and run.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { runInSandbox } from "@nodetool-ai/agents";
import { createSandboxModuleCatalog, discoverSandboxPack } from "@nodetool-ai/node-sdk";
import { ScriptedProvider } from "@nodetool-ai/runtime";
import { run, toKernelGraph, type Workflow } from "../src/index.js";
import { streaming } from "../recipes/streaming.js";
import { mapOverList } from "../recipes/map.js";
import { chooseGreeting } from "../recipes/choose.js";
import { dynamicHandles } from "../recipes/dynamic-handles.js";
import { summarize, SUMMARY_MODEL } from "../recipes/model-refs.js";

const RECIPES_DIR = resolve(import.meta.dirname, "../recipes");
const DSL_SOURCE = resolve(import.meta.dirname, "../src/index.ts");
const SANDBOX_DSL_PACK = resolve(import.meta.dirname, "../../sandbox-packs/sandbox-dsl");

/** A scripted provider that answers every language model call with `reply`. */
function scriptedSummary(reply: string, requested: string[]) {
  const provider = new ScriptedProvider([
    () => [{ type: "chunk", content: reply, done: true }]
  ]);
  return (providerId: string) => {
    requested.push(providerId);
    return provider;
  };
}

/**
 * Each recipe's runs: params and the outputs they must produce. The TypeScript
 * recipe and its sandbox twin must both pass every one.
 */
const RECIPE_RUNS: Record<
  string,
  Array<{ params?: Record<string, unknown>; expected: Record<string, unknown> }>
> = {
  streaming: [{ expected: { all: [0, 1, 2, 3], first_two: [0, 1], how_many: 4, last: 3 } }],
  map: [
    { params: { names: ["Ada", "Grace"] }, expected: { greetings: ["0: Hello Ada!", "1: Hello Grace!"] } },
    { params: { names: [] }, expected: { greetings: [] } }
  ],
  choose: [
    { params: { name: "Ada" }, expected: { greeting: "Hi Ada!" } },
    { params: { name: "Ada", formal: true }, expected: { greeting: "Good evening, Ada." } }
  ],
  "dynamic-handles": [{ expected: { total: 5, sentence: "The sum is 5 (2 + 3 = 5)." } }],
  "model-refs": [
    { params: { text: "A long text about rivers." }, expected: { summary: "Rivers carry water to the sea." } }
  ]
};

/** The kernel graph a sandbox program returns, as the host runner takes it. */
function hostWorkflow(graph: { nodes: Array<Record<string, unknown>>; edges: Workflow["edges"] }): Workflow {
  return {
    nodes: graph.nodes.map((node) => {
      const { properties, is_streaming_output, is_streaming_input, ...rest } = node;
      return { ...rest, data: properties, streaming: is_streaming_output, streamingInput: is_streaming_input };
    }) as unknown as Workflow["nodes"],
    edges: graph.edges
  };
}

describe("DSL recipes", () => {
  test("type-check with the workflow project compiler options", () => {
    const config = ts.getParsedCommandLineOfConfigFile(
      join(RECIPES_DIR, "tsconfig.json"),
      {},
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); } }
    );
    if (!config) throw new Error("recipes/tsconfig.json did not parse");
    const recipeFiles = readdirSync(RECIPES_DIR)
      .filter((file) => file.endsWith(".ts"))
      .map((file) => join(RECIPES_DIR, file));
    expect(recipeFiles.length).toBeGreaterThanOrEqual(5);
    expect(config.fileNames.sort()).toEqual(recipeFiles.sort());
    // Resolve the package to its source, so the check does not depend on a
    // built dist/. Only the recipes' own diagnostics count.
    const program = ts.createProgram(config.fileNames, {
      ...config.options,
      paths: { "@nodetool-ai/dsl": [DSL_SOURCE] }
    });
    const diagnostics = recipeFiles.flatMap((file) => {
      const source = program.getSourceFile(file);
      if (!source) throw new Error(`${file} is not in the program`);
      return ts.getPreEmitDiagnostics(program, source);
    });
    expect(
      diagnostics.map((d) => ts.formatDiagnostic(d, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => RECIPES_DIR,
        getNewLine: () => "\n"
      }))
    ).toEqual([]);
  }, 120_000);

  test("type-check fails on a wrong input type", () => {
    // Proves the check above inspects the recipes: the same program rejects
    // a recipe-shaped file with a deliberate type error.
    const file = join(RECIPES_DIR, "__wrong__.ts");
    const host = ts.createCompilerHost({});
    const readFile = host.readFile.bind(host);
    host.readFile = (name) =>
      name === file
        ? 'import { control } from "@nodetool-ai/dsl";\ncontrol.repeatCount({ count: "four" });\n'
        : readFile(name);
    host.fileExists = ((exists) => (name: string) => name === file || exists(name))(host.fileExists.bind(host));
    const program = ts.createProgram(
      [file],
      {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        paths: { "@nodetool-ai/dsl": [DSL_SOURCE] }
      },
      host
    );
    const source = program.getSourceFile(file);
    if (!source) throw new Error("probe file is not in the program");
    const messages = ts
      .getPreEmitDiagnostics(program, source)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(messages.join("\n")).toMatch(/not assignable/);
  }, 120_000);

  test("streaming: collect, take, count and the last item", async () => {
    expect(await run(streaming)).toEqual({
      all: [0, 1, 2, 3],
      first_two: [0, 1],
      how_many: 4,
      last: 3
    });
  }, 60_000);

  test("map: one result per item, in order, with a shared node", async () => {
    expect(await run(mapOverList, { params: { names: ["Ada", "Grace"] } })).toEqual({
      greetings: ["0: Hello Ada!", "1: Hello Grace!"]
    });
    expect(await run(mapOverList, { params: { names: [] } })).toEqual({ greetings: [] });
  }, 60_000);

  test("choose: only the selected branch runs", async () => {
    expect(await run(chooseGreeting, { params: { name: "Ada" } })).toEqual({
      greeting: "Hi Ada!"
    });
    expect(await run(chooseGreeting, { params: { name: "Ada", formal: true } })).toEqual({
      greeting: "Good evening, Ada."
    });
  }, 60_000);

  test("dynamic handles: Code outputs feed Template inputs", async () => {
    expect(await run(dynamicHandles)).toEqual({
      total: 5,
      sentence: "The sum is 5 (2 + 3 = 5)."
    });
    const codeNode = toKernelGraph(dynamicHandles).nodes.find(
      (node) => node["type"] === "nodetool.code.Code"
    );
    expect(Object.keys((codeNode?.["dynamic_outputs"] ?? {}) as object)).toEqual(["total", "label"]);
  }, 60_000);

  test("model refs: the ref reaches the provider unchanged", async () => {
    const requested: string[] = [];
    const provider = new ScriptedProvider([
      () => [{ type: "chunk", content: "Rivers carry water to the sea.", done: true }]
    ]);
    const result = await run(summarize, {
      params: { text: "A long text about rivers." },
      providerResolver: (providerId) => {
        requested.push(providerId);
        return provider;
      }
    });
    expect(result).toEqual({ summary: "Rivers carry water to the sea." });
    expect(requested).toContain(SUMMARY_MODEL.provider);
    const summarizer = toKernelGraph(summarize).nodes.find(
      (node) => node["type"] === "nodetool.agents.Summarizer"
    );
    expect(summarizer?.["properties"]).toMatchObject({ model: SUMMARY_MODEL });
  }, 60_000);
});

describe("DSL recipes in the sandbox dialect", () => {
  const discovery = discoverSandboxPack(SANDBOX_DSL_PACK);
  if (!discovery) throw new Error("sandbox-dsl is not a sandbox pack");
  const catalog = createSandboxModuleCatalog([discovery]);

  test("every TypeScript recipe has a sandbox twin", () => {
    const ts = readdirSync(RECIPES_DIR).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3));
    const js = readdirSync(join(RECIPES_DIR, "sandbox")).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
    expect(js.sort()).toEqual(ts.sort());
    expect(Object.keys(RECIPE_RUNS).sort()).toEqual(ts.sort());
  });

  for (const [name, runs] of Object.entries(RECIPE_RUNS)) {
    test(`${name}: the guest program builds a graph that runs`, async () => {
      const code = readFileSync(join(RECIPES_DIR, "sandbox", `${name}.js`), "utf8");
      const specifiers = [...code.matchAll(/from "(@nodetool-ai\/sandbox-dsl[^"]*)"/g)].map((m) => m[1] ?? "");
      const result = await runInSandbox({
        code,
        modules: catalog.resolveForExecution([...new Set(specifiers)].map((specifier) => ({ specifier })))
      });
      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
      const graph = hostWorkflow(result.result as Parameters<typeof hostWorkflow>[0]);
      for (const { params, expected } of runs) {
        const requested: string[] = [];
        const outputs = await run(graph, {
          ...(params ? { params } : {}),
          providerResolver: scriptedSummary("Rivers carry water to the sea.", requested)
        });
        expect(outputs).toEqual(expected);
      }
    }, 60_000);
  }
});
