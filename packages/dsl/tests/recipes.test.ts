/**
 * The recipes in `recipes/` ship with the package as the reference for the
 * constructs that are easy to get wrong. Each one must type-check with the
 * compiler options a `nodetool workflows init` project uses, and run.
 */
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { ScriptedProvider } from "@nodetool-ai/runtime";
import { run, toKernelGraph } from "../src/index.js";
import { streaming } from "../recipes/streaming.js";
import { mapOverList } from "../recipes/map.js";
import { chooseGreeting } from "../recipes/choose.js";
import { dynamicHandles } from "../recipes/dynamic-handles.js";
import { summarize, SUMMARY_MODEL } from "../recipes/model-refs.js";

const RECIPES_DIR = resolve(import.meta.dirname, "../recipes");
const DSL_SOURCE = resolve(import.meta.dirname, "../src/index.ts");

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
    expect((summarizer?.["properties"] as { model?: unknown }).model).toEqual(SUMMARY_MODEL);
  }, 60_000);
});
