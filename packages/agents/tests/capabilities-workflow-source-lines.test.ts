/**
 * One authoring dialect, and issues that name the line to fix.
 *
 * A graph program written with `@nodetool-ai/sandbox-dsl` records the line of
 * each node's factory call while it runs. `validate_workflow({code})`, and the
 * `nodetool.workflows.*` methods inside a CodeAct action, put that line on
 * every issue about the node. The deprecated `node(type)` form still
 * validates, with a warning. Everything below runs the real QuickJS sandbox
 * over the shipped pack and a real registry; no model, no network.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { initTestDb } from "@nodetool-ai/models";
import {
  BaseNode,
  NodeRegistry,
  createSandboxModuleCatalog,
  discoverSandboxPack,
  prop
} from "@nodetool-ai/node-sdk";
import type { SandboxModuleCatalog } from "@nodetool-ai/runtime";
import { ProcessingContext } from "@nodetool-ai/runtime";

import { UNGATED, createCapabilityRun } from "../src/capabilities/index.js";
import type { CapabilityRun } from "../src/capabilities/types.js";
import { createChatCodeActSession } from "../src/codeact/chat-codeact.js";
import {
  evaluateDslProgram,
  evaluateGraphProgram,
  isDslPackProgram
} from "../src/graph-dsl.js";
import { annotateNodeLines } from "../src/graph-dsl-source-lines.js";

const DSL = "@nodetool-ai/sandbox-dsl";

class StringConstant extends BaseNode {
  static readonly nodeType = "nodetool.constant.String";
  static readonly title = "String";
  static readonly description = "A constant string.";
  static readonly metadataOutputTypes = { output: "str" };

  @prop({ type: "str", default: "" })
  declare value: string;

  async process(): Promise<Record<string, unknown>> {
    return { output: String(this.value ?? "") };
  }
}

/** `name` is required, so leaving it out yields a real registry issue. */
class OutputNode extends BaseNode {
  static readonly nodeType = "nodetool.output.Output";
  static readonly title = "Output";
  static readonly description = "Workflow output.";
  static readonly metadataOutputTypes = { output: "any" };

  @prop({ type: "str", default: "", required: true })
  declare name: string;

  @prop({ type: "any", default: null })
  declare value: unknown;

  async process(): Promise<Record<string, unknown>> {
    return { output: this.value ?? null };
  }
}

function buildRegistry(): NodeRegistry {
  const registry = new NodeRegistry();
  registry.register(StringConstant);
  registry.register(OutputNode);
  return registry;
}

const here = dirname(fileURLToPath(import.meta.url));
const DSL_PACK_DIR = join(here, "..", "..", "sandbox-packs", "sandbox-dsl");

let catalog: SandboxModuleCatalog | undefined;

function dslCatalog(): SandboxModuleCatalog {
  if (catalog) return catalog;
  const discovery = discoverSandboxPack(DSL_PACK_DIR);
  if (discovery === undefined) throw new Error(`${DSL_PACK_DIR} is not a pack`);
  catalog = createSandboxModuleCatalog([discovery]);
  return catalog;
}

function run(): CapabilityRun {
  return createCapabilityRun({
    context: new ProcessingContext({
      jobId: `job_${Math.random().toString(36).slice(2)}`,
      workflowId: null,
      userId: "user-dsl-lines",
      sandboxModuleCatalog: dslCatalog()
    } as ConstructorParameters<typeof ProcessingContext>[0]),
    gate: UNGATED,
    nodeRegistry: buildRegistry(),
    modelCatalogs: { listProviderIds: () => [], listModelIds: () => [] }
  });
}

interface Issue {
  severity: string;
  code: string;
  nodeId?: string;
  message: string;
  line?: number;
}

interface Report {
  ok: boolean;
  issues: Issue[];
  status?: string;
  error?: string;
  stack?: string;
}

/**
 * Line 7 builds the output with no name; the helper on lines 9-11 shows a
 * call site inside a function body is still the line reported.
 */
