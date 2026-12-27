import { describe, test, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const generatedDir = path.resolve(import.meta.dirname, "../src/generated");
const flowDir = path.resolve(import.meta.dirname, "../src/flow/generated");

const readFlow = (file: string): string =>
  fs.readFileSync(path.join(flowDir, file), "utf-8");

describe("codegen output", () => {
  test("generated directory exists with files", () => {
    expect(fs.existsSync(generatedDir)).toBe(true);
    const files = fs.readdirSync(generatedDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(10);
  });

  test("index.ts barrel exists with namespace exports", () => {
    const indexPath = path.join(generatedDir, "index.ts");
    expect(fs.existsSync(indexPath)).toBe(true);
    const content = fs.readFileSync(indexPath, "utf-8");
    expect(content).toContain("export * as");
    expect(content).toMatch(/export \* as code/);
  });

  test("nodetool.code.ts has code factory", async () => {
    const mod = await import("../src/generated/nodetool.code.js");
    expect(typeof mod.code).toBe("function");
  });

  test("nodetool.constant.ts has integer factory", async () => {
    const mod = await import("../src/generated/nodetool.constant.js");
    expect(typeof mod.integer).toBe("function");
  });

  test("factory returns correct nodeType", async () => {
    const { workflow } = await import("../src/core.js");
    const { integer } = await import("../src/generated/nodetool.constant.js");
    const node = integer({ value: 5 });
    expect(node.nodeType).toBe("nodetool.constant.Integer");
    workflow(node);
  });

  test("multi-output node exposes named output() access", async () => {
    const { workflow, isOutputHandle } = await import("../src/core.js");
    const control = await import("../src/generated/nodetool.control.js");
    const node = control.if_({ condition: true, value: "test" });
    expect(isOutputHandle(node.output("if_true"))).toBe(true);
    expect(isOutputHandle(node.output("if_false"))).toBe(true);
    expect(() => node.output()).toThrow("requires an explicit output slot");
    workflow(node);
  });

  test("generated files use Connectable wrapper for inputs", () => {
    const constantPath = path.join(generatedDir, "nodetool.constant.ts");
    expect(fs.existsSync(constantPath)).toBe(true);
    const content = fs.readFileSync(constantPath, "utf-8");
    expect(content).toContain("Connectable<");
  });

  test("generated files import from core.js", () => {
    const controlPath = path.join(generatedDir, "nodetool.control.ts");
    expect(fs.existsSync(controlPath)).toBe(true);
    const content = fs.readFileSync(controlPath, "utf-8");
    expect(content).toContain('from "../core.js"');
    expect(content).toContain("createNode");
  });

  test("the storyboard and entity constants take their own ref types", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "nodetool.constant.ts"),
      "utf-8"
    );
    expect(content).toContain("value?: Connectable<StoryboardRef>;");
    expect(content).toContain('createNode("nodetool.constant.Storyboard"');
    expect(content).toContain("value?: Connectable<Entity>;");
    expect(content).toContain('createNode("nodetool.constant.Entity"');
    expect(content).toContain(
      "StoryboardRef, Entity, ModelRef } from \"../types.js\""
    );
  });

  test("a media input the node cannot run without is required", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "nodetool.image.ts"),
      "utf-8"
    );
    const resizeImage = content.slice(
      content.indexOf("export type ResizeImageInputs"),
      content.indexOf("export interface ResizeImageOutputs")
    );
    expect(resizeImage).toContain("  image: Connectable<ImageRef>;");
    expect(resizeImage).toContain("  width?: Connectable<number>;");
  });

  test("a media input declared required: false stays optional", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "lib.image.color.ts"),
      "utf-8"
    );
    const invert = content.slice(
      content.indexOf("export type InvertInputs"),
      content.indexOf("export interface InvertOutputs")
    );
    expect(invert).toContain("  image: Connectable<ImageRef>;");
    expect(invert).toContain("  mask?: Connectable<ImageRef>;");
  });

  test("a model input takes the ref of its capability", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "nodetool.image.ts"),
      "utf-8"
    );
    expect(content).toContain(
      'model?: Connectable<ModelRef<"image_model">>;'
    );
  });

  test("inputs and factories carry the node's descriptions as JSDoc", () => {
    const content = fs.readFileSync(
      path.join(generatedDir, "nodetool.image.ts"),
      "utf-8"
    );
    expect(content).toContain("  /** The image to scale. */\n  image: Connectable<ImageRef>;");
    expect(content).toMatch(/\*\/\nexport function resizeImage\(/);
  });

  test("dynamic and untyped outputs accept any input they are wired into", () => {
    const code = fs.readFileSync(
      path.join(generatedDir, "nodetool.code.ts"),
      "utf-8"
    );
    expect(code).toContain(
      "export interface CodeOutputs {\n  [name: string]: any;\n}"
    );
    let checked = 0;
    for (const file of fs.readdirSync(generatedDir)) {
      const text = fs.readFileSync(path.join(generatedDir, file), "utf-8");
      for (const block of text.split("export interface ").slice(1)) {
        if (!/^\w+Outputs \{/.test(block)) continue;
        const body = block.slice(0, block.indexOf("}"));
        expect(body, `${file} ${block.split(" ")[0]}`).not.toMatch(/\bunknown\b/);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(400);
  });

  test("kie.dynamic_schema uses string model_info input", () => {
    const kiePath = path.join(generatedDir, "kie.dynamic_schema.ts");
    expect(fs.existsSync(kiePath)).toBe(true);
    const content = fs.readFileSync(kiePath, "utf-8");
    expect(content).toContain("model_info?: Connectable<string>;");
  });

  test("generated files declare output metadata", () => {
    const controlPath = path.join(generatedDir, "nodetool.control.ts");
    const content = fs.readFileSync(controlPath, "utf-8");
    expect(content).toContain("outputNames:");
  });

  test("generated factories with static and dynamic outputs accept dynamic output slots", async () => {
    const { workflow, isOutputHandle } = await import("../src/core.js");
    const { agent } = await import("../src/generated/nodetool.agents.js");
    const { prompt } = await import("../src/generated/nodetool.text.js");
    const { sketch } = await import("../src/generated/nodetool.constant.js");

    const a = agent({ prompt: "hi" });
    expect(isOutputHandle(a.output("text"))).toBe(true);
    expect(a.output("custom_field").slot).toBe("custom_field");

    const p = prompt({ prompt: "hello {{name}}" });
    expect(p.output().slot).toBe("output");
    expect(p.output("extra_slot").slot).toBe("extra_slot");

    const s = sketch({});
    expect(s.output("image").slot).toBe("image");
    expect(s.output("layer_bg").slot).toBe("layer_bg");

    workflow(a, p, s);
  });
});

describe("flow codegen output", () => {
  test("every flow module names a graph namespace", () => {
    // Both trees come from one metadata pass, so the flow tree can only hold
    // namespaces the graph tree holds.
    const graph = new Set(
      fs
        .readdirSync(generatedDir)
        .filter((f) => f.endsWith(".ts") && f !== "index.ts")
    );
    const flow = fs.readdirSync(flowDir).filter((f) => f.endsWith(".ts"));
    expect(flow.length).toBeGreaterThan(10);
    expect(flow.filter((f) => !graph.has(f))).toEqual([]);
  });

  test("inputs carry plain values, not Connectable handles", () => {
    const content = readFlow("nodetool.text.ts");
    expect(content).not.toContain("Connectable<");
    expect(content).toContain('filter_type?: "contains"');
  });

  test("a call delegates to the guest runtime with its node type", () => {
    const content = readFlow("nodetool.text.ts");
    expect(content).toContain('from "../guest-core.js"');
    expect(content).toContain(
      'return callNode<FilterStringOutputs>("nodetool.text.FilterString", inputs);'
    );
  });

  test("a streaming-output node yields partial outputs", () => {
    const content = readFlow("nodetool.agents.ts");
    expect(content).toContain(
      "agent.stream = function (inputs: AgentInputs): AsyncIterable<Partial<AgentOutputs>>"
    );
  });

  test("a run-contract node yields {slot, value} and widens inputs to arrays", () => {
    const content = readFlow("nodetool.control.ts");
    expect(content).toContain(
      "take.stream = function (inputs: TakeInputs): AsyncIterable<{ slot: keyof TakeOutputs & string; value: unknown }>"
    );
    expect(content).toContain("n?: number | number[];");
  });

  test("a one-shot node has no stream member", () => {
    const content = readFlow("nodetool.constant.ts");
    expect(content).toContain("export function integer(");
    expect(content).not.toContain("integer.stream");
  });

  test("only namespaces with a streaming node import streamNode", () => {
    const oneShot = readFlow("nodetool.constant.ts");
    expect(oneShot).toContain('import { callNode } from "../guest-core.js";');
    const streaming = readFlow("nodetool.agents.ts");
    expect(streaming).toContain(
      'import { callNode, streamNode } from "../guest-core.js";'
    );
  });

  test("media ref types resolve from the package root", () => {
    const content = readFlow("nodetool.image.ts");
    expect(content).toContain('from "../../types.js"');
  });
});
