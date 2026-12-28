/**
 * Interactive native graph-runner routing tests (F1):
 * - Eligible local graphs route to `nodetool-graph-runner`, stream NDJSON
 *   messages, accept live `update_node_properties`, and persist outputs via
 *   `job.saveIfActive()`.
 * - Ineligible graphs (`canRun: false`) transparently fall back to TypeScript
 *   `WorkflowRunner`.
 * - Cancellation stops the native runner cooperatively and marks the job
 *   cancelled cleanly.
 * - `NODETOOL_NATIVE_GRAPH_RUNNER=0` disables native routing completely.
 * - Secrets temp files (`0o600`) are cleaned up after failure and secrets /
 *   `pythonWorkerToken` are redacted from WebSocket frames and `jobs.error`.
 */
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unpack } from "msgpackr";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import {
  clearNativeCanRunCache,
  evaluateNativeGraphEligibility,
  tryCreateNativeGraphSession,
  type NativeGraphRunnerAdapter
} from "../src/session/native-graph-session.js";
import { initTestDb, Job, Secret } from "@nodetool-ai/models";
import type { HydratedGraphData } from "@nodetool-ai/protocol";
import type { ProcessingContext, Workspace } from "@nodetool-ai/runtime";

vi.mock("@nodetool-ai/asset-services/thumbnail", async (orig) => {
  const actual =
    await orig<typeof import("@nodetool-ai/asset-services/thumbnail")>();
  return {
    ...actual,
    storeAssetWithThumbnail: vi.fn(async () => undefined),
    storeAssetThumbnail: vi.fn(async () => undefined),
    refreshAssetThumbnail: vi.fn(async () => undefined),
    generateThumbnailForStoredAsset: vi.fn(async () => undefined)
  };
});

class MockWebSocket implements WebSocketConnection {
  clientState: "connected" | "disconnected" = "connected";
  applicationState: "connected" | "disconnected" = "connected";
  sentBytes: Uint8Array[] = [];
  sentText: string[] = [];
  closed = false;

  async accept(): Promise<void> {
    return;
  }
  async receive(): Promise<WebSocketReceiveFrame> {
    return { type: "websocket.disconnect" };
  }
  async sendBytes(data: Uint8Array): Promise<void> {
    this.sentBytes.push(data);
  }
  async sendText(data: string): Promise<void> {
    this.sentText.push(data);
  }
  async close(): Promise<void> {
    this.closed = true;
    this.clientState = "disconnected";
    this.applicationState = "disconnected";
  }
}

function decodeAll(ws: MockWebSocket): Record<string, unknown>[] {
  return [
    ...ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>),
    ...ws.sentText.map((t) => JSON.parse(t) as Record<string, unknown>)
  ];
}