const MISSING_NAME = `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";

const greeting = string({ value: "hello" });

const out = output({ value: greeting.output() });

function named(value) {
  return output({ name: "copy", value: value });
}
return workflow(out, named(greeting.output()));`;

beforeEach(() => {
  initTestDb();
});

describe("evaluating a sandbox-dsl program", () => {
  it("records the factory line of every node", async () => {
    const result = await evaluateDslProgram(MISSING_NAME, {
      catalog: dslCatalog()
    });
    expect(result.error).toBeUndefined();
    expect(result.graph?.nodes.map((n) => n.id).sort()).toEqual([
      "output",
      "output_2",
      "string"
    ]);
    expect(result.lines?.["string"]?.line).toBe(5);
    expect(result.lines?.["output"]?.line).toBe(7);
    expect(result.lines?.["output_2"]?.line).toBe(10);
  });

  it("names the first line of a call written over several lines", async () => {
    const result = await evaluateDslProgram(
      `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";
const a = string({
  value: "x"
});
const b = output(
  {
    name: "o",
    value: a.output()
  });
return workflow(b);`,
      { catalog: dslCatalog() }
    );
    expect(result.lines?.["string"]?.line).toBe(4);
    expect(result.lines?.["output"]?.line).toBe(7);
  });

  it("does not let a map body's node ids overwrite the outer graph's", async () => {
    const result = await evaluateDslProgram(
      `import { workflow, map } from "${DSL}";
import { string, list } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";

const items = list({ value: ["a", "b"] });
const head = string({ value: "x" });
const each = map(items.output(), (item) =>
  string({ value: "body" })
);
return workflow(output({ name: "o", value: each }), output({ name: "h", value: head.output() }));`,
      { catalog: dslCatalog() }
    );
    expect(result.error).toBeUndefined();
    expect(result.lines?.["string"]?.line).toBe(6);
    expect(result.lines?.["for_each"]?.line).toBe(7);
  });

  it("keeps the pack's execution fields on each node", async () => {
    const result = await evaluateDslProgram(MISSING_NAME, {
      catalog: dslCatalog()
    });
    const out = result.graph?.nodes.find((n) => n.id === "output") as
      | Record<string, unknown>
      | undefined;
    expect(out?.["is_streaming_output"]).toBe(true);
  });

  it("asks for a workflow() return when the program returns nothing", async () => {
    const result = await evaluateDslProgram(
      `import { string } from "${DSL}/nodetool.constant";\nstring({ value: "x" });`,
      { catalog: dslCatalog() }
    );
    expect(result.graph).toBeUndefined();
    expect(result.error).toContain("return workflow(");
  });

  it("refuses an import other than the pack", async () => {
    const result = await evaluateDslProgram(
      `import { workflow } from "${DSL}";\nimport x from "@acme/x";\nreturn workflow();`,
      { catalog: dslCatalog() }
    );
    expect(result.error).toContain('"@acme/x"');
  });

  it("points a thrown wiring error at the program's own line", async () => {
    const result = await evaluateDslProgram(
      `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";
const a = string({ value: "a" });
const out = output({ name: "x", value: "pre " + a.output() });
return workflow(out);`,
      { catalog: dslCatalog() }
    );
    expect(result.error).toContain("inside a string");
    expect(result.stack).toContain("your code, line 5");
  });

  it("says to return toJSON() when a typed definition is returned", async () => {
    const result = await evaluateDslProgram(
      `import { workflow, t } from "${DSL}";
import { output } from "${DSL}/nodetool.output";
return workflow({ name: t.string() }, ({ name }) => ({ greeting: name }));`,
      { catalog: dslCatalog() }
    );
    expect(result.error).toContain("definition.toJSON()");
  });

  it("tells a CodeAct-shaped program to drop nodetool.* calls", async () => {
    const result = await evaluateDslProgram(
      `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
const graph = workflow(string({ value: "a" }));
return await nodetool.workflows.validate(graph);`,
      { catalog: dslCatalog() }
    );
    expect(result.error).toContain("only evaluates the graph program");
  });
});

