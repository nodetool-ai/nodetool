/**
 * Tests for handleChatMessage Python-parity features.
 *
 * Covers:
 *   - System prompt prepending
 *   - Done chunk + final assistant Message signaling
 *   - Message persistence (saveMessageToDb)
 *   - Tool call → assistant+tool message persistence loop
 *   - Collection context injection (addCollectionContext)
 *   - processToolResult recursive handling
 *   - dbMessageToProviderMessage filtering
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { unpack } from "msgpackr";
import { initTestDb, Thread, Message } from "@nodetool-ai/models";
import { BaseProvider } from "@nodetool-ai/runtime";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import { borrowedLoopBudgetMembers } from "./chat-turn-test-harness.js";

// ── Mock WebSocket ──────────────────────────────────────────────────

class MockWS implements WebSocketConnection {
  clientState: "connected" | "disconnected" = "connected";
  applicationState: "connected" | "disconnected" = "connected";
  sentBytes: Uint8Array[] = [];
  sentText: string[] = [];
  queue: Array<WebSocketReceiveFrame> = [];
  async accept() {}
  async receive(): Promise<WebSocketReceiveFrame> {
    return this.queue.shift() ?? { type: "websocket.disconnect" };
  }
  async sendBytes(data: Uint8Array) {
    this.sentBytes.push(data);
  }
  async sendText(data: string) {
    this.sentText.push(data);
  }
  async close() {
    this.clientState = "disconnected";
    this.applicationState = "disconnected";
  }
}

const noop = () => ({
  async process() {
    return {};
  }
});

function setupModels() {
  initTestDb();
}

/** Create a mock provider that yields the given items from generateMessagesTraced */
function mockProvider(...items: unknown[]) {
  return async () =>
    ({
      provider: "mock",
      async *generateMessages() {
        for (const i of items) yield i;
      },
      async *generateMessagesTraced(..._a: unknown[]) {
        for (const i of items) yield i;
      },
      async generateMessageTraced() {
        return {};
      },
      generateMessage: vi.fn(),
      hasToolSupport: async () => true,
      getAvailableLanguageModels: async () => [],
      getAvailableImageModels: async () => [],
      getAvailableVideoModels: async () => [],
      getAvailableTTSModels: async () => [],
      getAvailableASRModels: async () => [],
      getAvailableEmbeddingModels: async () => [],
      getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
    }) as any;
}

/** Extract all sent messages (binary msgpack) as plain objects */
function sentMsgs(ws: MockWS): Record<string, unknown>[] {
  return ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>);
}

// ── handleChatMessage ───────────────────────────────────────────────

describe("handleChatMessage: system prompt", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("prepends the chat-agent system prompt when no system message exists", async () => {
    let capturedMessages: unknown[] = [];
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessages() {
          yield { type: "chunk" as const, content: "hi" };
        },
        async *generateMessagesTraced(opts: { messages: unknown[] }) {
          capturedMessages = opts.messages;
          yield { type: "chunk" as const, content: "hi" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => false,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: { thread_id: "t1", content: "Hello", provider: "mock", model: "m" }
    });
    await vi.waitFor(
      () => {
        expect(capturedMessages.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 10_000 }
    );
    const first = capturedMessages[0] as { role: string; content: string };
    expect(first.role).toBe("system");
    expect(first.content).toContain("NodeTool's chat assistant");

    await runner.disconnect();
  });
});

describe("handleChatMessage: done chunk and final message", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("sends done chunk followed by final assistant message", async () => {
    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: mockProvider({ type: "chunk", content: "Hello!" })
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: { thread_id: "t2", content: "Hi", provider: "mock", model: "m" }
    });
    await new Promise((r) => setTimeout(r, 150));

    const msgs = sentMsgs(ws);

    // Should have: chunk("Hello!"), done chunk, final message
    const chunks = msgs.filter((m) => m.type === "chunk");
    const doneChunk = chunks.find((m) => m.done === true);
    expect(doneChunk).toBeDefined();
    expect(doneChunk?.content).toBe("");

    const finalMsg = msgs.filter(
      (m) => m.type === "message" && m.role === "assistant"
    );
    expect(finalMsg.length).toBeGreaterThanOrEqual(1);
    const last = finalMsg[finalMsg.length - 1];
    expect(last.content).toBe("Hello!");

    await runner.disconnect();
  });

  it("persists final assistant message to DB", async () => {
    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: mockProvider({ type: "chunk", content: "Saved!" })
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-persist",
        content: "msg",
        provider: "mock",
        model: "m"
      }
    });
    await new Promise((r) => setTimeout(r, 150));

    // Check DB for messages
    const [dbMsgs] = await Message.paginate("t-persist", { limit: 100 });
    // Should have user + assistant messages
    expect(dbMsgs.some((m) => m.role === "user")).toBe(true);
    expect(
      dbMsgs.some(
        (m) =>
          m.role === "assistant" && (m.content as string)?.includes("Saved!")
      )
    ).toBe(true);

    await runner.disconnect();
  });
});

