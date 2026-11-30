/**
 * `nodetool workflows init` and `nodetool dsl push`: a fresh scaffold
 * type-checks with tsc, runs with `nodetool run`, and pushes to the library,
 * where a second push updates the same workflow.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  WORKFLOW_PROJECT_TSCONFIG,
  workflowProjectFiles,
  workflowSlug,
  writeWorkflowProject
} from "../src/commands/workflow-project.js";
import { DSL_PUSH_VERSION_NAME, defaultWorkflowName } from "../src/commands/dsl.js";

const repoRoot = resolve(import.meta.dirname, "../../..");
const cli = fileURLToPath(new URL("../dist/nodetool.js", import.meta.url));

describe("workflow project scaffold", () => {
  it("names files and scripts after the workflow", () => {
    const project = workflowProjectFiles({ name: "Caption images!", dslVersion: "^1.2.3" });
    expect(project.workflowFile).toBe("caption-images.ts");
    expect(Object.keys(project.files).sort()).toEqual(
      [".gitignore", "AGENTS.md", "CLAUDE.md", "caption-images.ts", "package.json", "tsconfig.json"]
    );
    const pkg = JSON.parse(project.files["package.json"] ?? "{}") as {
      dependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.dependencies["@nodetool-ai/dsl"]).toBe("^1.2.3");
    expect(pkg.scripts["push"]).toBe('nodetool dsl push caption-images.ts --name "Caption images!"');
    expect(project.files["caption-images.ts"]).toContain("export const captionImages = workflow(");
    expect(project.files["CLAUDE.md"]).toBe("@AGENTS.md\n");
  });

  it("slugs any name to a file name", () => {
    expect(workflowSlug("Ünïcode  Pipeline 2")).toBe("unicode-pipeline-2");
    expect(workflowSlug("!!!")).toBe("workflow");
    expect(workflowProjectFiles({ name: "3d scenes", dslVersion: "*" }).files["3d-scenes.ts"])
      .toContain("export const workflow3dScenes = workflow(");
    expect(defaultWorkflowName("/tmp/a/caption-images.ts")).toBe("caption-images");
  });

  it("uses the compiler options the DSL recipes are checked with", () => {
    const recipes = JSON.parse(
      readFileSync(join(repoRoot, "packages/dsl/recipes/tsconfig.json"), "utf8")
    ) as unknown;
    expect(recipes).toEqual(WORKFLOW_PROJECT_TSCONFIG);
  });

  it("refuses a directory that is not empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-init-"));
    try {
      writeFileSync(join(dir, "keep.txt"), "mine");
      expect(() => writeWorkflowProject(dir, { name: "x", dslVersion: "*" })).toThrow(/not empty/);
      expect(readFileSync(join(dir, "keep.txt"), "utf8")).toBe("mine");
      expect(writeWorkflowProject(dir, { name: "x", dslVersion: "*" }, true).files).toContain("x.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fresh scaffold end to end", () => {
  let root: string;
  let project: string;
  let databasePath: string;
  let env: NodeJS.ProcessEnv;

  function nodetool(args: string[], cwd = project) {
    return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 120_000 });
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "nodetool-scaffold-"));
    databasePath = join(root, "nodetool.sqlite");
    env = {
      ...process.env,
      HOME: root,
      XDG_DATA_HOME: join(root, "data"),
      DB_PATH: databasePath,
      DATABASE_URL: "",
      NODETOOL_API_URL: "",
      SECRETS_MASTER_KEY: "scaffold-test-master-key-0123456789",
      LOG_LEVEL: "ERROR",
      NODETOOL_TRACE_FILE: "",
      NODETOOL_TRACE_STDOUT: "",
      OTEL_EXPORTER_OTLP_ENDPOINT: ""
    };
    const init = execFileSync(
      process.execPath,
      [cli, "workflows", "init", "Topic notes", "--dir", join(root, "topic-notes"), "--json"],
      { cwd: root, env, encoding: "utf8", timeout: 120_000 }
    );
    project = (JSON.parse(init) as { directory: string }).directory;
    // Stand-in for `npm install`: the workspace packages the scaffold names.
    for (const name of ["@nodetool-ai/dsl", "@types/node"]) {
      const link = join(project, "node_modules", name);
      mkdirSync(dirname(link), { recursive: true });
      const target = name === "@nodetool-ai/dsl"
        ? join(repoRoot, "packages/dsl")
        : join(repoRoot, "node_modules", name);
      symlinkSync(target, link, "dir");
    }
  }, 120_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("type-checks with tsc and the scaffold's tsconfig", () => {
    const config = ts.getParsedCommandLineOfConfigFile(join(project, "tsconfig.json"), {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); }
    });
    if (!config) throw new Error("tsconfig.json did not parse");
    expect(config.fileNames.map((f) => f.slice(project.length + 1))).toEqual(["topic-notes.ts"]);
    const program = ts.createProgram(config.fileNames, config.options);
    const diagnostics = ts.getPreEmitDiagnostics(program).map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, "\n")
    );
    expect(diagnostics).toEqual([]);
  }, 120_000);

  it("runs with nodetool run", () => {
    const result = nodetool(["run", "topic-notes.ts", "--json"]);
    expect(result.stderr).not.toMatch(/Error/);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      topicNotes: { heading: "Notes on rivers", shout: "Notes on rivers!" }
    });
  }, 120_000);

  it("pushes to the library, and a second push updates the same workflow", () => {
    const first = nodetool(["dsl", "push", "topic-notes.ts", "--name", "Topic notes", "--json"]);
    expect(first.status, first.stderr).toBe(0);
    const created = JSON.parse(first.stdout) as { ok: boolean; id: string; created: boolean; node_count: number };
    expect(created).toMatchObject({ ok: true, created: true });
    expect(created.node_count).toBeGreaterThan(0);

    const second = nodetool(["dsl", "push", "topic-notes.ts", "--name", "Topic notes", "--json"]);
    expect(second.status, second.stderr).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ ok: true, created: false, id: created.id });

    // The suite stubs @nodetool-ai/models, so read the row in a child process.
    const read = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { initDb, Workflow, WorkflowVersion } from "@nodetool-ai/models";
initDb(${JSON.stringify(databasePath)});
const row = await Workflow.get(${JSON.stringify(created.id)});
const versions = await WorkflowVersion.listForWorkflow(${JSON.stringify(created.id)});
console.log(JSON.stringify({ name: row.name, nodes: row.graph.nodes, versions: versions.map((v) => v.name) }));`
      ],
      { cwd: repoRoot, env, encoding: "utf8", timeout: 60_000 }
    );
    expect(read.status, read.stderr).toBe(0);
    const stored = JSON.parse(read.stdout.trim().split("\n").pop() ?? "{}") as {
      name: string;
      nodes: Array<{ type: string; data?: unknown; ui_properties?: { position?: unknown } }>;
      versions: string[];
    };
    expect(stored.name).toBe("Topic notes");
    expect(stored.nodes.map((node) => node.type)).toContain("nodetool.text.Template");
    // Stored shape: properties under `data`, every node placed.
    for (const node of stored.nodes) {
      expect(node).toHaveProperty("data");
      expect(node.ui_properties).toHaveProperty("position");
    }
    expect(stored.versions).toContain(DSL_PUSH_VERSION_NAME);
  }, 240_000);

  it("refuses a file that does not validate", () => {
    writeFileSync(
      join(project, "broken.ts"),
      [
        'import { workflow, createNode } from "@nodetool-ai/dsl";',
        "export const broken = workflow({}, () => ({",
        '  value: createNode<{ output: string }, "output">("nodetool.nope.Missing", {}, { outputNames: ["output"], defaultOutput: "output" })',
        "}));",
        ""
      ].join("\n")
    );
    const result = nodetool(["dsl", "push", "broken.ts"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Not saved");
    expect(result.stderr).toContain("unknown_node");
  }, 120_000);
});
