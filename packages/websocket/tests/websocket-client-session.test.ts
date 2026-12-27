import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pack, unpack } from "msgpackr";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import { resetEnvironment } from "@nodetool-ai/config";
import { initTestDb, Job } from "@nodetool-ai/models";
import { ProcessingContext } from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { toolForCapabilityName } from "@nodetool-ai/agents";

class MockWebSocket implements WebSocketConnection {
  clientState: "connected" | "disconnected" = "connected";
  applicationState: "connected" | "disconnected" = "connected";
  sentBytes: Uint8Array[] = [];
  sentText: string[] = [];
  queue: Array<WebSocketReceiveFrame> = [];

  async accept(): Promise<void> {
    return;
  }

  async receive(): Promise<WebSocketReceiveFrame> {
    const next = this.queue.shift();
    if (!next) {
      return { type: "websocket.disconnect" };
    }
    return next;
  }

  async sendBytes(data: Uint8Array): Promise<void> {
    this.sentBytes.push(data);
  }

  async sendText(data: string): Promise<void> {
    this.sentText.push(data);
  }

  async close(): Promise<void> {
    this.clientState = "disconnected";
    this.applicationState = "disconnected";
  }
}

const resolveExecutor = () => ({
  async process() {
    return {};
  }
});

describe("WebSocketClientSession", () => {
  let ws: MockWebSocket;
  let runner: WebSocketClientSession;

  beforeEach(() => {
    initTestDb();
    ws = new MockWebSocket();
    runner = new WebSocketClientSession({ resolveExecutor });
  });

  it("connects and defaults user id", async () => {
    await runner.connect(ws);
    expect(runner.userId).toBe("1");
    expect(runner.websocket).toBe(ws);
    await runner.disconnect();
  });

  it("sends binary messages by default", async () => {
    await runner.connect(ws);
    await runner.sendMessage({ type: "test", value: "hello" });
    expect(ws.sentBytes).toHaveLength(1);
    const decoded = unpack(ws.sentBytes[0]) as Record<string, unknown>;
    expect(decoded.type).toBe("test");
    await runner.disconnect();
  });

  it("drops a queued frame when the socket disconnects", async () => {
    await runner.connect(ws);
    let releaseFirst: (() => void) | undefined;
    ws.sendBytes = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    });

    const first = runner.sendMessage({ type: "first" });
    const second = runner.sendMessage({ type: "second" });
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    runner.websocket = null;
    releaseFirst?.();

    await expect(Promise.all([first, second])).resolves.toEqual([
      undefined,
      undefined
    ]);
    expect(ws.sendBytes).toHaveBeenCalledTimes(1);
  });

  it("switches to text mode", async () => {
    const res = await runner.handleCommand({
      command: "set_mode",
      data: { mode: "text" }
    });
    expect(res?.message).toBe("Mode set to text");
    expect(runner.mode).toBe("text");
  });

  it("validates chat_message thread id", async () => {
    const res = await runner.handleCommand({
      command: "chat_message",
      data: { content: "hello" }
    });
    expect(res?.error).toContain("thread_id is required");
  });

  it("stop with empty data cancels in-progress generation", async () => {
    const res = await runner.handleCommand({ command: "stop", data: {} });
    expect(res?.message).toBe("Stop command processed");
    expect(res?.job_id).toBeNull();
    expect(res?.thread_id).toBeNull();
  });

  it("replies pong for ping in receive loop", async () => {
    await runner.connect(ws);
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({ type: "ping" })
    });
    ws.queue.push({ type: "websocket.disconnect" });

    await runner.receiveMessages();

    expect(ws.sentBytes.length + ws.sentText.length).toBeGreaterThan(0);
    const first =
      ws.sentBytes.length > 0
        ? (unpack(ws.sentBytes[0]) as Record<string, unknown>)
        : (JSON.parse(ws.sentText[0]) as Record<string, unknown>);
    expect(first.type).toBe("pong");
    await runner.disconnect();
  });

  it("ignores client pong in receive loop (no invalid_message)", async () => {
    await runner.connect(ws);
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({ type: "pong", ts: 1 })
    });
    ws.queue.push({ type: "websocket.disconnect" });

    await runner.receiveMessages();

    const allText = ws.sentText.map((t) => JSON.parse(t) as Record<string, unknown>);
    const allBinary = ws.sentBytes.map(
      (b) => unpack(b) as Record<string, unknown>
    );
    for (const out of [...allText, ...allBinary]) {
      expect(out.error).not.toBe("invalid_message");
    }
    await runner.disconnect();
  });

  it("processes get_status command envelope", async () => {
    await runner.connect(ws);
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({ command: "get_status", data: {} })
    });
    ws.queue.push({ type: "websocket.disconnect" });

    await runner.receiveMessages();

    const out =
      ws.sentBytes.length > 0
        ? (unpack(ws.sentBytes[0]) as Record<string, unknown>)
        : (JSON.parse(ws.sentText[0]) as Record<string, unknown>);
    expect(Array.isArray(out.active_jobs)).toBe(true);
    await runner.disconnect();
  });

  it("stores client tools manifest", async () => {
    await runner.connect(ws);
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({
        type: "client_tools_manifest",
        tools: [{ name: "tool_1", description: "x" }]
      })
    });
    ws.queue.push({ type: "websocket.disconnect" });

    const sendSpy = vi.spyOn(runner, "sendMessage");
    await runner.receiveMessages();

    // manifest itself doesn't require response
    expect(sendSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: "invalid_message" })
    );
    await runner.disconnect();
  });

  it("handles stream_input and end_input_stream commands", async () => {
    await runner.connect(ws);

    const graph = {
      nodes: [
        { id: "stream_input", type: "test.Input", name: "stream_input" },
        { id: "sink", type: "test.Sink", name: "sink" }
      ],
      edges: [
        {
          source: "stream_input",
          sourceHandle: "value",
          target: "sink",
          targetHandle: "value"
        }
      ]
    };

    await runner.handleCommand({
      command: "run_job",
      data: { graph, params: {} }
    });
    const status = runner.jobs.getStatus() as {
      active_jobs: Array<{ job_id: string }>;
    };
    expect(status.active_jobs.length).toBeGreaterThan(0);
    const jobId = status.active_jobs[0].job_id;

    const streamed = await runner.handleCommand({
      command: "stream_input",
      data: { job_id: jobId, input: "stream_input", value: 7 }
    });
    expect(streamed?.message).toBe("Input item streamed");

    const ended = await runner.handleCommand({
      command: "end_input_stream",
      data: { job_id: jobId, input: "stream_input" }
    });
    expect(ended?.message).toBe("Input stream ended");

    // Give the runner time to drain queue and complete.
    await new Promise((r) => setTimeout(r, 20));
    await runner.disconnect();
  });

  it("emits output_update for constant -> output graph", async () => {
    const outputRunner = new WebSocketClientSession({
      resolveExecutor: (node) => {
        if (node.type === "nodetool.constant.String") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? "hello world" };
            }
          };
        }
        if (node.type === "nodetool.output.Output") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? null };
            }
          };
        }
        return {
          async process() {
            return {};
          }
        };
      }
    });

    await outputRunner.connect(ws);
    const graph = {
      nodes: [
        {
          id: "n1",
          type: "nodetool.constant.String",
          name: "nodetool.constant.String",
          properties: { value: "hello world" }
        },
        {
          id: "n2",
          type: "nodetool.output.Output",
          name: "nodetool.output.Output",
          properties: {}
        }
      ],
      edges: [
        {
          id: "e1",
          source: "n1",
          target: "n2",
          sourceHandle: "output",
          targetHandle: "value",
          edge_type: "data"
        }
      ]
    };

    await outputRunner.handleCommand({
      command: "run_job",
      data: { graph, params: {} }
    });
    await new Promise((r) => setTimeout(r, 30));

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    const updates = sent.filter((m) => m.type === "output_update");
    expect(updates.length).toBe(1);
    expect(updates.some((m) => m.value === "hello world")).toBe(true);

    await outputRunner.disconnect();
  });

  it("streams node_update events for executed nodes", async () => {
    const outputRunner = new WebSocketClientSession({
      resolveExecutor: (node) => {
        if (node.type === "nodetool.text.Template") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? "hello world" };
            }
          };
        }
        if (node.type === "nodetool.output.Output") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? null };
            }
          };
        }
        return {
          async process() {
            return {};
          }
        };
      }
    });

    await outputRunner.connect(ws);
    const graph = {
      nodes: [
        {
          id: "n1",
          type: "nodetool.text.Template",
          name: "nodetool.text.Template",
          properties: { value: "hello world" }
        },
        {
          id: "n2",
          type: "nodetool.output.Output",
          name: "nodetool.output.Output",
          properties: {}
        }
      ],
      edges: [
        {
          id: "e1",
          source: "n1",
          target: "n2",
          sourceHandle: "output",
          targetHandle: "value",
          edge_type: "data"
        }
      ]
    };

    await outputRunner.handleCommand({
      command: "run_job",
      data: { graph, params: {} }
    });
    await new Promise((r) => setTimeout(r, 30));

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    const nodeUpdates = sent.filter((m) => m.type === "node_update");

    expect(
      nodeUpdates.some((m) => m.node_id === "n1" && m.status === "running")
    ).toBe(true);
    expect(
      nodeUpdates.some((m) => m.node_id === "n1" && m.status === "completed")
    ).toBe(true);
    expect(
      nodeUpdates.some((m) => m.node_id === "n2" && m.status === "running")
    ).toBe(true);
    expect(
      nodeUpdates.some((m) => m.node_id === "n2" && m.status === "completed")
    ).toBe(true);

    await outputRunner.disconnect();
  });

  it("emits one authoritative terminal job_update when requested", async () => {
    const outputRunner = new WebSocketClientSession({
      resolveExecutor: (node) => {
        if (node.type === "nodetool.constant.String") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? "hello world" };
            }
          };
        }
        if (node.type === "nodetool.output.Output") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? null };
            }
          };
        }
        return {
          async process() {
            return {};
          }
        };
      }
    });

    await outputRunner.connect(ws);
    const graph = {
      nodes: [
        {
          id: "n1",
          type: "nodetool.constant.String",
          name: "nodetool.constant.String",
          properties: { value: "hello world" }
        },
        {
          id: "n2",
          type: "nodetool.output.Output",
          name: "nodetool.output.Output",
          properties: { name: "result" }
        }
      ],
      edges: [
        {
          id: "e1",
          source: "n1",
          target: "n2",
          sourceHandle: "output",
          targetHandle: "value",
          edge_type: "data"
        }
      ]
    };

    await outputRunner.handleCommand({
      command: "run_job",
      data: { graph, params: {}, require_terminal_result: true }
    });
    await new Promise((r) => setTimeout(r, 30));

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    const terminals = sent.filter(
      (m) => m.type === "job_update" && m.status === "completed"
    );
    expect(terminals).toHaveLength(1);
    const terminal = terminals[0] as Record<string, unknown> | undefined;
    expect(terminal).toBeDefined();
    expect(terminal?.result).toBeDefined();
    const result = terminal?.result as { outputs?: Record<string, unknown[]> };
    expect(result.outputs).toBeDefined();
    expect(result.outputs).toHaveProperty("result");
    const outputValues = result.outputs?.result ?? [];
    expect(Array.isArray(outputValues)).toBe(true);
    expect(outputValues).toContain("hello world");

    await outputRunner.disconnect();
  });

  it("emits output_update in text mode", async () => {
    const outputRunner = new WebSocketClientSession({
      resolveExecutor: (node) => {
        if (node.type === "nodetool.constant.String") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? "hello world" };
            }
          };
        }
        if (node.type === "nodetool.output.Output") {
          return {
            async process(inputs: Record<string, unknown>) {
              return { output: inputs.value ?? null };
            }
          };
        }
        return {
          async process() {
            return {};
          }
        };
      }
    });

    await outputRunner.connect(ws);
    await outputRunner.handleCommand({
      command: "set_mode",
      data: { mode: "text" }
    });

    const graph = {
      nodes: [
        {
          id: "n1",
          type: "nodetool.constant.String",
          name: "nodetool.constant.String",
          properties: { value: "hello world" }
        },
        {
          id: "n2",
          type: "nodetool.output.Output",
          name: "nodetool.output.Output",
          properties: {}
        }
      ],
      edges: [
        {
          id: "e1",
          source: "n1",
          target: "n2",
          sourceHandle: "output",
          targetHandle: "value",
          edge_type: "data"
        }
      ]
    };

    await outputRunner.handleCommand({
      command: "run_job",
      data: { graph, params: {} }
    });
    await new Promise((r) => setTimeout(r, 30));

    const sent = ws.sentText.map(
      (t) => JSON.parse(t) as Record<string, unknown>
    );
    const outputUpdate = sent.find((m) => m.type === "output_update");
    expect(outputUpdate).toBeDefined();
    expect(outputUpdate?.value).toBe("hello world");

    await outputRunner.disconnect();
  });

  it("hydrates stored graphs so streaming nodes use genProcess during run_job", async () => {
    const sinkValues: unknown[] = [];
    let processCalls = 0;
    let genProcessCalls = 0;
    const outputRunner = new WebSocketClientSession({
      resolveExecutor: (node) => {
        if (node.type === "test.Streamer") {
          return {
            async process() {
              processCalls += 1;
              return { chunk: "buffered" };
            },
            async *genProcess() {
              genProcessCalls += 1;
              yield { chunk: "first" };
              yield { chunk: "second" };
            }
          };
        }
        if (node.type === "nodetool.workflows.base_node.Preview") {
          return {
            async process(inputs: Record<string, unknown>) {
              sinkValues.push(inputs.value ?? null);
              return { output: inputs.value ?? null };
            }
          };
        }
        return {
          async process() {
            return {};
          }
        };
      },
      resolveNodeType: {
        resolveNodeType: async (nodeType: string) => {
          if (nodeType === "test.Streamer") {
            return {
              nodeType,
              outputs: { chunk: "chunk" },
              descriptorDefaults: {
                is_streaming_output: true,
                output_correlation: {
                  chunk: {
                    kind: "iteration",
                    source: "__execution__",
                    group: "items"
                  }
                },
                name: "Streamer"
              }
            };
          }
          if (nodeType === "nodetool.workflows.base_node.Preview") {
            return {
              nodeType,
              propertyTypes: { value: "any" },
              outputs: { output: "any" },
              descriptorDefaults: { name: "Preview" }
            };
          }
          return null;
        }
      }
    });

    await outputRunner.connect(ws);
    await outputRunner.handleCommand({
      command: "run_job",
      data: {
        graph: {
          nodes: [
            { id: "stream", type: "test.Streamer" },
            { id: "preview", type: "nodetool.workflows.base_node.Preview" }
          ],
          edges: [
            {
              id: "e1",
              source: "stream",
              sourceHandle: "chunk",
              target: "preview",
              targetHandle: "value",
              edge_type: "data"
            }
          ]
        }
      }
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(processCalls).toBe(0);
    expect(genProcessCalls).toBe(1);
    expect(sinkValues).toEqual(["first", "second"]);

    // The Preview node is a display sink: its per-chunk output_updates must be
    // relayed to the client so the preview streams incrementally instead of
    // collapsing to a single final value.
    const previewUpdates = ws.sentBytes
      .map((b) => unpack(b) as Record<string, unknown>)
      .filter(
        (m) => m.type === "output_update" && m.node_id === "preview"
      );
    expect(previewUpdates.map((m) => m.value)).toEqual(["first", "second"]);

    await outputRunner.disconnect();
  });

  it("queues a second same-workflow run when not opted into concurrency", async () => {
    await initTestDb();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const r = new WebSocketClientSession({
      resolveExecutor: () => ({ async process() { await gate; return {}; } })
    });
    await r.connect(ws);
    const graph = { nodes: [{ id: "n1", type: "nodetool.constant.String", name: "nodetool.constant.String", properties: { value: "x" } }], edges: [] };

    await r.jobs.runJob({ job_id: "A", workflow_id: "wf", graph });
    await r.jobs.runJob({ job_id: "B", workflow_id: "wf", graph });
    await new Promise((res) => setTimeout(res, 20));

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    expect(sent.some((m) => m.type === "job_update" && m.job_id === "B" && m.status === "queued")).toBe(true);
    expect(sent.some((m) => m.type === "job_update" && m.job_id === "B" && m.status === "running")).toBe(false);
    release();
    await new Promise((res) => setTimeout(res, 20));
    await r.disconnect();
  });

  it("runs a second same-workflow run concurrently when opted in", async () => {
    await initTestDb();
    let release!: () => void;
    const gate = new Promise<void>((r2) => { release = r2; });
    const r = new WebSocketClientSession({
      resolveExecutor: () => ({ async process() { await gate; return {}; } })
    });
    await r.connect(ws);
    const graph = { nodes: [{ id: "n1", type: "nodetool.constant.String", name: "nodetool.constant.String", properties: { value: "x" } }], edges: [] };

    await r.jobs.runJob({ job_id: "A", workflow_id: "wf", graph, concurrent: true });
    await r.jobs.runJob({ job_id: "B", workflow_id: "wf", graph, concurrent: true });
    await new Promise((res) => setTimeout(res, 20));

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    expect(sent.some((m) => m.type === "job_update" && m.job_id === "B" && m.status === "running")).toBe(true);
    expect(sent.some((m) => m.type === "job_update" && m.job_id === "B" && m.status === "queued")).toBe(false);
    release();
    await new Promise((res) => setTimeout(res, 20));
    await r.disconnect();
  });

  it("queues opted-in runs past MAX_CONCURRENT_RUNS_PER_WORKFLOW", async () => {
    await initTestDb();
    const prev = process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW;
    process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW = "2";
    try {
      let release!: () => void;
      const gate = new Promise<void>((r2) => { release = r2; });
      const r = new WebSocketClientSession({
        resolveExecutor: () => ({ async process() { await gate; return {}; } })
      });
      await r.connect(ws);
      const graph = { nodes: [{ id: "n1", type: "nodetool.constant.String", name: "nodetool.constant.String", properties: { value: "x" } }], edges: [] };

      await r.jobs.runJob({ job_id: "A", workflow_id: "wf", graph, concurrent: true });
      await r.jobs.runJob({ job_id: "B", workflow_id: "wf", graph, concurrent: true });
      await r.jobs.runJob({ job_id: "C", workflow_id: "wf", graph, concurrent: true });
      await new Promise((res) => setTimeout(res, 20));

      const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
      // A and B fill the per-workflow cap of 2; C must queue.
      expect(sent.some((m) => m.type === "job_update" && m.job_id === "B" && m.status === "running")).toBe(true);
      expect(sent.some((m) => m.type === "job_update" && m.job_id === "C" && m.status === "queued")).toBe(true);
      expect(sent.some((m) => m.type === "job_update" && m.job_id === "C" && m.status === "running")).toBe(false);

      // As A/B finish, C drains and starts.
      release();
      await new Promise((res) => setTimeout(res, 20));
      const after = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
      expect(after.some((m) => m.type === "job_update" && m.job_id === "C" && m.status === "running")).toBe(true);
      await r.disconnect();
    } finally {
      if (prev === undefined) delete process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW;
      else process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW = prev;
    }
  });

  it("does not resurrect a job cancelled while it was queued", async () => {
    // A run can be cancelled via the DB-only cancel path (tRPC `jobs.cancel`)
    // while it is still sitting in the in-memory queue. drainQueue can then
    // hand the still-queued request to startJob — the runner must honor the
    // cancellation rather than flip it back to running/completed. Regression
    // test for "cancel multiple, only one stays in the Cancelled lane".
    //
    // "Honor" means the workflow never executes: a DB row that still reads
    // "cancelled" proves nothing on its own, since the kernel could have run
    // (and performed side effects) before anything looked at the row.
    initTestDb();
    await Job.create({
      id: "cancelled-while-queued",
      workflow_id: "wf-1",
      user_id: "1",
      status: "cancelled",
      name: "Cancelled run"
    });

    let executed = 0;
    runner = new WebSocketClientSession({
      resolveExecutor: () => ({
        async process() {
          executed++;
          return {};
        }
      })
    });

    await runner.connect(ws);
    await runner.handleCommand({
      command: "run_job",
      data: {
        type: "run_job_request",
        job_id: "cancelled-while-queued",
        workflow_id: "wf-1",
        graph: {
          nodes: [{ id: "n1", type: "test.Node", name: "test.Node" }],
          edges: []
        },
        params: {}
      }
    });

    // Allow any (incorrect) execution to run to completion.
    await new Promise((r) => setTimeout(r, 50));

    const job = await Job.get<Job>("cancelled-while-queued");
    expect(job?.status).toBe("cancelled");
    expect(executed).toBe(0);

    const sent = ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
    expect(
      sent.some(
        (m) =>
          m.type === "job_update" &&
          m.job_id === "cancelled-while-queued" &&
          m.status === "cancelled"
      )
    ).toBe(true);
    expect(
      sent.some(
        (m) =>
          m.type === "job_update" &&
          m.job_id === "cancelled-while-queued" &&
          m.status === "completed"
      )
    ).toBe(false);

    await runner.disconnect();
  });

  it("cancels still-queued runs on disconnect instead of orphaning them", async () => {
    await initTestDb();
    const prev = process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW;
    process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW = "1";
    try {
      let release!: () => void;
      const gate = new Promise<void>((r2) => {
        release = r2;
      });
      const r = new WebSocketClientSession({
        resolveExecutor: () => ({
          async process() {
            await gate;
            return {};
          }
        })
      });
      await r.connect(ws);
      const graph = {
        nodes: [
          {
            id: "n1",
            type: "nodetool.constant.String",
            name: "nodetool.constant.String",
            properties: { value: "x" }
          }
        ],
        edges: []
      };
      await Job.create({ id: "RUN_A", workflow_id: "wf", user_id: "1", status: "scheduled" });
      await Job.create({ id: "RUN_B", workflow_id: "wf", user_id: "1", status: "scheduled" });

      await r.jobs.runJob({ job_id: "RUN_A", workflow_id: "wf", graph, concurrent: true });
      await r.jobs.runJob({ job_id: "RUN_B", workflow_id: "wf", graph, concurrent: true });
      await new Promise((res) => setTimeout(res, 20));

      // RUN_B is queued behind RUN_A (cap of 1). Disconnecting must cancel it.
      await r.disconnect();
      release();

      const queuedJob = await Job.get<Job>("RUN_B");
      expect(queuedJob?.status).toBe("cancelled");
    } finally {
      if (prev === undefined) delete process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW;
      else process.env.MAX_CONCURRENT_RUNS_PER_WORKFLOW = prev;
    }
  });

  it("persists cancellation and delivers an ordered terminal job_update when cancelling an active job", async () => {
    // The toolbar Stop button sends a `cancel_job` command over the websocket.
    // For an active (running) job this must mark the persisted row cancelled
    // right away — the runner's own cleanup can lag, so without this jobs.list
    // (the Queue panel's source) keeps reporting the job as running until that
    // slow cleanup lands. The terminal job_update itself is NOT sent eagerly:
    // it relays from the kernel through the drain loop, after the node-level
    // terminal updates (lifecycle.running-after-job-terminal — the reliability
    // harness's mid-run-cancel journeys pin the ordering).
    await initTestDb();
    let release!: () => void;
    const gate = new Promise<void>((r2) => {
      release = r2;
    });
    const r = new WebSocketClientSession({
      resolveExecutor: () => ({
        async process() {
          await gate;
          return {};
        }
      })
    });
    try {
      await r.connect(ws);
      const graph = {
        nodes: [
          {
            id: "n1",
            type: "nodetool.constant.String",
            name: "nodetool.constant.String",
            properties: { value: "x" }
          }
        ],
        edges: []
      };
      await Job.create({
        id: "RUN_ACTIVE",
        workflow_id: "wf-active",
        user_id: "1",
        status: "scheduled"
      });

      await r.jobs.runJob({ job_id: "RUN_ACTIVE", workflow_id: "wf-active", graph });
      // Let the job reach the active map before cancelling.
      await new Promise((res) => setTimeout(res, 20));

      await r.handleCommand({
        command: "cancel_job",
        data: { job_id: "RUN_ACTIVE", workflow_id: "wf-active" }
      });

      // The persisted row is cancelled immediately, not after runner cleanup.
      const job = await Job.get<Job>("RUN_ACTIVE");
      expect(job?.status).toBe("cancelled");

      // The kernel's terminal cancelled job_update arrives through the drain
      // loop once cancellation propagates — ordered after node terminals, so
      // it is awaited rather than asserted synchronously. The gated node
      // ignores the abort signal, so open the gate to let the actor settle;
      // the run's status stays cancelled regardless.
      release();
      const sawCancelled = async (): Promise<boolean> =>
        ws.sentBytes
          .map((b) => unpack(b) as Record<string, unknown>)
          .some(
            (m) =>
              m.type === "job_update" &&
              m.job_id === "RUN_ACTIVE" &&
              m.status === "cancelled"
          );
      const deadline = Date.now() + 5000;
      while (!(await sawCancelled()) && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 20));
      }
      expect(await sawCancelled()).toBe(true);
    } finally {
      release();
      await r.disconnect();
    }
  });
});