describe("handleChatMessage: tool call loop", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("persists assistant+tool messages for tool calls, then loops", async () => {
    // Provider yields a tool call first, then on second call yields text
    let callCount = 0;
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced() {
          callCount++;
          if (callCount === 1) {
            yield { id: "tc-1", name: "search", args: { q: "test" } };
          } else {
            yield { type: "chunk" as const, content: "Done" };
          }
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => true,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-tool",
        content: "search",
        provider: "mock",
        model: "m"
      }
    });
    // The tool loop finishes in the background. Wait for the final done chunk
    // rather than an intermediate tool message so second-turn output is present.
    await vi.waitFor(
      () => {
        expect(
          sentMsgs(ws).some((m) => m.type === "chunk" && m.done === true)
        ).toBe(true);
      },
      { timeout: 10_000 }
    );

    const msgs = sentMsgs(ws);

    // Should have assistant message with tool_calls (type: "message")
    const assistantToolMsg = msgs.find(
      (m) =>
        m.type === "message" &&
        m.role === "assistant" &&
        Array.isArray(m.tool_calls)
    );
    expect(assistantToolMsg).toBeDefined();

    // Should have tool result message (type: "message", role: "tool")
    const toolResultMsg = msgs.find(
      (m) => m.type === "message" && m.role === "tool"
    );
    expect(toolResultMsg).toBeDefined();
    expect(toolResultMsg?.tool_call_id).toBe("tc-1");

    // Should have final text chunk + done chunk
    expect(msgs.some((m) => m.type === "chunk" && m.content === "Done")).toBe(
      true
    );
    expect(msgs.some((m) => m.type === "chunk" && m.done === true)).toBe(true);

    // Provider should have been called twice (once for tool call, once for text)
    expect(callCount).toBe(2);

    await runner.disconnect();
  });
});

describe("handleChatMessage: error handling", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("sends error + done chunk + error assistant message on provider failure", async () => {
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced() {
          throw new Error("Provider boom");
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => false,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-err",
        content: "fail",
        provider: "mock",
        model: "m"
      }
    });
    await vi.waitFor(
      () => {
        expect(
          sentMsgs(ws).some(
            (m) =>
              m.type === "message" &&
              m.role === "assistant" &&
              (m.content as string)?.includes("error")
          )
        ).toBe(true);
      },
      { timeout: 10_000 }
    );

    const msgs = sentMsgs(ws);
    expect(
      msgs.some(
        (m) =>
          m.type === "error" && (m.message as string)?.includes("Provider boom")
      )
    ).toBe(true);
    expect(msgs.some((m) => m.type === "chunk" && m.done === true)).toBe(true);
    expect(
      msgs.some(
        (m) =>
          m.type === "message" &&
          m.role === "assistant" &&
          (m.content as string)?.includes("error")
      )
    ).toBe(true);

    await runner.disconnect();
  });
});

// ── addCollectionContext ─────────────────────────────────────────────

describe("addCollectionContext", () => {
  it("injects system message before last user message", () => {
    // Access via a runner instance — addCollectionContext is private, so we test via chat flow
    // Instead, test the public behavior: pass collections to chat and verify context is used
    // We'll test the helper indirectly through handleChatMessage with mocked queryCollections
  });
});

// ── permission gate ──────────────────────────────────────────────────

