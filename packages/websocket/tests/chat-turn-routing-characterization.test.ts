/**
 * Characterization of the turn's refusal and routing branches, the
 * preparation failures of `run_node`, the node-type resolver a chat-started
 * run receives, a Stop that lands while a workflow run is streaming, its
 * terminal chunk, and the conflicts of a manual compaction.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { initTestDb, Job, Message, Workflow } from "@nodetool-ai/models";
import { MissingPackError, type MissingPackDetails } from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  makeChatTurnHarness,
  fakeProvider,
  type ChatTurnHarness
} from "./chat-turn-test-harness.js";

const DETAILS: MissingPackDetails = {
  error: "missing_pack",
  packs: [],
  runtimeLibraries: [],
  nodeTypes: ["test.Echo"],
  install: { supported: true, reason: null, command: null },
  restartRequired: false
};

/** The private members these tests observe. */
interface Internals {
  admitManagedSpend(userId: string, model: string): Promise<unknown>;
  admitTurnQuota(userId: string, needs: unknown[]): Promise<unknown>;
  runSingleNode(
    nodeType: string,
    inputs: Record<string, unknown>,
    userId: string
  ): Promise<unknown>;
}

const internals = (harness: ChatTurnHarness): Internals =>
  harness.handler as unknown as Internals;

function harnessWithProvider(): ChatTurnHarness {
  return makeChatTurnHarness({
    session: { resolveProvider: async () => fakeProvider({}) }
  });
}

describe("turn refusals", () => {
  beforeEach(() => {
    initTestDb();
  });

  function errorFrames(harness: ChatTurnHarness): unknown[] {
    return harness.session.messages.filter((m) => m.type === "error");
  }

  it("refuses when the session has no provider resolver", async () => {
    const harness = makeChatTurnHarness();
    await harness.handler.handleChatMessage({
      thread_id: "t-noresolver",
      content: "hi",
      provider: "mock",
      model: "m"
    });
    expect(errorFrames(harness)).toEqual([
      {
        type: "error",
        message: "No provider resolver configured",
        thread_id: "t-noresolver"
      }
    ]);
  });

  it("refuses when the project folder cannot be opened", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () => fakeProvider({}),
        workspaceResolver: async () => ({ ok: false, reason: "no folder" })
      }
    });
    await harness.handler.handleChatMessage({
      thread_id: "t-nofolder",
      content: "hi",
      provider: "mock",
      model: "m"
    });
    expect(errorFrames(harness)).toEqual([
      { type: "error", message: "no folder", thread_id: "t-nofolder" }
    ]);
  });

  it.each([
    ["a chat turn", {}, [{ kind: "tokens", provider: "top" }]],
    [
      "a media_generation in chat mode",
      { media_generation: { mode: "chat", provider: "other" } },
      [{ kind: "tokens", provider: "top" }]
    ],
    [
      "a media turn with its own provider",
      { media_generation: { mode: "image", provider: "other" } },
      [{ kind: "media", provider: "other" }]
    ],
    [
      "a media turn without one",
      { media_generation: { mode: "image" } },
      [{ kind: "media", provider: "top" }]
    ],
    [
      "a media turn with an empty one",
      { media_generation: { mode: "image", provider: "" } },
      [{ kind: "media", provider: "" }]
    ]
  ])("asks the quota for %s", async (_name, extra, needs) => {
    const harness = harnessWithProvider();
    const quota = vi
      .spyOn(internals(harness), "admitTurnQuota")
      .mockResolvedValue({ allowed: false, reason: "over quota" });
    await harness.handler.handleChatMessage({
      thread_id: "t-quota",
      content: "hi",
      provider: "top",
      model: "m",
      ...extra
    });
    expect(quota).toHaveBeenCalledWith("1", needs);
    expect(errorFrames(harness)).toEqual([
      { type: "error", message: "over quota", thread_id: "t-quota" }
    ]);
  });

  it.each([
    ["a chat turn", "nodetool", {}, "m"],
    [
      "a media turn overriding the provider and model",
      "top",
      {
        media_generation: {
          mode: "image",
          provider: "nodetool",
          model: "media-m"
        }
      },
      "media-m"
    ],
    [
      "a media turn with empty overrides",
      "nodetool",
      { media_generation: { mode: "image", provider: "", model: "" } },
      "m"
    ]
  ])(
    "admits managed spend for %s",
    async (_name, provider, extra, admittedModel) => {
      const harness = harnessWithProvider();
      const spend = vi
        .spyOn(internals(harness), "admitManagedSpend")
        .mockResolvedValue({ allowed: false, reason: "no credit" });
      await harness.handler.handleChatMessage({
        thread_id: "t-spend",
        content: "hi",
        provider,
        model: "m",
        ...extra
      });
      expect(spend).toHaveBeenCalledWith("1", admittedModel);
      expect(errorFrames(harness)).toEqual([
        { type: "error", message: "no credit", thread_id: "t-spend" }
      ]);
    }
  );
});