describe("WebSocketClientSession binary frame size guard", () => {
  const KEY = "NODETOOL_WS_MAX_MESSAGE_BYTES";
  let ws: MockWebSocket;
  let runner: WebSocketClientSession;

  beforeEach(async () => {
    resetEnvironment();
    delete process.env[KEY];
    ws = new MockWebSocket();
    runner = new WebSocketClientSession({ resolveExecutor });
    await runner.connect(ws);
  });

  afterEach(async () => {
    delete process.env[KEY];
    resetEnvironment();
    await runner.disconnect();
  });

  it("rejects an incoming binary frame larger than the limit", async () => {
    process.env[KEY] = "16";
    ws.queue.push({ type: "websocket.message", bytes: new Uint8Array(17) });
    await expect(runner.receiveMessage()).rejects.toThrow(
      /exceeds maximum size/
    );
  });

  it("accepts a binary frame within the configured limit", async () => {
    process.env[KEY] = String(1024 * 1024);
    ws.queue.push({ type: "websocket.message", bytes: pack({ type: "ping" }) });
    const msg = await runner.receiveMessage();
    expect(msg?.type).toBe("ping");
  });

  it("honors NODETOOL_WS_MAX_MESSAGE_BYTES (a small cap rejects a valid frame)", async () => {
    const payload = pack({ type: "ping", padding: "x".repeat(256) });
    process.env[KEY] = String(payload.length - 1);
    ws.queue.push({ type: "websocket.message", bytes: payload });
    await expect(runner.receiveMessage()).rejects.toThrow(
      /exceeds maximum size/
    );
  });

  it("rejects an incoming text frame larger than the limit", async () => {
    process.env[KEY] = "16";
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({ type: "ping", padding: "x".repeat(256) })
    });
    await expect(runner.receiveMessage()).rejects.toThrow(
      /exceeds maximum size/
    );
  });

  it("accepts a text frame within the configured limit", async () => {
    process.env[KEY] = String(1024 * 1024);
    ws.queue.push({
      type: "websocket.message",
      text: JSON.stringify({ type: "ping" })
    });
    const msg = await runner.receiveMessage();
    expect(msg?.type).toBe("ping");
  });
});

