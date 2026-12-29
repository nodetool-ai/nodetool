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
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  NativeGraphSession,
  tryCreateNativeGraphSession,
  type NativeGraphRunnerAdapter
} from "../src/session/native-graph-session.js";
import { executeRawQuery, initTestDb, Job, Secret } from "@nodetool-ai/models";
import { findRunForSource } from "@nodetool-ai/execution";
import type { GraphRunnerProcess } from "@nodetool-ai/native-runtime";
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
  await mkdir(join(dir, "guest.assets"), { recursive: true });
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

  it("ASTRA-F-TS-1: rejects external streaming input nodes using is_streaming_output (RealtimeAudioInput metadata)", () => {
    const realtimeAudioGraph: HydratedGraphData = {
      nodes: [
        {
          id: "audio_in",
          type: "nodetool.input.RealtimeAudioInput",
          name: "Realtime Audio Input",
          properties: { name: "audio" },
          is_streaming_input: false,
          is_streaming_output: true,
          is_controlled: false,
          is_join_node: false,
          is_trigger: false,
          retry_safe: false
        },
        {
          id: "n2",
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
      edges: [
        {
          id: "e1",
          source: "audio_in",
          sourceHandle: "audio",
          target: "n2",
          targetHandle: "a",
          edge_type: "data"
        }
      ]
    };

    expect(
      evaluateNativeGraphEligibility({
        graph: realtimeAudioGraph,
        context: fakeCtx,
        workspace: null,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "streaming_input_node" });
  });

  it("ASTRA-F-TS-18: gates workspace-dependent graphs across null, local, and virtual workspaces", () => {
    const fileGraph: HydratedGraphData = {
      nodes: [
        {
          id: "save1",
          type: "nodetool.text.SaveText",
          name: "Save Text",
          properties: { filename: "out.txt" },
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

    expect(
      evaluateNativeGraphEligibility({
        graph: fileGraph,
        context: fakeCtx,
        workspace: null,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "no_workspace" });

    expect(
      evaluateNativeGraphEligibility({
        graph: fileGraph,
        context: fakeCtx,
        workspace: { localDir: "/tmp/local-project" } as unknown as Workspace,
        env: {},
        adapter: availableAdapter
      })
    ).toMatchObject({ eligible: true });

    expect(
      evaluateNativeGraphEligibility({
        graph: fileGraph,
        context: fakeCtx,
        workspace: { localDir: null } as unknown as Workspace,
        env: {},
        adapter: availableAdapter
      })
    ).toEqual({ eligible: false, reason: "virtual_workspace" });
  });

  it("ASTRA-F-TS-10: invalidates can-run cache when sidecar config or binary/bundle identity changes", async () => {
    const dir = await makeTempDir("ws-cache-key-");
    const runner = join(dir, "nodetool-graph-runner");
    const guest = join(dir, "guest.js");
    await writeFile(runner, "v1", "utf8");
    await writeFile(guest, "bundle-v1", "utf8");

    const checkCanRun = vi.fn(async () => ({ canRun: false, reason: "no sidecar" }));
    const adapter: NativeGraphRunnerAdapter = {
      resolveRuntime: () => ({ binary: runner, guestBundle: guest }),
      isAvailable: () => true,
      checkCanRun,
      startRun: vi.fn()
    };

    const baseOpts = {
      graph: simpleGraph,
      context: fakeCtx,
      workspace: null,
      userId: "1",
      jobId: "k1",
      workflowId: "wf",
      projectId: null,
      params: {},
      adapter
    };

    await tryCreateNativeGraphSession({ ...baseOpts, env: {} });
    expect(checkCanRun).toHaveBeenCalledTimes(1);

    // Same env and files hits cache
    await tryCreateNativeGraphSession({ ...baseOpts, jobId: "k2", env: {} });
    expect(checkCanRun).toHaveBeenCalledTimes(1);

    // Enabling sidecar URL misses cache
    await tryCreateNativeGraphSession({
      ...baseOpts,
      jobId: "k3",
      env: { NODETOOL_SIDECAR_URL: "http://127.0.0.1:9999" }
    });
    expect(checkCanRun).toHaveBeenCalledTimes(2);

    // Replacing executable content at the same path misses cache
    await writeFile(runner, "v2-replaced-binary-content", "utf8");
    await tryCreateNativeGraphSession({ ...baseOpts, jobId: "k4", env: {} });
    expect(checkCanRun).toHaveBeenCalledTimes(3);

    await rm(dir, { recursive: true, force: true });
  });

  it("ASTRA-F-TS-11: deduplicates concurrent can-run probes and cancels individual waiters independently", async () => {
    let resolveProbe: ((res: { canRun: boolean; reason: string }) => void) | undefined;
    let probeSignalAborted = false;
    const checkCanRun = vi.fn(
      (opts: { signal?: AbortSignal }) =>
        new Promise<{ canRun: boolean; reason: string }>((resolve) => {
          opts.signal?.addEventListener("abort", () => {
            probeSignalAborted = true;
          });
          resolveProbe = resolve;
        })
    );
    const adapter: NativeGraphRunnerAdapter = {
      ...availableAdapter,
      checkCanRun
    };

    const ac1 = new AbortController();
    const ac2 = new AbortController();

    const p1 = tryCreateNativeGraphSession({
      graph: simpleGraph,
      context: fakeCtx,
      workspace: null,
      userId: "1",
      jobId: "dedupe-1",
      workflowId: "wf",
      projectId: null,
      params: {},
      env: {},
      signal: ac1.signal,
      adapter
    });
    const p2 = tryCreateNativeGraphSession({
      graph: simpleGraph,
      context: fakeCtx,
      workspace: null,
      userId: "1",
      jobId: "dedupe-2",
      workflowId: "wf",
      projectId: null,
      params: {},
      env: {},
      signal: ac2.signal,
      adapter
    });

    await waitForCondition(() => checkCanRun.mock.calls.length === 1);
    expect(checkCanRun).toHaveBeenCalledTimes(1);

    // Cancel only waiter 1; the shared probe must remain alive for waiter 2
    ac1.abort();
    await expect(p1).rejects.toMatchObject({ name: "AbortError" });
    expect(probeSignalAborted).toBe(false);

    resolveProbe?.({ canRun: false, reason: "ineligible" });
    expect(await p2).toBeNull();
    expect(checkCanRun).toHaveBeenCalledTimes(1);
  });

  it("ASTRA-F-TS-4: aborts during suspended secret collection without ever invoking startRun", async () => {
    await initTestDb();
    await Secret.upsert({
      userId: "1",
      key: "SUSPENDED_SECRET",
      value: "top-secret-value"
    });

    let secretLookupStarted: (() => void) | undefined;
    const lookupStartedPromise = new Promise<void>((resolve) => {
      secretLookupStarted = resolve;
    });
    const suspendedCtx = {
      hasProviderResolver: false,
      modelInterfaces: {},
      getSecret: vi.fn(
        () =>
          new Promise<string | null>(() => {
            secretLookupStarted?.();
          })
      ),
      postMessage: () => {},
      cleanupHostScratch: async () => {}
    } as unknown as ProcessingContext;

    const startRun = vi.fn();
    const adapter: NativeGraphRunnerAdapter = {
      ...availableAdapter,
      checkCanRun: vi.fn(async () => ({ canRun: true, reason: "" })),
      startRun
    };

    const ac = new AbortController();
    const creation = tryCreateNativeGraphSession({
      graph: simpleGraph,
      context: suspendedCtx,
      workspace: null,
      userId: "1",
      jobId: "cancel-secret-1",
      workflowId: "wf",
      projectId: null,
      params: {},
      env: {},
      signal: ac.signal,
      adapter
    });

    await lookupStartedPromise;
    ac.abort();

    await expect(creation).rejects.toMatchObject({ name: "AbortError" });
    expect(startRun).not.toHaveBeenCalled();
  });

  it("ASTRA-F-TS-19: runs host scratch cleanup independently even if workspace scratch cleanup throws", async () => {
    const cleanupHostScratch = vi.fn(async () => {});
    const ctx = {
      workspace: {
        cleanupScratch: vi.fn(async () => {
          throw new Error("workspace cleanup failed");
        })
      },
      cleanupHostScratch,
      postMessage: () => {},
      hasMessages: () => false
    } as unknown as ProcessingContext;

    const fakeHandle: GraphRunnerProcess = {
      pid: 123,
      binary: "/bin/runner",
      guestBundle: "/bin/guest.js",
      args: ["run"],
      result: Promise.resolve({
        status: "completed",
        exitCode: 0,
        signal: null,
        outputs: {},
        error: null,
        messages: [],
        stderr: "",
        binary: "/bin/runner",
        guestBundle: "/bin/guest.js"
      }),
      updateNodeProperties: () => false,
      sendCancel: () => false,
      pauseOutput: () => {},
      resumeOutput: () => {},
      cancel: async () => {}
    };

    const adapter: NativeGraphRunnerAdapter = {
      ...availableAdapter,
      checkCanRun: vi.fn(async () => ({ canRun: true, reason: "" })),
      startRun: vi.fn(async () => fakeHandle)
    };

    const nativeSession = await tryCreateNativeGraphSession({
      graph: simpleGraph,
      context: ctx,
      workspace: null,
      userId: "1",
      jobId: "scratch-indep-1",
      workflowId: null,
      projectId: null,
      params: {},
      env: {},
      adapter
    });
    expect(nativeSession).toBeInstanceOf(NativeGraphSession);
    const res = await nativeSession!.result;
    expect(res.status).toBe("completed");
    expect(cleanupHostScratch).toHaveBeenCalledTimes(1);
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
      // Native --control-stdin distinguishes queued from synchronously applied.
      const updateReply = await session.commands.handle(
        "update_node_properties",
        {
          job_id: "job-native-ok",
          node_id: "n1",
          properties: { frequency: 880 }
        }
      );
      expect(updateReply).toEqual({ applied: false, queued: true });

      // Unknown node_id must be rejected without writing to stdin.
      const unknownReply = await session.commands.handle(
        "update_node_properties",
        {
          job_id: "job-native-ok",
          node_id: "nonexistent-node",
          properties: { frequency: 100 }
        }
      );
      expect(unknownReply).toEqual({ applied: false, queued: false });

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
        const argvPyToken = flag("--python-worker-token");
        const envPyToken = process.env.NODETOOL_PYTHON_WORKER_TOKEN || null;
        const envSidecarToken = process.env.NODETOOL_SIDECAR_TOKEN || null;
        const secretsObj = secretsPath ? JSON.parse(fs.readFileSync(secretsPath, "utf8")) : {};
        fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
          graphPath,
          secretsPath,
          graphMode: graphPath ? (fs.statSync(graphPath).mode & 0o777) : null,
          secretsMode: secretsPath ? (fs.statSync(secretsPath).mode & 0o777) : null,
          hasSecretKey: secretsObj.OPENAI_API_KEY === ${JSON.stringify(apiSecretValue)},
          hasArgvPyToken: argvPyToken !== null,
          hasEnvPyToken: envPyToken === ${JSON.stringify(pythonTokenValue)}
        }));
        const jobId = flag("--job-id") || "job";
        const leakedErr = "Auth failure key=" + secretsObj.OPENAI_API_KEY + " token=" + envPyToken + " sidecar=" + envSidecarToken;
        process.stderr.write("stderr leak: " + leakedErr + "\\n");
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "node_update",
          node_id: "n1",
          node_name: "LLM",
          node_type: "nodetool.llm.Generate",
          status: "error",
          error: leakedErr,
          error_detail: {
            code: "provider_auth",
            provider: "openai",
            nested: { hint: "bad token " + envSidecarToken }
          },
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

      const sidecarTokenValue = "sidecar-secret-token-778899";
      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);
      setEnv("NODETOOL_PYTHON_WORKER_URL", "wss://worker.local/ws");
      setEnv("NODETOOL_PYTHON_WORKER_TOKEN", pythonTokenValue);
      setEnv("NODETOOL_SIDECAR_TOKEN", sidecarTokenValue);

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
        hasArgvPyToken: boolean;
        hasEnvPyToken: boolean;
      };
      expect(meta.graphMode).toBe(0o600);
      expect(meta.secretsMode).toBe(0o600);
      expect(meta.hasSecretKey).toBe(true);
      expect(meta.hasArgvPyToken).toBe(false);
      expect(meta.hasEnvPyToken).toBe(true);

      // Temp files and temp dir must be removed after failure.
      expect(existsSync(meta.graphPath)).toBe(false);
      expect(existsSync(meta.secretsPath)).toBe(false);
      expect(existsSync(dirname(meta.graphPath))).toBe(false);

      // Outbound WS frames must never leak secrets, pythonWorkerToken, or sidecarToken (even in nested error_detail).
      const serializedFrames = JSON.stringify(decodeAll(ws));
      expect(serializedFrames).toContain("[REDACTED]");
      expect(serializedFrames).not.toContain(apiSecretValue);
      expect(serializedFrames).not.toContain(pythonTokenValue);
      expect(serializedFrames).not.toContain(sidecarTokenValue);

      // Persisted jobs.error must be failed and fully redacted.
      const persisted = await Job.get<Job>("job-native-secret-err");
      expect(persisted?.status).toBe("failed");
      expect(persisted?.error).toContain("[REDACTED]");
      expect(persisted?.error).not.toContain(apiSecretValue);
      expect(persisted?.error).not.toContain(pythonTokenValue);
      expect(persisted?.error).not.toContain(sidecarTokenValue);
    });

    it("ASTRA-F-TS-2: decodes tagged native image/audio bytes for WebSocket asset normalization and persistence", async () => {
      // Minimal valid 1x1 PNG bytes
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
        "base64"
      );
      const stub = await createStubGraphRunner(`
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const jobIdx = args.indexOf("--job-id");
        const jobId = jobIdx >= 0 ? args[jobIdx + 1] : "job";
        const pngB64 = ${JSON.stringify(pngBytes.toString("base64"))};
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "output_update",
          node_id: "out1",
          node_name: "img",
          output_name: "output",
          output_type: "image",
          value: { type: "image", data: { __bytes__: pngB64 } },
          metadata: {},
          job_id: jobId
        }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "job_update",
          status: "completed",
          job_id: jobId,
          result: {
            outputs: {
              img: [{ type: "image", data: { __bytes__: pngB64 } }]
            }
          }
        }) + "\\n");
        process.exit(0);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      session = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            throw new Error("TS runner should not run");
          }
        })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-native-binary",
        workflow_id: "wf-native-binary",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.image.Blank", name: "Blank", data: {} },
            { id: "out1", type: "nodetool.output.ImageOutput", name: "img", data: { name: "img" } }
          ],
          edges: [
            { id: "e1", source: "n1", sourceHandle: "output", target: "out1", targetHandle: "value" }
          ]
        }
      });

      await waitForCondition(() => !session.jobs.hasActiveJob("job-native-binary"));

      const frames = decodeAll(ws);
      const outputFrame = frames.find((m) => m.type === "output_update") as
        | { value?: { uri?: string; data?: unknown } }
        | undefined;
      expect(outputFrame?.value?.uri).toBeTruthy();
      expect(outputFrame?.value?.uri).toMatch(/^(\/api\/storage\/|data:image\/png;base64,)/);

      const terminal = frames.find(
        (m) => m.type === "job_update" && m.status === "completed"
      ) as { result?: { outputs?: { img?: Array<{ uri?: string }> } } } | undefined;
      expect(terminal?.result?.outputs?.img?.[0]?.uri).toMatch(
        /^(\/api\/storage\/|data:image\/png;base64,)/
      );

      const persisted = await Job.get<Job>("job-native-binary");
      expect(persisted?.status).toBe("completed");
      const persistedImg = (
        persisted?.runOutputs()?.["img"] as Array<Record<string, unknown>> | undefined
      )?.[0];
      expect(persistedImg?.["uri"]).toBeTruthy();
      expect(persistedImg?.["data"]).toBeUndefined();
    });

    it("ASTRA-F-TS-3 & ASTRA-F-TS-17: runs shared preflight before native execution and settles workflow trace on failure", async () => {
      const markerDir = await makeTempDir("ws-native-preflight-");
      const markerFile = join(markerDir, "native-ran.txt");
      const stub = await createStubGraphRunner(`
        const fs = require("node:fs");
        fs.writeFileSync(${JSON.stringify(markerFile)}, "ran");
        process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
        process.exit(0);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      const upstreamSpy = vi.fn(async () => ({ output: "upstream-ran" }));
      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: upstreamSpy })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-preflight-refused",
        workflow_id: "wf-preflight",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.text.Concat", name: "Upstream", data: {} },
            {
              id: "n2",
              type: "nodetool.image.TextToImage",
              name: "Gen",
              data: {
                model: {
                  type: "image_model",
                  provider: "nonexistent_provider_xyz",
                  id: "fake-model-id"
                }
              }
            }
          ],
          edges: [
            { id: "e1", source: "n1", sourceHandle: "output", target: "n2", targetHandle: "prompt" }
          ]
        }
      });

      await waitForCondition(() =>
        decodeAll(ws).some(
          (m) => m.type === "job_update" && m.status === "failed"
        )
      );

      expect(upstreamSpy).not.toHaveBeenCalled();
      expect(existsSync(markerFile)).toBe(false);

      const persisted = await Job.get<Job>("job-preflight-refused");
      expect(persisted?.status).toBe("failed");

      // Registered workflow trace must be settled as failed (not left running).
      const runTrace = await findRunForSource("1", "workflow", "job-preflight-refused");
      expect(runTrace).not.toBeNull();
      expect(runTrace?.status).toBe("failed");
    });

    it("ASTRA-F-TS-7: records provider cost ledger entries for native runs (including after cancellation)", async () => {
      const stub = await createStubGraphRunner(`
        const readline = require("node:readline");
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const jobIdx = args.indexOf("--job-id");
        const jobId = jobIdx >= 0 ? args[jobIdx + 1] : "job";
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "node_update",
          node_id: "n1",
          node_name: "PaidGen",
          node_type: "nodetool.image.TextToImage",
          status: "completed",
          provider_cost: {
            provider: "fal",
            amount: 0.04,
            unit: "USD",
            model: "fal-ai/flux/schnell",
            currency: "USD"
          },
          job_id: jobId
        }) + "\\n");
        const rl = readline.createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const cmd = JSON.parse(line);
          if (cmd.type === "cancel") {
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
            throw new Error("TS runner should not run");
          }
        })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-native-cost-cancel",
        workflow_id: "wf-native-cost",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.image.TextToImage", name: "PaidGen", data: {} }
          ],
          edges: []
        }
      });

      await waitForCondition(() =>
        decodeAll(ws).some(
          (m) => m.type === "node_update" && m.node_id === "n1" && m.status === "completed"
        )
      );

      await session.jobs.cancelJob("job-native-cost-cancel", "wf-native-cost");
      await waitForCondition(() => !session.jobs.hasActiveJob("job-native-cost-cancel"));

      const persisted = await Job.get<Job>("job-native-cost-cancel");
      expect(persisted?.status).toBe("cancelled");
      expect(persisted?.cost).toBeCloseTo(0.04, 6);

      // Cost ledger row must have been written via attachRunCostLedger and settled before completion.
      const ledgerRows = await executeRawQuery(
        "SELECT provider, cost FROM nodetool_predictions WHERE user_id = ? AND provider = ?",
        ["1", "fal"]
      );
      expect(ledgerRows.rows.length).toBeGreaterThanOrEqual(1);
      expect(Number(ledgerRows.rows[0]?.["cost"])).toBeCloseTo(0.04, 6);
    });

    it("ASTRA-F-TS-9: falls back to TypeScript ExecutionSession when native spawn fails asynchronously with ENOENT", async () => {
      const dir = await makeTempDir("ws-native-enoent-");
      const missingBinary = join(dir, "vanished-runner");
      const guest = join(dir, "guest.js");
      await writeFile(guest, "// stub\n", "utf8");
      await mkdir(join(dir, "guest.assets"), { recursive: true });

      // Create the runner for the initial probe, then remove it right after check-only!
      await writeFile(
        missingBinary,
        `#!${process.execPath}\nconst fs = require("node:fs");\nprocess.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");\nfs.unlinkSync(${JSON.stringify(missingBinary)});\nprocess.exit(0);\n`,
        { encoding: "utf8", mode: 0o755 }
      );
      await chmod(missingBinary, 0o755);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", missingBinary);
      setEnv("NODETOOL_GUEST_BUNDLE", guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      const tsExecutorSpy = vi.fn(async () => ({ output: "ts-fallback-after-enoent" }));
      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: tsExecutorSpy })
      });
      await session.connect(ws);

      await session.jobs.runJob({
        job_id: "job-enoent-fallback",
        workflow_id: "wf-enoent",
        graph: {
          nodes: [{ id: "n1", type: "nodetool.text.Concat", name: "Concat", data: {} }],
          edges: []
        }
      });

      await waitForCondition(() => !session.jobs.hasActiveJob("job-enoent-fallback"));
      expect(tsExecutorSpy).toHaveBeenCalledTimes(1);
      const persisted = await Job.get<Job>("job-enoent-fallback");
      expect(persisted?.status).toBe("completed");
    });

    it("ASTRA-F-TS-13 & ASTRA-F-TS-14: preserves validation_issues/error_code on terminal frame and stamps authoritative workflow_id=null on inline runs", async () => {
      const stub = await createStubGraphRunner(`
        const args = process.argv.slice(2);
        if (args.includes("--check-only")) {
          process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
          process.exit(0);
        }
        const jobIdx = args.indexOf("--job-id");
        const jobId = jobIdx >= 0 ? args[jobIdx + 1] : "job";
        // Simulate C++ CLI default workflow_id="wf" for inline runs AND a foreign job_id frame
        process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: jobId, workflow_id: "wf" }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "node_update", node_id: "n1", status: "running", job_id: "foreign-job-id", workflow_id: "wf" }) + "\\n");
        process.stdout.write(JSON.stringify({ type: "node_update", node_id: "n1", status: "running", job_id: jobId, workflow_id: "wf" }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "job_update",
          status: "failed",
          job_id: jobId,
          workflow_id: "wf",
          error: "Validation failed",
          error_code: "validation_error",
          validation_issues: [
            { node_id: "n1", node_type: "nodetool.text.Concat", property: "a", message: "is required" }
          ]
        }) + "\\n");
        process.exit(1);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      session = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            throw new Error("TS runner should not run");
          }
        })
      });
      await session.connect(ws);

      // Inline run with NO workflow_id
      await session.jobs.runJob({
        job_id: "job-inline-validation",
        graph: {
          nodes: [{ id: "n1", type: "nodetool.text.Concat", name: "Concat", data: {} }],
          edges: []
        }
      });

      await waitForCondition(() => !session.jobs.hasActiveJob("job-inline-validation"));

      const frames = decodeAll(ws);
      // Foreign job_id frame must have been dropped.
      expect(frames.some((m) => m.job_id === "foreign-job-id")).toBe(false);

      // Every frame for this inline job must carry workflow_id: null (never "wf").
      const jobFrames = frames.filter((m) => m.job_id === "job-inline-validation");
      expect(jobFrames.length).toBeGreaterThanOrEqual(2);
      for (const frame of jobFrames) {
        expect(frame.workflow_id).toBeNull();
      }

      // Single terminal failure frame preserves validation_issues and error_code.
      const failedFrames = jobFrames.filter(
        (m) => m.type === "job_update" && m.status === "failed"
      );
      expect(failedFrames).toHaveLength(1);
      expect(failedFrames[0]?.error_code).toBe("validation_error");
      expect(failedFrames[0]?.validation_issues).toEqual([
        {
          node_id: "n1",
          node_type: "nodetool.text.Concat",
          property: "a",
          message: "is required"
        }
      ]);
    });

    it("ASTRA-F-TS-5: superseded execution cannot overwrite replacement job row or active-job entry", async () => {
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", "0");

      let releaseFirst: (() => void) | undefined;
      let firstStarted: (() => void) | undefined;
      const firstStartedPromise = new Promise<void>((resolve) => {
        firstStarted = resolve;
      });
      let secondStarted: (() => void) | undefined;
      const secondStartedPromise = new Promise<void>((resolve) => {
        secondStarted = resolve;
      });
      let releaseSecond: (() => void) | undefined;

      let callCount = 0;
      const execFn = vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          firstStarted?.();
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return { output: "from-first" };
        }
        secondStarted?.();
        await new Promise<void>((resolve) => {
          releaseSecond = resolve;
        });
        return { output: "from-second" };
      });

      session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: execFn })
      });
      await session.connect(ws);

      const graph = {
        nodes: [{ id: "n1", type: "nodetool.text.Concat", name: "Concat", data: {} }],
        edges: []
      };

      // Start execution A under shared job_id
      await session.jobs.runJob({
        job_id: "shared-reopen-job",
        workflow_id: "wf-reopen",
        concurrent: true,
        graph
      });
      await firstStartedPromise;

      // Start replacement execution B with the SAME job_id (reopens registry + activeJobs)
      await session.jobs.runJob({
        job_id: "shared-reopen-job",
        workflow_id: "wf-reopen",
        concurrent: true,
        graph
      });
      await secondStartedPromise;

      // Let execution A finish its asynchronous teardown while B is still running!
      releaseFirst?.();
      await new Promise((resolve) => setTimeout(resolve, 60));

      // B must STILL be registered in activeJobs and its DB row must STILL be running!
      expect(session.jobs.hasActiveJob("shared-reopen-job")).toBe(true);
      const midRow = await Job.get<Job>("shared-reopen-job");
      expect(midRow?.status).toBe("running");

      // Now let B complete; its completed status must persist cleanly!
      releaseSecond?.();
      await waitForCondition(() => !session.jobs.hasActiveJob("shared-reopen-job"));

      const finalRow = await Job.get<Job>("shared-reopen-job");
      expect(finalRow?.status).toBe("completed");
    });

    it("ASTRA-F-TS-17: settles registered workflow trace when cancelled during native capability probe", async () => {
      const stub = await createStubGraphRunner(`
        // Hang during --check-only until killed by abort
        setInterval(() => {}, 1000);
      `);

      setEnv("NODETOOL_GRAPH_RUNNER_PATH", stub.runner);
      setEnv("NODETOOL_GUEST_BUNDLE", stub.guest);
      setEnv("NODETOOL_NATIVE_GRAPH_RUNNER", undefined);

      session = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            throw new Error("should not execute");
          }
        })
      });
      await session.connect(ws);

      const runPromise = session.jobs.runJob({
        job_id: "job-cancel-during-probe",
        workflow_id: "wf-cancel-probe",
        graph: {
          nodes: [{ id: "n1", type: "nodetool.text.Concat", name: "Concat", data: {} }],
          edges: []
        }
      });

      // Wait until the DB job row exists (probing has started), then cancel it.
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if ((await Job.get<Job>("job-cancel-during-probe")) !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      await session.jobs.cancelJob("job-cancel-during-probe", "wf-cancel-probe");
      await runPromise;

      const persisted = await Job.get<Job>("job-cancel-during-probe");
      expect(persisted?.status).toBe("cancelled");

      const runTrace = await findRunForSource("1", "workflow", "job-cancel-during-probe");
      expect(runTrace).not.toBeNull();
      expect(runTrace?.status).toBe("cancelled");
    });
  }
);