describe("run_node preparation failures", () => {
  beforeEach(() => {
    initTestDb();
  });

  const throwing = (error: unknown) => async (): Promise<never> => {
    throw error;
  };

  it.each([
    [
      "hydration, missing pack",
      { hydrateGraph: throwing(new MissingPackError(DETAILS)) },
      DETAILS
    ],
    [
      "hydration, other error",
      { hydrateGraph: throwing(new Error("registry offline")) },
      { error: "Failed to prepare node 'test.Echo': registry offline" }
    ],
    [
      "prerequisite, missing pack",
      { beforeRunJob: throwing(new MissingPackError(DETAILS)) },
      DETAILS
    ],
    [
      "prerequisite, thrown string",
      { beforeRunJob: throwing("no python") },
      { error: "Node prerequisites failed: no python" }
    ]
  ])("answers %s", async (_name, deps, answer) => {
    const harness = makeChatTurnHarness({ deps });
    await expect(
      internals(harness).runSingleNode("test.Echo", {}, "1")
    ).resolves.toEqual(answer);
  });
});

const resolved = { nodeType: "test.Other" };

describe.each([
  ["a function", async () => resolved],
  ["an object", { resolveNodeType: async () => resolved }]
])("node-type resolver given as %s", (_name, resolveNodeType) => {
  beforeEach(() => {
    initTestDb();
  });

  function probingHarness(seen: unknown[]): ChatTurnHarness {
    return makeChatTurnHarness({
      session: {
        resolveNodeType: resolveNodeType as never,
        resolveExecutor: () => ({
          async process(_inputs: unknown, context?: ProcessingContext) {
            seen.push(await context?.resolveNodeType?.("test.Other"));
            seen.push(typeof context?.resolveExecutor);
            return { output: "ok" };
          }
        }),
        resolveProvider: async () => fakeProvider({})
      }
    });
  }

  it("reaches a run_node context", async () => {
    const seen: unknown[] = [];
    await internals(probingHarness(seen)).runSingleNode("test.Echo", {}, "1");
    expect(seen).toEqual([resolved, "function"]);
  });

  it("reaches a chat-started workflow context", async () => {
    const seen: unknown[] = [];
    await Workflow.create({
      id: "wf-resolve",
      user_id: "1",
      name: "wf",
      graph: {
        nodes: [{ id: "n1", type: "test.Echo", data: {} }],
        edges: []
      },
      access: "private"
    });
    await probingHarness(seen).handler.handleChatMessage({
      thread_id: "t-resolve",
      content: "run",
      workflow_target: "workflow",
      workflow_id: "wf-resolve"
    });
    expect(seen).toEqual([resolved, "function"]);
  });
});