describe("WebSocketClientSession image tool results", () => {
  const runner = new WebSocketClientSession({ resolveExecutor });

  it("lets view_image read a materialized frame without a persistent asset row", async () => {
    initTestDb();
    const ctx = new ProcessingContext({ userId: "1", storage: new InMemoryStorageAdapter() });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const out = await runner.chat.materializeToolResultImages({
      frames: [{ timelineTimeMs: 5000, dataUrl: `data:image/png;base64,${png}` }]
    }, ctx);
    const result = out as { frames: Array<{ image_id: string }> };
    const handle = result.frames[0]!.image_id;
    const viewed = (await toolForCapabilityName("view_image").process(ctx, { image_id: handle })) as {
      ok: boolean;
      image_content: { uri: string; mimeType: string };
    };
    expect(viewed).toMatchObject({
      ok: true,
      image_content: { uri: `/api/storage/${handle}`, mimeType: "image/png" }
    });
    const resolved = await ctx.resolveMessageMediaUris([
      { role: "user", content: [{ type: "image_url", image: viewed.image_content }] }
    ]);
    expect(resolved[0]!.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "image_url",
          image: expect.objectContaining({
            uri: expect.stringContaining(`;base64,${png}`)
          })
        })
      ])
    );
  });

  function makeCtx() {
    const stored: Array<{ key: string; bytes: Uint8Array; mimeType: string }> =
      [];
    const ctx = {
      storage: {
        store: async (key: string, bytes: Uint8Array, mimeType: string) => {
          stored.push({ key, bytes, mimeType });
          return `mem://${key}`;
        }
      }
    };
    return { ctx, stored };
  }

  const materialize = (result: unknown, ctx: unknown) =>
    runner.chat.materializeToolResultImages(result, ctx as never);

  it("stores an image_content blob as a temp asset and returns a handle", async () => {
    const { ctx, stored } = makeCtx();
    const out = (await materialize(
      {
        ok: true,
        note: "Rendered viewport (PNG).",
        image_content: { data: "QUJD", mimeType: "image/png" }
      },
      ctx
    )) as Record<string, any>;

    expect(stored).toHaveLength(1);
    expect(stored[0].key).toMatch(/\.png$/);
    expect(out.image_content).toBeUndefined();
    expect(out.image_id).toBe(stored[0].key);
    expect(out.note).toContain("view_image");
    // The base64 pixels never reach the serialized tool message.
    expect(JSON.stringify(out)).not.toContain("QUJD");
  });

  it("stores each timeline frame as a temp asset handle", async () => {
    const { ctx, stored } = makeCtx();
    const out = (await materialize(
      {
        ok: true,
        clip: { name: "Shot 4" },
        frames: [
          {
            timelineTimeMs: 1200,
            sourceTimeMs: 500,
            dataUrl: "data:image/jpeg;base64,QUJD"
          },
          {
            timelineTimeMs: 2400,
            sourceTimeMs: 1700,
            dataUrl: "data:image/jpeg;base64,REVG"
          }
        ]
      },
      ctx
    )) as Record<string, any>;

    expect(stored).toHaveLength(2);
    expect(stored[0].key).toMatch(/\.jpg$/);
    const frames = out.frames as Array<Record<string, unknown>>;
    expect(frames[0].dataUrl).toBeUndefined();
    expect(frames[0].image_id).toBe(stored[0].key);
    expect(frames[0].timelineTimeMs).toBe(1200);
    expect(out.note).toContain("view_image");
    expect(JSON.stringify(out)).not.toContain("QUJD");
  });

  it("passes a remote image URL through as a handle without storing", async () => {
    const { ctx, stored } = makeCtx();
    const out = (await materialize(
      {
        ok: true,
        image_content: { uri: "https://example.com/cap.png", mimeType: "image/png" }
      },
      ctx
    )) as Record<string, any>;
    expect(stored).toHaveLength(0);
    expect(out.image_id).toBe("https://example.com/cap.png");
    expect(out.image_content).toBeUndefined();
  });

  it("leaves ordinary (non-image) results untouched", async () => {
    const { ctx } = makeCtx();
    expect(await materialize({ ok: true, count: 3 }, ctx)).toEqual({
      ok: true,
      count: 3
    });
    expect(await materialize("plain string", ctx)).toBe("plain string");
    expect(await materialize(null, ctx)).toBeNull();
  });
});