describe("telling the two forms apart", () => {
  it("routes by the pack import", () => {
    expect(isDslPackProgram(MISSING_NAME)).toBe(true);
    expect(isDslPackProgram(`import { workflow } from "${DSL}";`)).toBe(true);
    expect(
      isDslPackProgram(`const a = node("x.Y", {});\nreturn graph();`)
    ).toBe(false);
    // Unparsable, but the import line still says which dialect it is.
    expect(isDslPackProgram(`import { a } from "${DSL}/x";\nconst = ;`)).toBe(
      true
    );
  });

  it("marks the node(type) form deprecated", async () => {
    const result = await evaluateGraphProgram(
      `node("nodetool.constant.String", { value: "a" });\nreturn graph();`,
      { catalog: dslCatalog() }
    );
    expect(result.deprecated).toBe(true);
    expect(result.graph?.nodes).toHaveLength(1);
  });
});

describe("validate_workflow({code})", () => {
  it("puts the factory line on issues about a node", async () => {
    const report = (await run().invoke("validate_workflow", {
      code: MISSING_NAME
    })) as Report;
    expect(report.ok).toBe(false);
    const missing = report.issues.find(
      (issue) => issue.nodeId === "output" && issue.severity === "error"
    );
    expect(missing).toBeDefined();
    expect(missing?.line).toBe(7);
    expect(missing?.message.startsWith("line 7: ")).toBe(true);
    expect(
      report.issues.some((issue) => issue.code === "deprecated_program")
    ).toBe(false);
  });

  it("keeps the program's type errors beside the line-annotated issues", async () => {
    const code = `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";

const greeting = string({ value: 5 });
const out = output({ value: greeting.output() });
return workflow(out);`;
    const report = (await run().invoke("validate_workflow", {
      code
    })) as Report;
    const typeErrors = report.issues.filter(
      (issue) => issue.code === "type_error"
    );
    expect(typeErrors.length).toBeGreaterThan(0);
    expect(typeErrors.every((issue) => issue.severity === "warning")).toBe(
      true
    );
    expect(typeErrors[0].line).toBe(5);
    const missing = report.issues.find(
      (issue) => issue.nodeId === "output" && issue.severity === "error"
    );
    expect(missing?.message.startsWith("line 6: ")).toBe(true);
  });

  it("passes a clean program with no deprecation warning", async () => {
    const report = (await run().invoke("validate_workflow", {
      code: MISSING_NAME.replace(
        "output({ value",
        'output({ name: "greeting", value'
      )
    })) as Report;
    expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("refuses a property the node does not have, on its line", async () => {
    const report = (await run().invoke("validate_workflow", {
      code: `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";
const greeting = string({ value: "hello", valeu: "typo" });
return workflow(output({ name: "o", value: greeting.output() }));`
    })) as Report;
    expect(report.ok).toBe(false);
    const unknown = report.issues.find((i) => i.code === "unknown_property");
    expect(unknown?.severity).toBe("error");
    expect(unknown?.message.startsWith("line 4: ")).toBe(true);
  });

  it("keeps unknown_property a warning for a saved workflow", async () => {
    const { Workflow } = await import("@nodetool-ai/models");
    const saved = await Workflow.create({
      user_id: "user-dsl-lines",
      name: "saved",
      access: "private",
      graph: {
        nodes: [
          {
            id: "s",
            type: "nodetool.constant.String",
            data: { value: "a", valeu: "typo" }
          }
        ],
        edges: []
      }
    } as never);
    const report = (await run().invoke("validate_workflow", {
      workflow_id: saved.id
    })) as Report;
    const unknown = report.issues.find((i) => i.code === "unknown_property");
    expect(unknown?.severity).toBe("warning");
  });

  it("still validates the node(type) form, with a deprecation warning", async () => {
    const report = (await run().invoke("validate_workflow", {
      code: `const s = node("nodetool.constant.String", { value: "a" });
node("nodetool.output.Output", { name: "o", value: s.output() });
return graph();`
    })) as Report;
    expect(report.ok).toBe(true);
    const warning = report.issues.find((i) => i.code === "deprecated_program");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toContain(DSL);
  });

  it("returns a code_error with the program's line for a broken program", async () => {
    const report = (await run().invoke("validate_workflow", {
      code: `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";
const out = output({ name: "x", value: { nested: string({ value: "y" }).output() } });
return workflow(out);`
    })) as Report;
    expect(report.status).toBe("code_error");
    expect(report.error).toContain("holds a node output");
    expect(report.stack).toContain("your code, line 5");
  });
});

describe("a CodeAct action validating the graph it built", () => {
  it("throws with the line of the node at fault", async () => {
    const capabilityRun = run();
    const session = createChatCodeActSession({
      tools: ["validate_workflow", "create_workflow", "run_workflow"].map(
        (name) => ({
          name,
          description: `Tool ${name}.`,
          inputSchema: { type: "object", properties: {} }
        })
      ),
      executeTool: async (call) =>
        capabilityRun.invoke(call.name, call.args as Record<string, unknown>),
      sandboxPackages: [DSL],
      sandboxModuleCatalog: dslCatalog()
    });
    const code = `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";

const greeting = string({ value: "hello" });
const out = output({ value: greeting.output() });
const graph = workflow(out);
try {
  await nodetool.workflows.validate(graph);
  return "passed";
} catch (e) {
  return e.message;
}`;
    const observation = JSON.parse(await session.executeAction({ code })) as {
      ok: boolean;
      result?: unknown;
      error?: string;
    };
    expect(observation.error).toBeUndefined();
    expect(String(observation.result)).toContain("line 6: ");
  });
});

describe("a CodeAct action importing the workflow verbs", () => {
  it("gets the line on issues from the imported validate_workflow", async () => {
    const capabilityRun = run();
    const session = createChatCodeActSession({
      tools: [],
      executeTool: async (call) =>
        capabilityRun.invoke(call.name, call.args as Record<string, unknown>),
      sandboxPackages: [DSL],
      sandboxModuleCatalog: dslCatalog(),
      capabilityRun
    });
    const code = `import { workflow } from "${DSL}";
import { string } from "${DSL}/nodetool.constant";
import { output } from "${DSL}/nodetool.output";
import { validate_workflow } from "@nodetool-ai/sandbox-nodetool/workflows";

const greeting = string({ value: "hello" });
const out = output({
  value: greeting.output()
});
const report = await validate_workflow({ graph: workflow(out) });
return report.issues.filter((i) => i.nodeId === "output");`;
    const observation = JSON.parse(await session.executeAction({ code })) as {
      result?: Issue[];
      error?: string;
    };
    expect(observation.error).toBeUndefined();
    const issue = observation.result?.find((i) => i.severity === "error");
    expect(issue?.line).toBe(7);
    expect(issue?.message.startsWith("line 7: ")).toBe(true);
  });
});

describe("annotateNodeLines", () => {
  it("prefixes message, error or content once and leaves other nodes alone", () => {
    const value = {
      issues: [
        { nodeId: "a", message: "bad" },
        { nodeId: "b", message: "fine" }
      ],
      run: { nodes: [{ node_id: "a", error: "boom" }] },
      logs: [{ node_id: "a", content: "a failed" }]
    };
    const lines = { a: { line: 3, column: 1 } };
    annotateNodeLines(value, lines);
    annotateNodeLines(value, lines);
    expect(value.issues[0]).toEqual({
      nodeId: "a",
      message: "line 3: bad",
      line: 3
    });
    expect(value.issues[1]).toEqual({ nodeId: "b", message: "fine" });
    expect(value.run.nodes[0]).toEqual({
      node_id: "a",
      error: "line 3: boom",
      line: 3
    });
    expect(value.logs[0]?.content).toBe("line 3: a failed");
  });
});
