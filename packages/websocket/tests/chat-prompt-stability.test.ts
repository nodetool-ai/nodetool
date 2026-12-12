/**
 * Where a chat turn puts each kind of context, and why.
 *
 * Providers cache the longest stable prefix on their own, and Anthropic and
 * the OpenAI Responses API hoist *every* system-role message into one system
 * string ahead of the conversation. So the placement rule this file pins is:
 * stable context (the shipped skills' catalog) belongs in the system message,
 * volatile context (the user's own skills, an invoked skill's body, thread
 * memory, RAG hits) belongs at the tail, folded into the last user message. A
 * volatile system message would rewrite that hoisted string every turn and
 * invalidate the whole prefix. `chat-cache-invariants.test.ts` pins the
 * byte-level invariants.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  COMPACTION_EVENT_TYPE,
  compactionMessageContent,
  initTestDb,
  Memory,
  Message,
  Skill
} from "@nodetool-ai/models";
import { BaseProvider } from "@nodetool-ai/runtime";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import { borrowedLoopBudgetMembers } from "./chat-turn-test-harness.js";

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

interface CapturedMessage {
  role: string;
  content: unknown;
}

/** Run one chat turn and return the messages the provider was handed. */
async function runTurn(
  threadId: string,
  content: string,
  extra: Record<string, unknown> = {},
  clientTools: Array<Record<string, unknown>> = []
): Promise<CapturedMessage[]> {
  let captured: CapturedMessage[] = [];
  const provider = async () =>
    ({
      provider: "mock",
      async *generateMessages() {
        yield { type: "chunk" as const, content: "ok" };
      },
      async *generateMessagesTraced(opts: { messages: CapturedMessage[] }) {
        captured = opts.messages;
        yield { type: "chunk" as const, content: "ok" };
      },
      async generateMessageTraced() {
        // The one-shot call compaction summarizes with. Idle unless a test
        // pushes a turn over the compaction threshold.
        return { role: "assistant", content: "Earlier: the user said hello." };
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
    }) as never;

  const ws = new MockWS();
  const runner = new WebSocketClientSession({
    resolveExecutor: noop,
    resolveProvider: provider
  });
  await runner.connect(ws);
  if (clientTools.length > 0) {
    // What the browser's `client_tools_manifest` frame registers.
    (
      runner as unknown as {
        clientToolsManifest: Record<string, Record<string, unknown>>;
      }
    ).clientToolsManifest = Object.fromEntries(
      clientTools.map((tool) => [String(tool.name), tool])
    );
  }
  await runner.handleCommand({
    command: "chat_message",
    data: {
      thread_id: threadId,
      content,
      provider: "mock",
      model: "m",
      ...extra
    }
  });
  // The turn reaches the provider after the command returns. A fixed sleep
  // lost that race on a cold first turn, which imports lazily loaded modules.
  await vi.waitFor(
    () => {
      if (captured.length === 0) throw new Error("the provider was not called yet");
    },
    { timeout: 10_000, interval: 20 }
  );
  await new Promise((r) => setTimeout(r, 200));
  await runner.disconnect();
  return captured;
}

/** The last user message — the tail every volatile block folds into. */
const lastUser = (messages: CapturedMessage[]): CapturedMessage => {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i];
  }
  throw new Error("no user message was sent");
};

const textOf = (message: CapturedMessage): string =>
  typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content
          .map((part) =>
            typeof part === "object" && part !== null && "text" in part
              ? String((part as { text: unknown }).text)
              : ""
          )
          .join("\n")
      : "";

async function makeSkill(name: string, description: string, body: string) {
  return Skill.create<Skill>({
    user_id: "1",
    name,
    description,
    content: body
  });
}

