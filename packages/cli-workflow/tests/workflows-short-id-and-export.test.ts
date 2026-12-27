import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeLocalDb, setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { Asset, Project, Workflow } from "@nodetool-ai/models";
import { ExecutionSession } from "@nodetool-ai/execution";
import { pushDslWorkflow } from "../src/commands/dsl.js";

describe("workflows export-example, dsl push short project ID, and workflows run short ID", () => {
  let tempDir: string;
  let assetsDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-workflow-regressions-")));
    const dbDir = join(tempDir, "db");
    assetsDir = join(tempDir, "assets");
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    setEnv("DB_PATH", join(dbDir, "regressions.sqlite3"));
    setEnv("DATABASE_URL", undefined);
    setEnv("ASSET_FOLDER", assetsDir);
    setEnv("NODETOOL_API_URL", undefined);
    setEnv("NODETOOL_DAEMON", "0");
    setEnv("NODETOOL_TRACE_FILE", "");
    setEnv("NODETOOL_TRACE_STDOUT", "");
    setEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeLocalDb().catch(() => undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("exports a local workflow JSON file with workflows export-example in ESM and initializes DB for bare asset:// refs", async () => {
    const assetId = "a1b2c3d4e5f600000000000000000001";
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(join(assetsDir, `${assetId}.png`), pngBytes);

    await setupLocalDb({ unlockSecrets: false });
    await Asset.create<Asset>({
      id: assetId,
      user_id: "1",
      name: "hero.png",
      content_type: "image/png"
    });
    // Close DB so export-example must initialize it when resolving the bare asset://<id> ref.
    await closeLocalDb();

    const workflowPath = join(tempDir, "hero-flow.json");
    writeFileSync(
      workflowPath,
      JSON.stringify({
        name: "Hero Example",
        description: "Uses a local asset",
        tags: ["demo"],
        graph: {
          nodes: [
            {
              id: "img1",
              type: "nodetool.constant.Image",
              data: {
                value: {
                  type: "image",
                  uri: `asset://${assetId}`,
                  asset_id: assetId
                }
              }
            }
          ],
          edges: []
        }
      })
    );

    const outAssetsDir = join(tempDir, "exported-assets");
    const outExamplesDir = join(tempDir, "exported-examples");

    const { createProgram } = await import("../src/index.js");
    const stdout: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      stdout.push(parts.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const program = await createProgram();
    program.exitOverride();
    await program.parseAsync([
      "node",
      "nodetool",
      "workflows",
      "export-example",
      workflowPath,
      "--assets-dir",
      outAssetsDir,
      "--examples-dir",
      outExamplesDir
    ]);

    const outPath = join(outExamplesDir, "nodetool-base", "Hero_Example.json");
    expect(stdout).toContain(outPath);
    expect(existsSync(outPath)).toBe(true);
    const exported = JSON.parse(readFileSync(outPath, "utf8")) as {
      name: string;
      graph: { nodes: Array<{ data: { value: { uri: string } } }> };
    };
    expect(exported.name).toBe("Hero Example");
    expect(exported.graph.nodes[0]?.data.value.uri).toMatch(/^package:\/\/nodetool-base\//);
  });

  it("persists the full project ID when dsl push receives a 12-character short project ID", async () => {
    await setupLocalDb({ unlockSecrets: false });
    const fullProjectId = "11112222333300000000000000000099";
    await Project.create<Project>({
      id: fullProjectId,
      user_id: "1",
      name: "Target Project"
    });

    const workflowFile = join(tempDir, "sample.json");
    writeFileSync(
      workflowFile,
      JSON.stringify({
        nodes: [
          {
            id: "s1",
            type: "nodetool.constant.String",
            data: { value: "hi" }
          }
        ],
        edges: []
      })
    );

    const shortProjectId = fullProjectId.slice(0, 12);
    const first = await pushDslWorkflow(workflowFile, {
      userId: "1",
      projectId: shortProjectId
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.created).toBe(true);
    expect(first.project_id).toBe(fullProjectId);

    const stored = await Workflow.get<Workflow>(first.id);
    expect(stored?.project_id).toBe(fullProjectId);

    // Re-pushing with the same short project ID must find and update the existing workflow.
    const second = await pushDslWorkflow(workflowFile, {
      userId: "1",
      projectId: shortProjectId
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(second.project_id).toBe(fullProjectId);
  });

  it("passes the resolved full workflow ID to ExecutionSession and ProcessingContext when workflows run gets a 12-char short ID", async () => {
    await setupLocalDb({ unlockSecrets: false });
    const fullWorkflowId = "44445555666600000000000000000077";
    await Workflow.create<Workflow>({
      id: fullWorkflowId,
      user_id: "1",
      name: "Short ID Workflow",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow",
      project_id: "default"
    });

    let capturedWorkflowId: string | null | undefined;
    let capturedContextWorkflowId: string | null | undefined;
    vi.spyOn(ExecutionSession, "create").mockImplementationOnce((async (opts) => {
      capturedWorkflowId = opts.workflowId;
      capturedContextWorkflowId = opts.context?.workflowId;
      return {
        messages: (async function* () {})(),
        result: Promise.resolve({
          status: "completed",
          outputs: {}
        })
      };
    }) as typeof ExecutionSession.create);

    let exitCode: number | undefined;
    const exitSentinel = new Error("PROCESS_EXIT");
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      if (exitCode === undefined) exitCode = code;
      throw exitSentinel;
    }) as never);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { createProgram } = await import("../src/index.js");
    const program = await createProgram();
    program.exitOverride();
    try {
      await program.parseAsync([
        "node",
        "nodetool",
        "workflows",
        "run",
        fullWorkflowId.slice(0, 12),
        "--workspace",
        join(tempDir, "ws"),
        "--json"
      ]);
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }

    expect(exitCode).toBe(0);
    expect(capturedWorkflowId).toBe(fullWorkflowId);
    expect(capturedContextWorkflowId).toBe(fullWorkflowId);
  });
});