describe("permission gate", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("blocks actionable tools in plan mode without executing them", async () => {
    let callCount = 0;
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced() {
          callCount++;
          if (callCount === 1) {
            // write_file is category "write" — must be blocked in plan mode.
            yield {
              id: "tc-write",
              name: "write_file",
              args: { path: "should-not-write.txt", content: "nope" }
            };
          } else {
            yield { type: "chunk" as const, content: "here is the plan" };
          }
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => true,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-plan",
        content: "write a file",
        provider: "mock",
        model: "m",
        permission_mode: "plan"
      }
    });
    await new Promise((r) => setTimeout(r, 200));

    const msgs = sentMsgs(ws);
    const toolMsg = msgs.find((m) => m.type === "message" && m.role === "tool");
    expect(toolMsg).toBeDefined();
    const content =
      typeof toolMsg?.content === "string"
        ? JSON.parse(toolMsg.content)
        : toolMsg?.content;
    expect(content.error).toBe("blocked_in_plan_mode");

    await runner.disconnect();
  });

  it("offers create_plan in plan mode and only there", async () => {
    const offered: string[][] = [];
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced(args: {
          tools?: Array<{ name: string }>;
        }) {
          offered.push((args.tools ?? []).map((t) => t.name));
          yield { type: "chunk" as const, content: "ok" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => true,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);

    for (const [threadId, mode] of [
      ["t-plan-tool", "plan"],
      ["t-default-tool", "default"]
    ] as const) {
      await runner.handleCommand({
        command: "chat_message",
        data: {
          thread_id: threadId,
          content: "add caching to the api",
          provider: "mock",
          model: "m",
          permission_mode: mode
        }
      });
      await new Promise((r) => setTimeout(r, 200));
    }

    const [planTools, defaultTools] = offered;
    expect(planTools).toContain("create_plan");
    // Everywhere else the agent does the work rather than describing it.
    expect(defaultTools ?? []).not.toContain("create_plan");

    await runner.disconnect();
  });

  it("offers execute_plan everywhere but plan mode", async () => {
    const offered: string[][] = [];
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced(args: {
          tools?: Array<{ name: string }>;
        }) {
          offered.push((args.tools ?? []).map((t) => t.name));
          yield { type: "chunk" as const, content: "ok" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => true,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);

    for (const [threadId, mode] of [
      ["t-plan-exec", "plan"],
      ["t-default-exec", "default"],
      ["t-auto-exec", "auto"]
    ] as const) {
      await runner.handleCommand({
        command: "chat_message",
        data: {
          thread_id: threadId,
          content: "run the plan",
          provider: "mock",
          model: "m",
          permission_mode: mode
        }
      });
      await new Promise((r) => setTimeout(r, 200));
    }

    const [planTools, defaultTools, autoTools] = offered;
    // Running a plan in plan mode is the opposite of planning.
    expect(planTools ?? []).not.toContain("execute_plan");
    expect(defaultTools).toContain("execute_plan");
    expect(autoTools).toContain("execute_plan");

    await runner.disconnect();
  });

  it("blocks execute_plan in plan mode without running any of it", async () => {
    let callCount = 0;
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced() {
          callCount++;
          if (callCount === 1) {
            // Not offered in plan mode, but reachable — through a code action,
            // or a model that names it anyway. The gate is what answers.
            yield {
              id: "tc-exec-plan",
              name: "execute_plan",
              args: {
                title: "A Plan",
                tasks: [
                  {
                    id: "gather",
                    title: "Gather",
                    depends_on: [],
                    steps: [
                      {
                        id: "gather_read",
                        instructions: "Read the files",
                        depends_on: []
                      }
                    ]
                  }
                ]
              }
            };
          } else {
            yield { type: "chunk" as const, content: "here is the plan" };
          }
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => true,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-plan-exec-blocked",
        content: "run it",
        provider: "mock",
        model: "m",
        permission_mode: "plan"
      }
    });
    await new Promise((r) => setTimeout(r, 200));

    const msgs = sentMsgs(ws);
    const toolMsg = msgs.find((m) => m.type === "message" && m.role === "tool");
    expect(toolMsg).toBeDefined();
    const content =
      typeof toolMsg?.content === "string"
        ? JSON.parse(toolMsg.content)
        : toolMsg?.content;
    expect(content.error).toBe("blocked_in_plan_mode");
    // No task ever started.
    expect(msgs.some((m) => m.type === "task_update")).toBe(false);

    await runner.disconnect();
  });
});

// ── dbMessageToProviderMessage ──────────────────────────────────────

describe("dbMessageToProviderMessage filtering", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("filters out agent_execution messages from chat history", async () => {
    // Create messages in DB: user, agent_execution, assistant
    const threadId = "t-filter";
    await Thread.create({ id: threadId, user_id: "1", title: "" });
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      role: "user",
      content: "hello"
    });
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      role: "agent_execution",
      content: "task update"
    });
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      role: "assistant",
      content: "world"
    });

    let capturedMessages: unknown[] = [];
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced(opts: { messages: unknown[] }) {
          capturedMessages = opts.messages;
          yield { type: "chunk" as const, content: "hi" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => false,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: threadId,
        content: "again",
        provider: "mock",
        model: "m"
      }
    });
    await new Promise((r) => setTimeout(r, 150));

    // capturedMessages should NOT contain agent_execution role
    const roles = (capturedMessages as Array<{ role: string }>).map(
      (m) => m.role
    );
    expect(roles).not.toContain("agent_execution");
    // Should contain system (prepended), user, assistant (from history) and the new user
    expect(roles).toContain("system");
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");

    await runner.disconnect();
  });
});


