/**
 * Real-package regression tests for `packages/cli-apps`:
 * - `resolveJudge` rejecting unconfigured explicit `--judge-model` providers
 * - `app debug` short workflow IDs + pinned `WorkflowVersion.findByVersion`
 * - `app debug` / `app build` user-scoped workflow & JS script loading
 * - `app debug` / `app build` closing local DB before `process.exit()`
 * - `apps import-bundle` / `export-bundle` against real SQLite models
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveJudgeModelSpec } from "@nodetool-ai/agents";
import {
  Application,
  JsScript,
  JsScriptVersion,
  Project,
  Workflow,
  WorkflowVersion,
  initTestDb,
  publishApplication
} from "@nodetool-ai/models";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import { isShortResourceId } from "@nodetool-ai/protocol";
import type { BaseProvider } from "@nodetool-ai/runtime";
import {
  loadScopedWorkflow,
  registerAppCommands,
  resolveJudge
} from "../src/commands/app.js";
import { registerAppsCommands } from "../src/commands/apps.js";
import { runAppDebug } from "../src/app-debug/harness.js";

const localDbMocks = vi.hoisted(() => ({
  setupLocalDb: vi.fn().mockResolvedValue(undefined),
  closeLocalDb: vi.fn().mockResolvedValue(undefined)
}));

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb: localDbMocks.setupLocalDb,
  closeLocalDb: localDbMocks.closeLocalDb,
  LOCAL_USER_ID: "1"
}));

const tempDirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(
  register: (program: Command) => void,
  argv: string[]
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
  events: string[];
}> {
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  const events: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origExit = process.exit;
  localDbMocks.closeLocalDb.mockImplementation(async () => {
    events.push("closeLocalDb");
  });
  console.log = (...args: unknown[]) => {
    stdout += args.map(String).join(" ") + "\n";
  };
  console.error = (...args: unknown[]) => {
    stderr += args.map(String).join(" ") + "\n";
  };
  process.exit = ((code?: number) => {
    exitCode = code ?? 0;
    events.push(`exit:${exitCode}`);
    throw new Error(`__EXIT__${exitCode}`);
  }) as typeof process.exit;
  try {
    const program = new Command();
    program.exitOverride();
    register(program);
    await program.parseAsync(["node", "nodetool", ...argv]);
  } catch (e) {
    if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) throw e;
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exit = origExit;
  }
  return { stdout, stderr, exitCode, events };
}

const fakeProvider = (id: string): BaseProvider =>
  ({ provider: id }) as unknown as BaseProvider;

describe("resolveJudge", () => {
  const openai = fakeProvider("openai");
  const anthropic = fakeProvider("anthropic");
  const knownProviderIds = ["openai", "anthropic", "gemini", "openrouter"];

  it("throws when explicit --judge-model names a registered but unconfigured provider", () => {
    expect(() =>
      resolveJudge({
        builder: openai,
        builderModel: "gpt-5.4",
        explicit: "anthropic/claude-sonnet-4-6",
        providers: { openai },
        knownProviderIds,
        env: {},
        resolveSpec: resolveJudgeModelSpec
      })
    ).toThrow(/--judge-model names provider "anthropic", which is not configured/);
  });

  it("uses the explicit provider when it is configured", () => {
    const resolved = resolveJudge({
      builder: openai,
      builderModel: "gpt-5.4",
      explicit: "anthropic/claude-sonnet-4-6",
      providers: { openai, anthropic },
      knownProviderIds,
      env: {},
      resolveSpec: resolveJudgeModelSpec
    });
    expect(resolved).toEqual({
      provider: anthropic,
      model: "claude-sonnet-4-6"
    });
  });

  it("routes a bare model id to the builder provider", () => {
    const resolved = resolveJudge({
      builder: openai,
      builderModel: "gpt-5.4",
      explicit: "gpt-5.4-mini",
      providers: { openai },
      knownProviderIds,
      env: {},
      resolveSpec: resolveJudgeModelSpec
    });
    expect(resolved).toEqual({
      provider: openai,
      model: "gpt-5.4-mini"
    });
  });

  it("falls back to builder when NODETOOL_APP_JUDGE_MODEL names an unconfigured provider", () => {
    const resolved = resolveJudge({
      builder: openai,
      builderModel: "gpt-5.4",
      providers: { openai },
      knownProviderIds,
      env: { NODETOOL_APP_JUDGE_MODEL: "anthropic/claude-sonnet-4-6" },
      resolveSpec: resolveJudgeModelSpec
    });
    expect(resolved).toEqual({
      provider: openai,
      model: "gpt-5.4"
    });
  });

  it("does not select an unconfigured provider from default candidates", () => {
    const resolved = resolveJudge({
      builder: openai,
      builderModel: "gpt-5.4",
      providers: { openai },
      knownProviderIds,
      env: {},
      resolveSpec: resolveJudgeModelSpec
    });
    expect(resolved).toEqual({
      provider: openai,
      model: "gpt-5.4-mini"
    });
  });
});

describe("app debug & apps real-DB regressions", () => {
  beforeEach(() => {
    initTestDb();
    localDbMocks.setupLocalDb.mockReset().mockResolvedValue(undefined);
    localDbMocks.closeLocalDb.mockReset().mockResolvedValue(undefined);
  });

  it("resolves pinned WorkflowVersion via resolved full workflow.id for short IDs and closes DB before process.exit", async () => {
    const ownWfId = "aabbccddeeff00000000000000000001";
    const otherWfId = "aabbccddeeff00000000000000000002";
    const appId = "1234567890ab00000000000000000001";

    const v1Graph = {
      nodes: [
        {
          id: "in1",
          type: "nodetool.input.StringInput",
          data: { name: "prompt", value: "hi" }
        },
        {
          id: "out_v1",
          type: "nodetool.output.StringOutput",
          data: { name: "result_v1" }
        }
      ],
      edges: []
    };
    const liveGraph = {
      nodes: [
        {
          id: "in1",
          type: "nodetool.input.StringInput",
          data: { name: "prompt", value: "hi" }
        },
        {
          id: "out_v2",
          type: "nodetool.output.StringOutput",
          data: { name: "result_v2" }
        }
      ],
      edges: []
    };

    await Workflow.create<Workflow>({
      id: ownWfId,
      user_id: "1",
      name: "Own Workflow",
      graph: liveGraph
    });
    await Workflow.create<Workflow>({
      id: otherWfId,
      user_id: "2",
      name: "Foreign Colliding Prefix Workflow",
      graph: liveGraph
    });
    await WorkflowVersion.create<WorkflowVersion>({
      workflow_id: ownWfId,
      user_id: "1",
      name: "v1",
      graph: v1Graph,
      version: 1
    });

    // App binds the workflow by its 12-char short ID and pins version 1.
    const appDoc = {
      schemaVersion: 3,
      ui: {
        root: { props: { title: "Pinned Short ID App" } },
        content: [
          { type: "Markdown", props: { id: "Markdown-1", binding: "op:main/out:out_v1" } },
          {
            type: "Button",
            props: {
              id: "Button-1",
              label: "Run",
              events: [{ trigger: "click", kind: "run" }]
            }
          }
        ],
        zones: {}
      },
      operations: [
        {
          id: "main",
          name: "Run",
          workflowId: ownWfId.slice(0, 12),
          workflowVersion: 1,
          inputs: {},
          outputs: {},
          policy: "replace"
        }
      ],
      resources: [],
      variables: []
    };
    await Application.create<Application>({
      id: appId,
      user_id: "1",
      name: "Pinned Short ID App",
      document: JSON.stringify(appDoc)
    });

    const outDir = tempDir("app-debug-pinned-");
    const result = await runCli(registerAppCommands, [
      "app",
      "debug",
      appId.slice(0, 12),
      "--no-run",
      "--out",
      outDir,
      "--json"
    ]);

    expect(result.exitCode, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.verdict.ok, JSON.stringify(report.verdict)).toBe(true);
    expect(report.target.ref).toBe(appId);
    expect(result.events).toEqual(["closeLocalDb", "exit:0"]);

    // Error path must also close local DB before process.exit(1).
    const failed = await runCli(registerAppCommands, [
      "app",
      "debug",
      "missing-app-id",
      "--no-run"
    ]);
    expect(failed.exitCode).toBe(1);
    expect(failed.events).toEqual(["closeLocalDb", "exit:1"]);
  });

  it("scopes runAppDebug default loadScript to LOCAL_USER_ID", async () => {
    const ownScript = await JsScript.create<JsScript>({
      id: "script-own-1",
      user_id: "1",
      name: "Own Script",
      document: JSON.stringify({
        schemaVersion: 1,
        code: 'await output("result", "mine");',
        inputs: [],
        outputs: [{ name: "result", type: "string" }]
      })
    });
    const ownVer = await JsScriptVersion.snapshot(ownScript, {
      saveType: "manual"
    });

    const foreignScript = await JsScript.create<JsScript>({
      id: "script-foreign-2",
      user_id: "2",
      name: "Foreign Script",
      document: JSON.stringify({
        schemaVersion: 1,
        code: 'await output("result", "secret");',
        inputs: [],
        outputs: [{ name: "result", type: "string" }]
      })
    });
    const foreignVer = await JsScriptVersion.snapshot(foreignScript, {
      saveType: "manual"
    });

    const makeAppDoc = (scriptId: string, scriptVersion: number) => ({
      schemaVersion: 3,
      ui: {
        root: { props: { title: "Script App" } },
        content: [
          { type: "Markdown", props: { id: "Markdown-1", binding: "op:main/out:result" } },
          {
            type: "Button",
            props: {
              id: "Button-1",
              label: "Run",
              events: [{ trigger: "click", kind: "run" }]
            }
          }
        ],
        zones: {}
      },
      operations: [
        {
          id: "main",
          name: "Run",
          workflowId: "",
          target: { kind: "script", scriptId, scriptVersion },
          inputs: {},
          outputs: {},
          policy: "replace"
        }
      ],
      resources: [],
      variables: []
    });

    const foreignReport = await runAppDebug(
      "app-foreign-script",
      { run: false, outDir: tempDir("app-debug-foreign-script-") },
      {
        loadFromDb: async () => null,
        loadApplication: async (id) => ({
          id,
          name: "Script App",
          document: makeAppDoc(foreignScript.id, foreignVer.version)
        }),
        registry: new NodeRegistry()
      }
    );
    expect(foreignReport.verdict.ok).toBe(false);

    const ownReport = await runAppDebug(
      "app-own-script",
      { run: false, outDir: tempDir("app-debug-own-script-") },
      {
        loadFromDb: async () => null,
        loadApplication: async (id) => ({
          id,
          name: "Script App",
          document: makeAppDoc(ownScript.id, ownVer.version)
        }),
        registry: new NodeRegistry()
      }
    );
    expect(ownReport.verdict.ok, ownReport.verdict.issues.join("\n")).toBe(true);
  });

  it("persists scripts, strips workflowVersion, resolves short --project id, and leaks nothing on invalid --project in real SQLite", async () => {
    const projectId = "fedcba98765400000000000000000001";
    await Project.create<Project>({
      id: projectId,
      user_id: "1",
      name: "My Project"
    });
    await Project.create<Project>({
      id: "fedcba98765400000000000000000002",
      user_id: "2",
      name: "Other Project"
    });

    const dir = tempDir("apps-real-db-");
    const bundleFile = join(dir, "bundle.app.json");
    writeFileSync(
      bundleFile,
      JSON.stringify({
        schemaVersion: 1,
        name: "Full Bundle",
        description: "workflow + script",
        app: {
          schemaVersion: 3,
          ui: { root: { props: {} }, content: [], zones: {} },
          operations: [
            {
              id: "wf-op",
              name: "Run WF",
              workflowId: "wf-key",
              workflowVersion: 4,
              inputs: {},
              outputs: {},
              policy: "replace"
            },
            {
              id: "js-op",
              name: "Run Script",
              workflowId: "",
              target: { kind: "script", scriptId: "js-key", scriptVersion: 9 },
              inputs: {},
              outputs: {},
              policy: "replace"
            }
          ],
          resources: [],
          variables: []
        },
        workflows: [
          {
            key: "wf-key",
            name: "WF",
            graph: { nodes: [], edges: [] },
            version: 4
          }
        ],
        scripts: [
          {
            key: "js-key",
            name: "Helper",
            version: 9,
            document: {
              schemaVersion: 1,
              code: 'await output("out", "ok");',
              inputs: [],
              outputs: [{ name: "out", type: "string" }]
            }
          }
        ]
      }),
      "utf8"
    );

    // Invalid project must fail before creating any workflow or script rows.
    const bad = await runCli(registerAppsCommands, [
      "apps",
      "import-bundle",
      bundleFile,
      "--project",
      "000000000000"
    ]);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain("Project not found");
    expect(bad.events).toEqual(["closeLocalDb", "exit:1"]);
    const [wfAfterBad] = await Workflow.paginate("1");
    expect(wfAfterBad).toHaveLength(0);

    // Valid 12-char short project ID succeeds and writes everything under full projectId.
    const ok = await runCli(registerAppsCommands, [
      "apps",
      "import-bundle",
      bundleFile,
      "--project",
      projectId.slice(0, 12),
      "--json"
    ]);
    expect(ok.exitCode, ok.stderr).toBeNull();
    const created = JSON.parse(ok.stdout);
    const app = await Application.getForUser<Application>("1", created.id);
    expect(app?.project_id).toBe(projectId);
    const doc = app!.toDocument();
    expect(doc.operations[0]!.workflowVersion).toBeUndefined();
    expect(doc.operations[1]!.target).toMatchObject({
      kind: "script",
      scriptId: created.scripts[0].id,
      scriptVersion: 1
    });
    const scriptRow = await JsScript.getForUser<JsScript>("1", created.scripts[0].id);
    expect(scriptRow?.project_id).toBe(projectId);
    const verRow = await JsScriptVersion.findByVersion(created.scripts[0].id, 1);
    expect(verRow).not.toBeNull();

    // Publish and export --released via 12-char short application ID.
    await publishApplication(app!);
    const outFile = join(dir, "released.app.json");
    const exported = await runCli(registerAppsCommands, [
      "apps",
      "export-bundle",
      app!.id.slice(0, 12),
      "--released",
      "-o",
      outFile
    ]);
    expect(exported.exitCode, exported.stderr).toBeNull();
    expect(exported.events).toEqual(["closeLocalDb"]);
  });

  it("scopes workflow lookups to LOCAL_USER_ID and closes DB before app build exits", async () => {
    const ownId = "001122334455aaaaaaaaaaaaaaaaaaaa";
    const foreignId = "001122334455bbbbbbbbbbbbbbbbbbbb";
    const foreignOnlyId = "998877665544cccccccccccccccccccc";
    const foreignOnlyId2 = "998877665544dddddddddddddddddddd";

    await Workflow.create<Workflow>({
      id: ownId,
      user_id: "1",
      name: "Mine",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    await Workflow.create<Workflow>({
      id: foreignId,
      user_id: "2",
      name: "Foreign Colliding",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    await Workflow.create<Workflow>({
      id: foreignOnlyId,
      user_id: "2",
      name: "Foreign 1",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    await Workflow.create<Workflow>({
      id: foreignOnlyId2,
      user_id: "2",
      name: "Foreign 2",
      access: "private",
      graph: { nodes: [], edges: [] }
    });

    // Resolves own workflow by 12-char short ID despite foreign colliding prefix.
    const resolvedOwn = await loadScopedWorkflow(
      Workflow,
      "1",
      ownId.slice(0, 12),
      isShortResourceId
    );
    expect(resolvedOwn?.id).toBe(ownId);

    // Refuses foreign private workflow by full ID.
    expect(
      await loadScopedWorkflow(Workflow, "1", foreignId, isShortResourceId)
    ).toBeNull();

    // Does not leak or throw ambiguity on foreign-only short ID prefix.
    expect(
      await loadScopedWorkflow(
        Workflow,
        "1",
        foreignOnlyId.slice(0, 12),
        isShortResourceId
      )
    ).toBeNull();

    // `app build` closes local DB before process.exit on failure after DB setup.
    const failedBuild = await runCli(registerAppCommands, [
      "app",
      "build",
      "build a demo",
      "--provider",
      "nonexistent-provider-for-test",
      "--model",
      "m1",
      "--no-judge"
    ]);
    expect(failedBuild.exitCode).toBe(1);
    expect(failedBuild.events).toEqual(["closeLocalDb", "exit:1"]);
  });
});