describe("chat prompt placement", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("sends product knowledge once on every turn without loading a skill", async () => {
    for (const input of ["What is a project?", "How do I reuse a character?"]) {
      const messages = await runTurn("t-product", input);
      const system = messages.filter((m) => m.role === "system").map(textOf).join("\n");
      expect(system.match(/# NodeTool product knowledge/g)).toHaveLength(1);
      expect(system).toContain("A project groups related work");
      expect(system).toContain("characters, locations, styles, and props");
    }
  });

  it("puts the shipped skill catalog in the system message and the user's skills in the tail", async () => {
    await makeSkill(
      "release-notes",
      "Use when writing release notes.",
      "Lead with what changed."
    );

    const messages = await runTurn("t-catalog", "Hello");

    const systemMessages = messages.filter((m) => m.role === "system");
    expect(systemMessages).toHaveLength(1);
    expect(messages[0].role).toBe("system");
    expect(textOf(messages[0])).toContain("## Skills");
    // A skill the user writes mid-thread must not change the system message.
    expect(textOf(messages[0])).not.toContain("release-notes");
    const tail = textOf(lastUser(messages));
    expect(tail).toContain("`/release-notes`: Use when writing release notes");
    // The catalog is the description, not the body — the body costs a
    // `load_skill` call or a `/name`.
    expect(tail).not.toContain("Lead with what changed.");
  });

  it("puts an invoked skill's body in the last user message, never in a system message", async () => {
    await makeSkill(
      "release-notes",
      "Use when writing release notes.",
      "Lead with what changed."
    );

    const messages = await runTurn("t-invoke", "/release-notes for v2");

    expect(messages.filter((m) => m.role === "system")).toHaveLength(1);
    expect(textOf(messages[0])).not.toContain("Lead with what changed.");

    const last = lastUser(messages);
    expect(textOf(last)).toContain("Lead with what changed.");
    // The user's own words survive the append.
    expect(textOf(last)).toContain("/release-notes for v2");
  });

  it("puts thread memory in the last user message, never in a system message", async () => {
    await Memory.create<Memory>({
      user_id: "1",
      thread_id: "t-memory",
      kind: "decision",
      title: "palette",
      content: "The user approved a teal palette."
    });

    const messages = await runTurn("t-memory", "What did we decide?");

    expect(messages.filter((m) => m.role === "system")).toHaveLength(1);
    expect(textOf(messages[0])).not.toContain("teal palette");

    expect(textOf(lastUser(messages))).toContain("teal palette");
  });

  it("names memories from other threads without pasting them in", async () => {
    await Memory.create<Memory>({
      user_id: "1",
      thread_id: "t-memory-here",
      kind: "fact",
      title: "",
      content: "Saved in this conversation."
    });
    await Memory.create<Memory>({
      user_id: "1",
      thread_id: "some-other-thread",
      kind: "decision",
      title: "",
      content: "Saved somewhere else entirely."
    });

    const messages = await runTurn("t-memory-here", "What do you know?");
    const tail = textOf(lastUser(messages));

    expect(tail).toContain("Saved in this conversation.");
    // The other thread's memory costs nothing until the agent searches for it.
    expect(tail).not.toContain("Saved somewhere else entirely.");
    expect(tail).toContain("1 more memory");
    expect(tail).toContain("memory_search");
  });

  it("keeps the system message byte-identical across turns while volatile context changes", async () => {
    await makeSkill(
      "release-notes",
      "Use when writing release notes.",
      "Lead with what changed."
    );

    const first = await runTurn("t-stable", "Hello");
    await Memory.create<Memory>({
      user_id: "1",
      thread_id: "t-stable",
      kind: "fact",
      title: "",
      content: "A memory saved between the two turns."
    });
    const second = await runTurn("t-stable", "/release-notes now");

    expect(textOf(second[0])).toBe(textOf(first[0]));
    // ...and the turn really did carry new volatile context.
    const last = lastUser(second);
    expect(textOf(last)).toContain("A memory saved between the two turns.");
    expect(textOf(last)).toContain("Lead with what changed.");
  });

  it("puts what the user is looking at in the last user message, not the system message", async () => {
    const turn = (selected: string) =>
      runTurn("t-ui", "Tidy this up", {
        ui_context: {
          focused: { type: "sketch", id: "sk-1", title: "Fox" },
          open: [{ type: "sketch", id: "sk-1", title: "Fox" }],
          selection: { layer_ids: [selected] },
          source: "sketch_assistant"
        },
        workflow_id: "wf-42"
      });
    const first = await turn("layer-1");
    const second = await turn("layer-2");

    // Focus and selection change between turns; the system message does not.
    expect(textOf(second[0])).toBe(textOf(first[0]));
    expect(textOf(first[0])).not.toContain("## What the user is looking at");
    expect(textOf(first[0])).not.toContain("sk-1");
    expect(textOf(first[0])).not.toContain("wf-42");

    const tail = textOf(lastUser(second));
    expect(tail).toContain("## What the user is looking at");
    expect(tail).toContain('image document "Fox" (id: sk-1)');
    expect(tail).toContain("layer: layer-2");
    expect(tail).toContain("wf-42");
    expect(tail).toContain("Tidy this up");
  });

  it("keeps the system message byte-identical when the focused document type changes", async () => {
    // Enough UI tools that the CodeAct catalog defers them, which is where
    // the focused type's tools used to be promoted into the system message.
    const uiTools = ["sketch", "timeline"].flatMap((type) =>
      Array.from({ length: 12 }, (_, i) => ({
        name: `ui_${type}_op${i}`,
        description: `Run ${type} operation ${i}.`,
        parameters: {
          type: "object",
          properties: { document_id: { type: "string" } }
        }
      }))
    );
    const turn = (type: "sketch" | "timeline") =>
      runTurn(
        "t-focus",
        "Tidy this up",
        {
          ui_context: {
            focused: { type, id: `${type}-1`, title: "Doc" },
            open: [{ type, id: `${type}-1`, title: "Doc" }]
          }
        },
        uiTools
      );
    const sketch = await turn("sketch");
    const timeline = await turn("timeline");

    expect(textOf(timeline[0])).toBe(textOf(sketch[0]));
    expect(textOf(sketch[0])).not.toContain("ui_sketch_op3");

    // Twelve tools with no recorded usage exceed the turn block's cap, so the
    // focused document's tools are listed by name (`rankFocusedTools`).
    expect(textOf(lastUser(sketch))).toContain("ui_sketch_op3");
    expect(textOf(lastUser(sketch))).not.toContain("ui_timeline_op3");
    expect(textOf(lastUser(timeline))).toContain("ui_timeline_op3");
  });

  it("keeps the system message byte-identical when the turn compacts", async () => {
    // The same invariant on the turn that *performs* the compaction: it
    // rebuilds the wire messages from a shortened history, and the string a
    // provider hashes its prefix cache on has to come out the same.
    const first = await runTurn("t-compacting", "Hello");

    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "1";
    process.env.NODETOOL_CHAT_COMPACTION_KEEP_TURNS = "1";
    try {
      const second = await runTurn("t-compacting", "Carry on");

      expect(textOf(second[0])).toBe(textOf(first[0]));
      expect(second.filter((m) => m.role === "system")).toHaveLength(1);
      expect(textOf(second[1])).toContain("[Conversation so far]");
      expect(textOf(second[1])).toContain("the user said hello");
      expect(textOf(lastUser(second))).toContain("Carry on");
    } finally {
      delete process.env.NODETOOL_CHAT_COMPACTION_TOKENS;
      delete process.env.NODETOOL_CHAT_COMPACTION_KEEP_TURNS;
    }
  });

  it("keeps the system message byte-identical across a compaction", async () => {
    // I-7: compaction cuts the conversation, never the cached prefix. The
    // summary is a `role: "user"` row, so the system message a provider hashes
    // its cache on is the same string before and after.
    const first = await runTurn("t-compacted", "Hello");

    await Message.create({
      thread_id: "t-compacted",
      user_id: "1",
      role: "user",
      execution_event_type: COMPACTION_EVENT_TYPE,
      content: compactionMessageContent("The user greeted us and asked for X.")
    });
    const second = await runTurn("t-compacted", "Carry on");

    expect(textOf(second[0])).toBe(textOf(first[0]));
    expect(second.filter((m) => m.role === "system")).toHaveLength(1);
    // The summary rides as ordinary conversation, after the system message.
    expect(second[1].role).toBe("user");
    expect(textOf(second[1])).toContain("[Conversation so far]");
  });
});