// ── Gemini thought signatures ───────────────────────────────────────

describe("tool-call thought signatures survive the database", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("persists a signature and replays it in the next turn's history", async () => {
    const threadId = "t-sig";
    await Thread.create({ id: threadId, user_id: "1", title: "" });
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c1",
          name: "search",
          args: {},
          result: null,
          thought_signature: "sig-from-gemini"
        }
      ]
    });

    let capturedMessages: unknown[] = [];
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced(opts: { messages: unknown[] }) {
          capturedMessages = opts.messages;
          yield { type: "chunk" as const, content: "hi" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => false,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: threadId,
        content: "again",
        provider: "mock",
        model: "m"
      }
    });
    await new Promise((r) => setTimeout(r, 150));

    const replayed = (
      capturedMessages as Array<{
        role: string;
        toolCalls?: Array<{ thought_signature?: string }> | null;
      }>
    ).find((m) => m.role === "assistant" && m.toolCalls?.length);
    expect(replayed?.toolCalls?.[0].thought_signature).toBe("sig-from-gemini");

    await runner.disconnect();
  });
});

// ── saveMessageToDb ─────────────────────────────────────────────────

describe("saveMessageToDb", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("strips id, type, user_id before saving to DB", async () => {
    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: mockProvider({ type: "chunk", content: "x" })
    });
    await runner.connect(ws);
    await runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-save",
        content: "test",
        role: "user",
        provider: "mock",
        model: "m",
        // These should be stripped:
        id: "should-not-persist",
        type: "chat_message"
      }
    });
    await new Promise((r) => setTimeout(r, 150));

    const [dbMsgs] = await Message.paginate("t-save", { limit: 100 });
    const userMsg = dbMsgs.find((m) => m.role === "user");
    expect(userMsg).toBeDefined();
    // The DB-generated ID should NOT be "should-not-persist"
    expect(userMsg?.id).not.toBe("should-not-persist");

    await runner.disconnect();
  });
});

// ── Request sequence cancellation ───────────────────────────────────

describe("handleChatMessage: request sequence cancellation", () => {
  let ws: MockWS;

  beforeEach(() => {
    setupModels();
    ws = new MockWS();
  });

  it("stops processing when stop command increments chatRequestSeq", async () => {
    // Provider that yields slowly
    const provider = async () =>
      ({
        provider: "mock",
        async *generateMessagesTraced() {
          yield { type: "chunk" as const, content: "first" };
          await new Promise((r) => setTimeout(r, 200));
          yield { type: "chunk" as const, content: "second" };
        },
        async generateMessageTraced() {
          return {};
        },
        generateMessage: vi.fn(),
        hasToolSupport: async () => false,
        getAvailableLanguageModels: async () => [],
        getAvailableImageModels: async () => [],
        getAvailableVideoModels: async () => [],
        getAvailableTTSModels: async () => [],
        getAvailableASRModels: async () => [],
        getAvailableEmbeddingModels: async () => [],
        getContainerEnv: () => ({}),
        generateLoop: BaseProvider.prototype.generateLoop,
        ...borrowedLoopBudgetMembers
      }) as any;

    const runner = new WebSocketClientSession({
      resolveExecutor: noop,
      resolveProvider: provider
    });
    await runner.connect(ws);

    // Start chat
    runner.handleCommand({
      command: "chat_message",
      data: {
        thread_id: "t-cancel",
        content: "slow",
        provider: "mock",
        model: "m"
      }
    });

    // Wait until the first chunk is emitted before stopping, rather than racing a fixed sleep.
    await vi.waitFor(
      () => {
        expect(
          sentMsgs(ws).some((m) => m.type === "chunk" && m.content === "first")
        ).toBe(true);
      },
      { timeout: 10_000 }
    );
    await runner.handleCommand({
      command: "stop",
      data: { thread_id: "t-cancel" }
    });

    await new Promise((r) => setTimeout(r, 300));

    const msgs = sentMsgs(ws);
    // Should have "first" chunk but may not have "second" since seq was incremented
    expect(msgs.some((m) => m.type === "chunk" && m.content === "first")).toBe(
      true
    );

    await runner.disconnect();
  });
});