const tempDirs: string[] = [];
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) {
    savedEnv.set(key, process.env[key]);
  }
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function restoreEnv(): void {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createStubGraphRunner(
  body: string
): Promise<{ dir: string; runner: string; guest: string }> {
  const dir = await makeTempDir("ws-native-graph-runner-");
  const runner = join(dir, "nodetool-graph-runner");
  const guest = join(dir, "guest.js");
  await writeFile(guest, "// stub guest bundle\n", "utf8");
  const script = `#!${process.execPath}\n${body}\n`;
  await writeFile(runner, script, { encoding: "utf8", mode: 0o755 });
  await chmod(runner, 0o755);
  return { dir, runner, guest };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("Native graph runner eligibility & caching", () => {
  const simpleGraph: HydratedGraphData = {
    nodes: [
      {
        id: "n1",
        type: "nodetool.text.Concat",
        name: "Concat",
        properties: {},
        is_streaming_input: false,
        is_streaming_output: false,
        is_controlled: false,
        is_join_node: false,
        is_trigger: false,
        retry_safe: false
      }
    ],
    edges: []
  };

  const fakeCtx = {
    hasProviderResolver: false,
    modelInterfaces: {},
    getSecret: async () => null,
    postMessage: () => {},
    cleanupHostScratch: async () => {}
  } as unknown as ProcessingContext;

  const availableAdapter: NativeGraphRunnerAdapter = {
    resolveRuntime: () => ({
      binary: "/opt/bin/nodetool-graph-runner",
      guestBundle: "/opt/bin/guest.js"
    }),
    isAvailable: () => true,
    checkCanRun: vi.fn(async () => ({ canRun: true, reason: "" })),
    startRun: vi.fn()
  };

  beforeEach(() => {
    clearNativeCanRunCache();
  });

  it("gates on env flag, shared server, postgres, virtual workspace, supervisor, streaming inputs, and ui_* tools", () => {
    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: {},
        adapter: availableAdapter
      })
    ).toMatchObject({ eligible: true });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: { NODETOOL_NATIVE_GRAPH_RUNNER: "0" },
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "disabled_by_env" });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: { ENFORCE_AUTH: "true" },
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "shared_server" });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: { NODETOOL_NODE_PROFILE: "cloud" },
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "shared_server" });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: { DATABASE_URL: "postgresql://user:pass@host/db" },
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "postgres_server" });

    // Explicit NODETOOL_NATIVE_GRAPH_RUNNER=1 overrides shared-server gating
    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        env: { ENFORCE_AUTH: "true", NODETOOL_NATIVE_GRAPH_RUNNER: "1" },
        adapter: availableAdapter
      })
    ).toMatchObject({ eligible: true });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: { localDir: null } as unknown as Workspace,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "virtual_workspace" });

    expect(
      evaluateNativeGraphEligibility({
        graph: simpleGraph,
        context: fakeCtx,
        workspace: null,
        supervise: true,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "supervisor_requested" });

    const streamingGraph: HydratedGraphData = {
      nodes: [{ ...simpleGraph.nodes[0], is_streaming_input: true }],
      edges: []
    };
    expect(
      evaluateNativeGraphEligibility({
        graph: streamingGraph,
        context: fakeCtx,
        workspace: null,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "streaming_input_node" });

    const uiToolGraph: HydratedGraphData = {
      nodes: [
        {
          ...simpleGraph.nodes[0],
          properties: { tools: ["ui_open_panel"] }
        }
      ],
      edges: []
    };
    expect(
      evaluateNativeGraphEligibility({
        graph: uiToolGraph,
        context: fakeCtx,
        workspace: null,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "ui_tool_callbacks" });
  });

  it("caches checkCanRunGraph results for identical node-type sets and grants", async () => {
    const checkCanRun = vi.fn(async () => ({
      canRun: false,
      reason: "Node type server.Only does not run locally"
    }));
    const adapter: NativeGraphRunnerAdapter = {
      ...availableAdapter,
      checkCanRun
    };

    const opts = {
      graph: simpleGraph,
      context: fakeCtx,
      workspace: null,
      userId: "1",
      jobId: "cache-j1",
      workflowId: "wf-cache",
      projectId: null,
      params: {},
      env: {},
      adapter
    };

    const first = await tryCreateNativeGraphSession(opts);
    const second = await tryCreateNativeGraphSession({
      ...opts,
      jobId: "cache-j2"
    });
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(checkCanRun).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(process.platform === "win32")(
  "WebSocketClientSession interactive routing to nodetool-graph-runner",
  () => {
    let ws: MockWebSocket;
    let session: WebSocketClientSession;

    beforeEach(async () => {
      await initTestDb();
      clearNativeCanRunCache();
      vi.clearAllMocks();
      ws = new MockWebSocket();
    });

    afterEach(async () => {
      if (session) {
        await session.disconnect();
      }
      restoreEnv();
      clearNativeCanRunCache();
      await Promise.all(
        tempDirs
          .splice(0)
          .map((dir) => rm(dir, { recursive: true, force: true }))
      );
    });

    it("routes eligible local graph to native runner, streams messages, handles live update_node_properties, and persists outputs", async () => {
      const captureDir = await makeTempDir("ws-native-live-");
      const captureFile = join(captureDir, "capture.json");
      const stub = await createStubGraphRunner(`
        const fs = require("node:fs");
        const readline = require("node:readline");
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const jobIdx = args.indexOf("--job-id");
        const jobId = jobIdx >= 0 ? args[jobIdx + 1] : "job";
        const receivedControls = [];
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "edge_update", edge_id: "e1", status: "active", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "node_update", node_id: "n1", node_name: "Synth", node_type: "nodetool.audio.Oscillator", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "node_progress", node_id: "n1", progress: 1, total: 2, job_id: jobId }) + "\\n");
        const rl = readline.createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const cmd = JSON.parse(line);
          receivedControls.push(cmd);
          if (cmd.type === "update_node_properties") {
            fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ args, receivedControls }));
            process.stdout.write(JSON.stringify({
              type: "output_update",
              node_id: "out1",
              node_name: "result",
              output_name: "output",
              value: "freq=" + cmd.properties.frequency,
              output_type: "str",
              metadata: {},
              job_id: jobId
            }) + "\\n");
            process.stdout.write(JSON.stringify({
              type: "node_update",
              node_id: "n1",
              node_name: "Synth",
              node_type: "nodetool.audio.Oscillator",
              status: "completed",
              job_id: jobId
            }) + "\\n");
            process.stdout.write(JSON.stringify({ type: "job_update", status: "completed", job_id: jobId }) + "\\n");
            process.stdout.write(JSON.stringify({
              type: "job_update",
              status: "completed",
              job_id: jobId,
              result: { outputs: { result: ["freq=" + cmd.properties.frequency] } }
            }) + "\\n");
            process.exit(0);
          }
        });
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      const tsExecutorSpy = vi.fn(async () => ({ output: "from-ts" }));
      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: tsExecutorSpy })
      });
      await session.connect(ws);

      const saveIfActiveSpy = vi.spyOn(Job.prototype, "saveIfActive");

      await session.jobs.runJob({
        job_id: "job-native-ok",
        workflow_id: "wf-native-ok",
        graph: {
          nodes: [
            {
              id: "n1",
              type: "nodetool.audio.Oscillator",
              name: "Synth",
              data: { frequency: 440 }
            },
            {
              id: "out1",
              type: "nodetool.output.StringOutput",
              name: "result",
              data: { name: "result" }
            }
          ],
          edges: [
            {
              id: "e1",
              source: "n1",
              sourceHandle: "output",
              target: "out1",
              targetHandle: "value"
            }
          ]
        }
      });

      await waitForCondition(() =>
        decodeAll(ws).some(
          (m) => m.type === "node_progress" && m.node_id === "n1"
        )
      );

      // Push live parameter change over WebSocket command router.
      const updateReply = await session.commands.handle(
        "update_node_properties",
        {
          job_id: "job-native-ok",
          node_id: "n1",
          properties: { frequency: 880 }
        }
      );
      expect(updateReply).toEqual({ applied: true });

      await waitForCondition(() =>
        decodeAll(ws).some(
          (m) => m.type === "job_update" && m.status === "completed"
        )
      );

      // Wait for streamJobMessages finally block to finish persisting.
      await waitForCondition(() => !session.jobs.hasActiveJob("job-native-ok"));

      expect(tsExecutorSpy).not.toHaveBeenCalled();
      expect(saveIfActiveSpy).toHaveBeenCalled();

      const frames = decodeAll(ws);
      expect(
        frames.some((m) => m.type === "edge_update" && m.edge_id === "e1")
      ).toBe(true);
      expect(
        frames.some(
          (m) =>
            m.type === "node_update" &&
            m.node_id === "n1" &&
            m.status === "completed"
        )
      ).toBe(true);
      expect(
        frames.some(
          (m) => m.type === "output_update" && m.value === "freq=880"
        )
      ).toBe(true);

      const completedUpdates = frames.filter(
        (m) => m.type === "job_update" && m.status === "completed"
      );
      expect(completedUpdates).toHaveLength(1);
      expect(
        (completedUpdates[0]?.result as { outputs?: Record<string, unknown[]> })
          ?.outputs
      ).toEqual({ result: ["freq=880"] });

      const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
        args: string[];
        receivedControls: Array<Record<string, unknown>>;
      };
      expect(captured.args).toContain("--control-stdin");
      expect(captured.args).toContain("--exit-on-stdin-close");
      expect(captured.args).toContain("--job-summary");
      expect(captured.receivedControls).toEqual([
        {
          type: "update_node_properties",
          node_id: "n1",
          properties: { frequency: 880 }
        }
      ]);

      const persisted = await Job.get<Job>("job-native-ok");
      expect(persisted?.status).toBe("completed");
      expect(persisted?.runOutputs()).toEqual({ result: ["freq=880"] });
    });

    it("transparently falls back to TypeScript WorkflowRunner when checkCanRunGraph returns canRun: false", async () => {
      const stub = await createStubGraphRunner(`
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({
            can_run: false,
            reason: "Node type server.ExclusiveNode does not run locally"
          }) + "\\n");
          process.exit(0);
        }
        process.stderr.write("should not spawn run for ineligible graph\\n");
        process.exit(9);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      const tsExecutorSpy = vi.fn(async () => ({ output: "ts-fallback-ok" }));
      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: tsExecutorSpy })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-fallback-ineligible",
        workflow_id: "wf-fallback",
        graph: {
          nodes: [
            {
              id: "n1",
              type: "server.ExclusiveNode",
              name: "Exclusive",
              data: {}
            }
          ],
          edges: []
        }
      });

      await waitForCondition(
        () => !session.jobs.hasActiveJob("job-fallback-ineligible")
      );

      expect(tsExecutorSpy).toHaveBeenCalledTimes(1);
      const frames = decodeAll(ws);
      expect(
        frames.some(
          (m) => m.type === "job_update" && m.status === "completed"
        )
      ).toBe(true);
      const persisted = await Job.get<Job>("job-fallback-ineligible");
      expect(persisted?.status).toBe("completed");
    });

    it("stops the native runner on cancel_job and marks the job cancelled cleanly", async () => {
      const captureDir = await makeTempDir("ws-native-cancel-");
      const captureFile = join(captureDir, "cancel.json");
      const stub = await createStubGraphRunner(`
        const fs = require("node:fs");
        const readline = require("node:readline");
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const jobIdx = args.indexOf("--job-id");
        const jobId = jobIdx >= 0 ? args[jobIdx + 1] : "job";
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "node_update", node_id: "n1", node_name: "Slow", node_type: "nodetool.text.Slow", status: "running", job_id: jobId }) + "\\n");
        const rl = readline.createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const cmd = JSON.parse(line);
          if (cmd.type === "cancel") {
            fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ cancelledViaStdin: true }));
            process.stdout.write(JSON.stringify({ type: "job_update", status: "cancelled", job_id: jobId }) + "\\n");
            process.exit(1);
          }
        });
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      session = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            throw new Error("TS runner should not execute");
          }
        })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-native-cancel",
        workflow_id: "wf-cancel",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.text.Slow", name: "Slow", data: {} }
          ],
          edges: []
        }
      });

      await waitForCondition(() =>
        decodeAll(ws).some(
          (m) =>
            m.type === "node_update" &&
            m.node_id === "n1" &&
            m.status === "running"
        )
      );

      const cancelReply = await session.jobs.cancelJob(
        "job-native-cancel",
        "wf-cancel"
      );
      expect(cancelReply.message).toBe("Job cancellation requested");

      await waitForCondition(
        () => !session.jobs.hasActiveJob("job-native-cancel")
      );

      const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
        cancelledViaStdin: boolean;
      };
      expect(captured.cancelledViaStdin).toBe(true);

      const frames = decodeAll(ws);
      expect(
        frames.some(
          (m) => m.type === "job_update" && m.status === "cancelled"
        )
      ).toBe(true);

      const persisted = await Job.get<Job>("job-native-cancel");
      expect(persisted?.status).toBe("cancelled");
    });

    it("disables native routing when NODETOOL_NATIVE_GRAPH_RUNNER=0 and uses TypeScript WorkflowRunner", async () => {
      const markerDir = await makeTempDir("ws-native-disabled-");
      const markerFile = join(markerDir, "invoked.txt");
      const stub = await createStubGraphRunner(`
        const fs = require("node:fs");
        fs.writeFileSync(${JSON.stringify(markerFile)}, "invoked");
        process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
        process.exit(0);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", "0");

      const tsExecutorSpy = vi.fn(async () => ({ output: "from-ts-disabled" }));
      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: tsExecutorSpy })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-native-disabled",
        workflow_id: "wf-disabled",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.text.Concat", name: "Concat", data: {} }
          ],
          edges: []
        }
      });

      await waitForCondition(
        () => !session.jobs.hasActiveJob("job-native-disabled")
      );

      expect(tsExecutorSpy).toHaveBeenCalledTimes(1);
      expect(existsSync(markerFile)).toBe(false);
      const persisted = await Job.get<Job>("job-native-disabled");
      expect(persisted?.status).toBe("completed");
    });

    it("cleans up 0o600 graph and secrets temp files and redacts secrets and pythonWorkerToken on error", async () => {
      const captureDir = await makeTempDir("ws-native-secrets-");
      const captureFile = join(captureDir, "secrets-meta.json");
      const apiSecretValue = "sk-super-secret-provider-key-987654";
      const pythonTokenValue = "py-worker-secret-token-abcdef123";

      await Secret.upsert({
        userId: "1",
        key: "OPENAI_API_KEY",
        value: apiSecretValue
      });

      const stub = await createStubGraphRunner(`
        const fs = require("node:fs");
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const flag = (name) => {
          const idx = args.indexOf(name);
          return idx >= 0 ? args[idx + 1] : null;
        };
        const graphPath = flag("--graph");
        const secretsPath = flag("--secrets");
        const pyToken = flag("--python-worker-token");
        const secretsObj = secretsPath ? JSON.parse(fs.readFileSync(secretsPath, "utf8")) : {};
        fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
          graphPath,
          secretsPath,
          graphMode: graphPath ? (fs.statSync(graphPath).mode & 0o777) : null,
          secretsMode: secretsPath ? (fs.statSync(secretsPath).mode & 0o777) : null,
          hasSecretKey: secretsObj.OPENAI_API_KEY === ${JSON.stringify(apiSecretValue)},
          hasPyToken: pyToken === ${JSON.stringify(pythonTokenValue)}
        }));
        const jobId = flag("--job-id") || "job";
        const leakedErr = "Auth failure key=" + secretsObj.OPENAI_API_KEY + " token=" + pyToken;
        process.stderr.write("stderr leak: " + leakedErr + "\\n");
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "node_update",
          node_id: "n1",
          node_name: "LLM",
          node_type: "nodetool.llm.Generate",
          status: "error",
          error: leakedErr,
          job_id: jobId
        }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "job_update",
          status: "failed",
          error: leakedErr,
          job_id: jobId
        }) + "\\n");
        process.exit(1);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);
      setEnv("NODETOOL_PYTHON_WORKER_URL", "wss://worker.local/ws");
      setEnv("NODETOOL_PYTHON_WORKER_TOKEN", pythonTokenValue);

      session = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            throw new Error("TS runner should not execute");
          }
        })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-native-secret-err",
        workflow_id: "wf-secret-err",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.llm.Generate", name: "LLM", data: {} }
          ],
          edges: []
        }
      });

      await waitForCondition(
        () => !session.jobs.hasActiveJob("job-native-secret-err")
      );

      const meta = JSON.parse(await readFile(captureFile, "utf8")) as {
        graphPath: string;
        secretsPath: string;
        graphMode: number;
        secretsMode: number;
        hasSecretKey: boolean;
        hasPyToken: boolean;
      };
      expect(meta.graphMode).toBe(0o600);
      expect(meta.secretsMode).toBe(0o600);
      expect(meta.hasSecretKey).toBe(true);
      expect(meta.hasPyToken).toBe(true);

      // Temp files and temp dir must be removed after failure.
      expect(existsSync(meta.graphPath)).toBe(false);
      expect(existsSync(meta.secretsPath)).toBe(false);
      expect(existsSync(dirname(meta.graphPath))).toBe(false);

      // Outbound WS frames must never leak secrets or pythonWorkerToken.
      const serializedFrames = JSON.stringify(decodeAll(ws));
      expect(serializedFrames).toContain("[REDACTED]");
      expect(serializedFrames).not.toContain(apiSecretValue);
      expect(serializedFrames).not.toContain(pythonTokenValue);

      // Persisted jobs.error must be failed and fully redacted.
      const persisted = await Job.get<Job>("job-native-secret-err");
      expect(persisted?.status).toBe("failed");
      expect(persisted?.error).toContain("[REDACTED]");
      expect(persisted?.error).not.toContain(apiSecretValue);
      expect(persisted?.error).not.toContain(pythonTokenValue);
    });
  }
);