describe("Stop during a streaming workflow run", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("cancels the parked run and reports it cancelled", async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => {
      started = r;
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const harness = makeChatTurnHarness({
      session: {
        resolveExecutor: () => ({
          async process() {
            started();
            await gate;
            return { output: "late" };
          }
        }),
        resolveProvider: async () => fakeProvider({})
      }
    });
    await Workflow.create({
      id: "wf-stop",
      user_id: "1",
      name: "wf",
      graph: {
        nodes: [{ id: "n1", type: "test.Echo", data: {} }],
        edges: []
      },
      access: "private"
    });

    const controller = new AbortController();
    const turn = harness.handler.handleChatMessage(
      {
        thread_id: "t-stop",
        content: "run",
        workflow_target: "workflow",
        workflow_id: "wf-stop"
      },
      undefined,
      controller.signal
    );
    await running;
    controller.abort();
    release();
    await turn;

    expect(harness.jobs.ops()).toEqual(["register", "release"]);
    const updates = harness.session.messagesOfType("job_update");
    expect(updates[updates.length - 1].status).toBe("cancelled");
    await vi.waitFor(async () => {
      const job = await Job.get(harness.jobs.calls[0].jobId);
      expect(job?.status).toBe("cancelled");
    });
  });
});

describe("workflow terminal chunk", () => {
  beforeEach(() => {
    initTestDb();
  });

  it.each([
    ["a completed run", "wf-done"],
    ["a failed turn", "wf-missing"]
  ])("is the last frame of %s", async (_name, workflowId) => {
    const harness = makeChatTurnHarness({
      session: {
        resolveExecutor: () => ({
          async process() {
            return { output: "ok" };
          }
        }),
        resolveProvider: async () => fakeProvider({})
      }
    });
    await Workflow.create({
      id: "wf-done",
      user_id: "1",
      name: "wf",
      graph: {
        nodes: [{ id: "n1", type: "test.Echo", data: {} }],
        edges: []
      },
      access: "private"
    });
    await harness.handler.handleChatMessage({
      thread_id: "t-chunk",
      content: "run",
      workflow_target: "workflow",
      workflow_id: workflowId
    });
    const last = harness.session.messages.at(-1);
    expect(last).toEqual({
      type: "chunk",
      content: "",
      done: true,
      job_id: expect.any(String),
      workflow_id: workflowId,
      thread_id: "t-chunk"
    });
  });
});

describe("manual compaction conflicts", () => {
  beforeEach(() => {
    initTestDb();
  });

  const at = (second: number): string =>
    new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const row = { thread_id: "t-conflict", user_id: "1" };

  it.each([
    [
      "the summarized boundary was deleted",
      async (lastId: string) => {
        await (await Message.get(lastId))?.delete();
      }
    ],
    [
      "a reply landed after the boundary",
      async () => {
        await Message.create({
          ...row,
          created_at: at(9),
          role: "assistant",
          content: "late reply"
        });
      }
    ]
  ])("refuses when %s", async (_name, interfere) => {
    let lastId = "";
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateMessageTraced: async () => {
              await interfere(lastId);
              return { role: "assistant", content: "Summary" };
            }
          })
      }
    });
    await harness.handler.handleChatMessage({
      thread_id: "t-conflict",
      content: "",
      provider: "mock",
      model: "m",
      compact: true
    });
    await Message.create({
      ...row,
      created_at: at(1),
      role: "user",
      content: "ask"
    });
    const last = await Message.create({
      ...row,
      created_at: at(2),
      role: "assistant",
      content: "answer"
    });
    lastId = last.id;
    harness.session.sent.length = 0;

    await harness.handler.handleChatMessage({
      thread_id: "t-conflict",
      content: "",
      provider: "mock",
      model: "m",
      compact: true
    });

    expect(harness.session.messages).toEqual([
      {
        type: "error",
        message: "The conversation changed while compacting. Please try again.",
        thread_id: "t-conflict"
      }
    ]);
  });
});
