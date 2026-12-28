/**
 * Chat compaction: when a turn replaces the earlier part of its thread with a
 * summary, what that summary has to carry, and what it costs when it fails.
 *
 * Two triggers are pinned here. The proactive one measures the prompt it is
 * about to send; the reactive one answers the provider's own context-exceeded
 * signal and retries the turn exactly once. Both write one record, at the cut,
 * and the turn then runs against the shortened history.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  COMPACTION_EVENT_TYPE,
  initTestDb,
  isCompactionMessage,
  Message
} from "@nodetool-ai/models";
import {
  CONTEXT_WINDOW_FALLBACK,
  estimatePromptTokens,
  markContextExceeded,
  withEstimateMargin
} from "@nodetool-ai/runtime";
import {
  chooseCompactionCut,
  COMPACTION_SUMMARY_MAX_TOKENS,
  compactionPromptTokens,
  compactionThreshold,
  renderTranscriptForSummary
} from "../src/session/chat-compaction.js";
import {
  fakeProvider,
  makeChatTurnHarness,
  type FakeProviderShape,
  type GenerateLoopArgs
} from "./chat-turn-test-harness.js";

/** Seeded rows a second apart, so the cut has an unambiguous place to land. */
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

function chatTurn(
  threadId: string,
  content = "and then?"
): Record<string, unknown> {
  return { thread_id: threadId, content, provider: "mock", model: "m" };
}

/**
 * Twelve rows: four user turns, each answered by an assistant that called a
 * tool, and the tool result. The first two turns carry an `asset://` uri —
 * they are the ones a cut that keeps two user turns summarizes away.
 */
async function seedThread(threadId: string): Promise<void> {
  for (let turn = 1; turn <= 4; turn++) {
    const base = { thread_id: threadId, user_id: "1" };
    await Message.create({
      ...base,
      created_at: at(turn * 3),
      role: "user",
      content: `ask ${turn}`
    });
    await Message.create({
      ...base,
      created_at: at(turn * 3 + 1),
      role: "assistant",
      content: `answer ${turn}`,
      tool_calls: [{ id: `call-${turn}`, name: "generate_image", args: {} }]
    });
    await Message.create({
      ...base,
      created_at: at(turn * 3 + 2),
      role: "tool",
      tool_call_id: `call-${turn}`,
      content: `saved asset://img-${turn}.png`
    });
  }
}

/** Every `asset://` uri in a blob of text, in order. */
const assetUris = (text: string): string[] =>
  text.match(/asset:\/\/[A-Za-z0-9._~\-/]+/g) ?? [];

/**
 * Fail on the cause rather than the symptom when the system prompt has grown
 * into a compaction budget. A prompt at or above the threshold makes every turn
 * compact forever, so a suite asserting "and then it does not compact again"
 * has to know its budget still has room for one.
 */
function systemFitsWithRoom(
  attempt: Array<{ role: string; content: unknown }>,
  threshold: number
): void {
  const system = attempt.filter((m) => m.role === "system");
  expect(system.length, "the turn sent no system message").toBeGreaterThan(0);
  const tokens = estimatePromptTokens(system as never);
  expect(
    tokens,
    `the system prompt is ${tokens} tokens against a ${threshold}-token ` +
      "compaction budget: raise the budget in this test, or shrink the prompt"
  ).toBeLessThan(threshold / 2);
}

interface TurnRecord {
  /** What the provider's loop was handed, per attempt. */
  attempts: Array<GenerateLoopArgs["messages"]>;
  /** What the summarizer was handed, per call. */
  summarized: Array<Array<{ role: string; content: unknown }>>;
}

/**
 * Run one turn against a provider whose loop is scripted by `loop` and whose
 * summarizer echoes back every artifact reference it was shown — so an
 * assertion over the stored summary is an assertion about what reached it.
 */
async function runTurn(
  threadId: string,
  loop: (record: TurnRecord, args: GenerateLoopArgs) => void,
  providerExtras: FakeProviderShape = {}
): Promise<{ record: TurnRecord; errors: Array<Record<string, unknown>> }> {
  const record: TurnRecord = { attempts: [], summarized: [] };
  const harness = makeChatTurnHarness({
    session: {
      resolveProvider: async () =>
        fakeProvider({
          ...providerExtras,
          generateLoop: async function* (args: GenerateLoopArgs) {
            record.attempts.push(args.messages);
            loop(record, args);
            yield { type: "chunk", content: "ok", done: true };
          },
          generateMessageTraced: async (args) => {
            record.summarized.push(args.messages);
            const uris = assetUris(JSON.stringify(args.messages));
            return {
              role: "assistant",
              content: `Artifacts:\n${uris.map((u) => `- ${u}`).join("\n")}`
            };
          }
        })
    }
  });
  await harness.handler.handleChatMessage(chatTurn(threadId));
  return { record, errors: harness.session.messagesOfType("error") };
}

async function compactionRows(threadId: string): Promise<Message[]> {
  const [rows] = await Message.paginate(threadId, { limit: 100 });
  return rows.filter((m) => isCompactionMessage(m));
}

const textOf = (message: { content: unknown }): string =>
  typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content);

describe("chooseCompactionCut", () => {
  const rows = [
    { role: "user" },
    { role: "assistant" },
    { role: "user" },
    { role: "assistant" },
    { role: "tool" },
    { role: "user" }
  ];

  it("cuts at the Kth user message from the end", () => {
    const cut = chooseCompactionCut(rows, 2);
    expect(cut?.summarize).toHaveLength(2);
    expect(cut?.keep[0]).toEqual({ role: "user" });
    expect(cut?.keep).toHaveLength(4);
  });

  it("has nothing to summarize when every user turn is kept", () => {
    expect(chooseCompactionCut(rows, 3)).toBeNull();
    expect(chooseCompactionCut(rows, 9)).toBeNull();
    expect(chooseCompactionCut([{ role: "assistant" }], 1)).toBeNull();
  });

  it("does not compact a previous summary without advancing the cut", () => {
    expect(
      chooseCompactionCut(
        [
          { role: "user", execution_event_type: COMPACTION_EVENT_TYPE },
          { role: "user" },
          { role: "assistant" },
          { role: "user" }
        ],
        2
      )
    ).toBeNull();
  });

  it("selects a budgeted cut in a long thread without splitting a tool round", () => {
    const history = Array.from({ length: 20000 }, () => [
      { role: "user" },
      { role: "assistant" },
      { role: "tool" }
    ]).flat();
    let counted = 0;
    const cut = chooseCompactionCut(history, 20000, {
      maxTokens: 9,
      countTokens: () => {
        counted++;
        return 1;
      }
    });
    expect(cut?.keep).toEqual(history.slice(-9));
    expect(cut?.summarize).toHaveLength(history.length - 9);
    expect(counted).toBe(12);
  });
});

describe("renderTranscriptForSummary", () => {
  it("redacts a credential a tool call carried", () => {
    const rendered = renderTranscriptForSummary([
      { role: "user", content: "index the bucket" },
      {
        role: "assistant",
        content: "on it",
        toolCalls: [
          {
            id: "call-1",
            name: "http_request",
            args: { url: "https://example.com", api_key: "sk-live-secret" }
          }
        ]
      }
    ]);

    expect(rendered).toContain("index the bucket");
    expect(rendered).toContain("https://example.com");
    expect(rendered).not.toContain("sk-live-secret");
    expect(rendered).toContain("[redacted]");
  });
});

describe("chat compaction", () => {
  beforeEach(() => {
    initTestDb();
    process.env.NODETOOL_CHAT_COMPACTION_KEEP_TURNS = "2";
  });
  afterEach(() => {
    delete process.env.NODETOOL_CHAT_COMPACTION_TOKENS;
    delete process.env.NODETOOL_CHAT_COMPACTION_KEEP_TURNS;
  });

  it("compacts a thread over the threshold and keeps every artifact reference", async () => {
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "20";
    const threadId = "t-threshold";
    await seedThread(threadId);

    const { record } = await runTurn(threadId, () => {});

    // One summarizer call, one record — a turn compacts once or not at all.
    expect(record.summarized).toHaveLength(1);
    const rows = await compactionRows(threadId);
    expect(rows).toHaveLength(1);

    // Every reference the summarized region held survives into the record.
    // A paraphrased `asset://` uri names nothing, so this is the one thing the
    // summary is not allowed to lose.
    const summarizedText = JSON.stringify(record.summarized[0]);
    const summarizedUris = assetUris(summarizedText);
    // The tiny budget keeps only the current turn.
    expect(summarizedUris).toEqual([
      "asset://img-1.png",
      "asset://img-2.png",
      "asset://img-3.png",
      "asset://img-4.png"
    ]);
    const recorded = String(rows[0].content);
    for (const uri of summarizedUris) expect(recorded).toContain(uri);

    // The turn runs against the summary and the current user message.
    expect(record.attempts).toHaveLength(1);
    const sent = record.attempts[0];
    expect(sent[0].role).toBe("system");
    expect(sent[1].role).toBe("user");
    expect(textOf(sent[1])).toContain("[Conversation so far]");
    const flat = sent.map(textOf).join("\n");
    expect(flat).toContain("and then?");
    expect(flat).not.toContain("ask 4");
    expect(flat).not.toContain("ask 1");
    expect(flat).not.toContain("answer 3");
  });

  it("places the record so the rows after it start on a user turn", async () => {
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "20";
    const threadId = "t-boundary";
    await seedThread(threadId);

    await runTurn(threadId, () => {});

    // Nothing downstream repairs a `tool_result` whose `tool_use` was cut
    // away — `repairOrphanedToolCalls` patches the opposite defect — so where
    // the record lands is the invariant, not a hint.
    const [rows] = await Message.paginate(threadId, { limit: 100 });
    const marker = rows.findIndex((m) => isCompactionMessage(m));
    expect(marker).toBeGreaterThan(0);
    expect(rows[marker + 1].role).toBe("user");
    const answered = new Set<string>();
    for (const row of rows.slice(marker)) {
      for (const call of (row.tool_calls ?? []) as Array<{ id: string }>) {
        answered.add(call.id);
      }
    }
    const dangling = rows
      .slice(marker)
      .filter((m) => m.role === "tool" && m.tool_call_id)
      .map((m) => m.tool_call_id as string)
      .filter((id) => !answered.has(id));
    expect(dangling).toEqual([]);
  });

  /**
   * The budget is the shipped default, not a small stand-in, because what a
   * compaction may keep is `threshold * 0.75` minus the summary cap minus the
   * system prompt — so a threshold under the system prompt leaves a negative
   * keep budget, and the second turn then compacts again however little history
   * survived the first. This ran at 20000 against a system prompt of 19670 and
   * passed on a 285-token margin, until the prompt grew past it.
   *
   * `systemFitsWithRoom` below is what makes that visible: it fails naming the
   * prompt rather than leaving a downstream assertion to fail for a reason that
   * is nowhere in its message.
   */
  it("removes oversized recent turns so the next turn does not compact again", async () => {
    const threshold = compactionThreshold(
      { thresholdTokens: null },
      CONTEXT_WINDOW_FALLBACK
    );
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = String(threshold);
    const threadId = "t-large-recent-turn";
    await seedThread(threadId);
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      created_at: at(20),
      role: "assistant",
      content: "large observation ".repeat(75000)
    });

    const first = await runTurn(threadId, () => {});
    expect(first.record.summarized).toHaveLength(1);
    expect(first.record.attempts[0].map(textOf).join("\n")).not.toContain(
      "large observation"
    );
    const second = await runTurn(threadId, () => {});
    systemFitsWithRoom(second.record.attempts[0], threshold);
    expect(second.record.summarized).toHaveLength(0);
    expect(await compactionRows(threadId)).toHaveLength(1);
  });

  it("does not summarize the same prefix again after proactive compaction", async () => {
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "20";
    const threadId = "t-proactive-overflow";
    await seedThread(threadId);
    const { record, errors } = await runTurn(threadId, () => {
      throw markContextExceeded(new Error("prompt is too long"), "mock");
    });
    expect(record.summarized).toHaveLength(1);
    expect(record.attempts).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it("leaves the thread uncompacted when the summarizer fails", async () => {
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "20";
    const threadId = "t-summary-fails";
    await seedThread(threadId);

    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateLoop: async function* (args: GenerateLoopArgs) {
              sent = args.messages;
              yield { type: "chunk", content: "ok", done: true };
            },
            generateMessageTraced: async () => {
              throw new Error("summarizer is down");
            }
          })
      }
    });
    let sent: GenerateLoopArgs["messages"] = [];
    await harness.handler.handleChatMessage(chatTurn(threadId));

    // Fail open on the summary: the alternative is a turn that cannot run.
    expect(await compactionRows(threadId)).toHaveLength(0);
    expect(sent.map(textOf).join("\n")).toContain("ask 1");
    const warning = harness.session
      .messagesOfType("log_update")
      .find((m) => m.severity === "warning");
    expect(String(warning?.content)).toContain("summarizer is down");
    expect(harness.session.messagesOfType("error")).toHaveLength(0);
  });

  it("does not measure a provider that holds the transcript itself", async () => {
    process.env.NODETOOL_CHAT_COMPACTION_TOKENS = "20";
    const threadId = "t-session";
    await seedThread(threadId);
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      created_at: at(60),
      role: "assistant",
      content: "answer 5",
      provider: "mock",
      model: "m",
      provider_session: {
        providerId: "mock",
        model: "m",
        token: "resume-token",
        systemHash: "h1",
        checkpoint: 12
      }
    });

    const { record } = await runTurn(threadId, () => {});

    // It is sent only the turns since its session token, so the estimate would
    // describe a fraction of its prompt. It gets the reactive trigger alone.
    expect(record.summarized).toHaveLength(0);
    expect(await compactionRows(threadId)).toHaveLength(0);
  });

  it("compacts once and retries the turn when the provider says the prompt does not fit", async () => {
    const threadId = "t-overflow-once";
    await seedThread(threadId);

    const { record, errors } = await runTurn(threadId, (r) => {
      if (r.attempts.length === 1) {
        throw markContextExceeded(new Error("prompt is too long"), "mock");
      }
    });

    expect(record.summarized).toHaveLength(1);
    expect(await compactionRows(threadId)).toHaveLength(1);
    // Exactly two passes: the one that overflowed, and the one that ran
    // against the summary.
    expect(record.attempts).toHaveLength(2);
    expect(textOf(record.attempts[1][1])).toContain("[Conversation so far]");
    expect(errors).toHaveLength(0);
  });

  it("surfaces the error when the shortened history does not fit either", async () => {
    const threadId = "t-overflow-twice";
    await seedThread(threadId);

    const { record, errors } = await runTurn(threadId, () => {
      throw markContextExceeded(new Error("prompt is too long"), "mock");
    });

    // The second overflow is an error the user can see, not a second
    // compaction: the summary did not fit either, and summarizing again would
    // buy another call to learn the same thing.
    expect(record.attempts).toHaveLength(2);
    expect(record.summarized).toHaveLength(1);
    expect(await compactionRows(threadId)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    const expectedError =
      "The mock/m request is too large for the model context window. Shorten the conversation or remove some attachments and try again.";
    expect(errors[0].message).toBe(expectedError);

    const [rows] = await Message.paginate(threadId, { limit: 100 });
    const assistantError = rows.find(
      (row) =>
        row.role === "assistant" &&
        String(row.content).startsWith("I encountered an error:")
    );
    expect(assistantError?.content).toBe(
      `I encountered an error: ${expectedError}`
    );
  });

  it("does not compact a thread under the threshold", async () => {
    const threadId = "t-under";
    await seedThread(threadId);

    const { record } = await runTurn(threadId, () => {});

    expect(record.summarized).toHaveLength(0);
    expect(await compactionRows(threadId)).toHaveLength(0);
    expect(record.attempts[0].map(textOf).join("\n")).toContain("ask 1");
  });

  it("sets the threshold at 90% of the context window the provider reports", async () => {
    const threadId = "t-window";
    await seedThread(threadId);
    const big = "large observation ".repeat(75000);
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      created_at: at(20),
      role: "assistant",
      content: big
    });
    const size = estimatePromptTokens([{ role: "assistant", content: big }]);

    // A window with room to spare: the same thread runs uncompacted.
    const roomy = await runTurn(threadId, () => {}, {
      getContextWindow: async () => size * 3
    });
    expect(roomy.record.summarized).toHaveLength(0);
    expect(await compactionRows(threadId)).toHaveLength(0);

    // A window the thread fills past 90% of: it compacts before the call.
    const tight = await runTurn(threadId, () => {}, {
      getContextWindow: async () => size
    });
    expect(tight.record.summarized).toHaveLength(1);
    expect(await compactionRows(threadId)).toHaveLength(1);
  });

  it("measures the next turn by the size the provider reported for the last call", async () => {
    const threadId = "t-measured";
    await seedThread(threadId);
    const record: TurnRecord = { attempts: [], summarized: [] };
    const provider = fakeProvider({
      // What the provider billed: far more than the local estimate of this
      // short thread, as with a large tool catalog the estimate cannot see.
      lastCallTokens: 950_000,
      getContextWindow: async () => 1_000_000,
      generateLoop: async function* (args: GenerateLoopArgs) {
        record.attempts.push(args.messages);
        yield { type: "chunk", content: "ok", done: true };
      },
      generateMessageTraced: async (args) => {
        record.summarized.push(args.messages);
        return { role: "assistant", content: "Goals: keep going" };
      }
    });
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => provider }
    });

    await harness.handler.handleChatMessage(chatTurn(threadId));
    expect(record.summarized).toHaveLength(0);

    await harness.handler.handleChatMessage(chatTurn(threadId));
    expect(record.summarized).toHaveLength(1);
    expect(await compactionRows(threadId)).toHaveLength(1);
  });
});

describe("compaction on request", () => {
  beforeEach(() => {
    initTestDb();
  });

  /** Run `/compact` against a provider whose summarizer is `summarize`. */
  async function compactOnRequest(
    threadId: string,
    summarize: FakeProviderShape["generateMessageTraced"]
  ) {
    let loops = 0;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateLoop: async function* () {
              loops++;
              yield { type: "chunk", content: "ok", done: true };
            },
            generateMessageTraced: summarize
          })
      }
    });
    await harness.handler.handleChatMessage({
      ...chatTurn(threadId, ""),
      compact: true
    });
    return { session: harness.session, loops };
  }

  it("summarizes the whole thread, saves no prompt and answers nothing", async () => {
    const threadId = "t-manual";
    await seedThread(threadId);
    const summarized: unknown[] = [];

    const { session, loops } = await compactOnRequest(threadId, async (args) => {
      summarized.push(args.messages);
      return { role: "assistant", content: "Summary: asset://img-4.png" };
    });

    expect(loops).toBe(0);
    const transcript = JSON.stringify(summarized);
    expect(transcript).toContain("ask 1");
    expect(transcript).toContain("ask 4");
    const [rows] = await Message.paginate(threadId, { limit: 100 });
    // Twelve seeded rows plus the record: the request itself is not stored.
    expect(rows).toHaveLength(13);
    const record = rows[rows.length - 1];
    expect(isCompactionMessage(record)).toBe(true);
    expect(String(record.content)).toContain("asset://img-4.png");
    expect(session.messagesOfType("generation_stopped")).toHaveLength(1);
    expect(session.messagesOfType("error")).toHaveLength(0);
    const announced = session
      .messagesOfType("message")
      .find((m) => m.execution_event_type === COMPACTION_EVENT_TYPE);
    expect(announced?.content).toBe(record.content);
  });

  it("refuses a thread with nothing since the last compaction", async () => {
    const threadId = "t-manual-empty";
    await Message.create({
      thread_id: threadId,
      user_id: "1",
      role: "user",
      execution_event_type: COMPACTION_EVENT_TYPE,
      content: "[Conversation so far]\n- earlier"
    });

    const { session } = await compactOnRequest(threadId, async () => {
      throw new Error("must not summarize");
    });

    expect(session.messagesOfType("error")[0]?.message).toBe(
      "There is nothing to compact yet."
    );
    expect(await compactionRows(threadId)).toHaveLength(1);
  });

  it("reports a failed summary and leaves the thread as it was", async () => {
    const threadId = "t-manual-fails";
    await seedThread(threadId);

    const { session } = await compactOnRequest(threadId, async () => {
      throw new Error("summarizer is down");
    });

    expect(String(session.messagesOfType("error")[0]?.message)).toContain(
      "summarizer is down"
    );
    expect(session.messagesOfType("generation_stopped")).toHaveLength(0);
    expect(await compactionRows(threadId)).toHaveLength(0);
  });

  it("drops a superseded manual compaction so newer messages stay in model context", async () => {
    const threadId = "t-manual-superseded";
    await seedThread(threadId);
    let releaseSummary!: () => void;
    const summaryGate = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    const sentPrompts: Array<GenerateLoopArgs["messages"]> = [];

    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateLoop: async function* (args: GenerateLoopArgs) {
              sentPrompts.push(args.messages);
              yield { type: "chunk", content: "reply", done: true };
            },
            generateMessageTraced: async () => {
              // Ignore abort signal to simulate a provider returning late.
              await summaryGate;
              return { role: "assistant", content: "Stale summary" };
            }
          })
      }
    });

    const compactTurn = harness.handler.beginTurn();
    const compactPromise = harness.handler.handleChatMessage(
      { ...chatTurn(threadId, ""), compact: true },
      compactTurn.seq,
      compactTurn.signal
    );

    // Wait for compaction to enter the summarizer, then supersede with a real turn.
    await new Promise((r) => setTimeout(r, 15));
    const newerTurn = harness.handler.beginTurn();
    await harness.handler.handleChatMessage(
      chatTurn(threadId, "critical follow-up message"),
      newerTurn.seq,
      newerTurn.signal
    );

    // Let the superseded summarizer resolve after the newer message is saved.
    releaseSummary();
    await compactPromise;

    // No stale compaction record was written.
    expect(await compactionRows(threadId)).toHaveLength(0);

    // A subsequent turn still sees the newer user message in provider context.
    const nextTurn = harness.handler.beginTurn();
    await harness.handler.handleChatMessage(
      chatTurn(threadId, "what did I just ask?"),
      nextTurn.seq,
      nextTurn.signal
    );
    const lastPrompt = sentPrompts[sentPrompts.length - 1].map(textOf).join("\n");
    expect(lastPrompt).toContain("critical follow-up message");
  });

  it("places manual compaction at its historical boundary when a newer message arrives concurrently", async () => {
    const threadId = "t-manual-concurrent";
    await seedThread(threadId);
    const sentPrompts: Array<GenerateLoopArgs["messages"]> = [];

    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateLoop: async function* (args: GenerateLoopArgs) {
              sentPrompts.push(args.messages);
              yield { type: "chunk", content: "reply", done: true };
            },
            generateMessageTraced: async () => {
              // Another message is persisted to the thread while summarizing.
              await Message.create({
                thread_id: threadId,
                user_id: "1",
                created_at: at(100),
                role: "user",
                content: "concurrently persisted user message"
              });
              return { role: "assistant", content: "Summary of asks 1-4" };
            }
          })
      }
    });

    await harness.handler.handleChatMessage({
      ...chatTurn(threadId, ""),
      compact: true
    });

    // The compaction record is persisted before the concurrent user message.
    expect(await compactionRows(threadId)).toHaveLength(1);
    await harness.handler.handleChatMessage(chatTurn(threadId, "next turn"));
    const prompt = sentPrompts[sentPrompts.length - 1].map(textOf).join("\n");
    expect(prompt).toContain("Summary of asks 1-4");
    expect(prompt).toContain("concurrently persisted user message");
    expect(prompt).not.toContain("ask 1");
  });

  it("ASTRA-R2-PKG-15: preserves a message inserted between latest-history validation and compaction insertion", async () => {
    const threadId = "t-manual-post-validation-race";
    await seedThread(threadId);
    const sentPrompts: Array<GenerateLoopArgs["messages"]> = [];

    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            generateLoop: async function* (args: GenerateLoopArgs) {
              sentPrompts.push(args.messages);
              yield { type: "chunk", content: "reply", done: true };
            },
            generateMessageTraced: async () => ({
              role: "assistant",
              content: "Summary of asks 1-4"
            })
          })
      }
    });

    // Inject a concurrent user message right AFTER boundary validation saw no
    // newer messages (so createdAt is left undefined) and right BEFORE
    // createCompactionRecord persists the compaction row with a later timestamp.
    const store = (harness.handler as unknown as {
      store: { createCompactionRecord: (...args: unknown[]) => Promise<unknown> };
    }).store;
    const origCreateCompaction = store.createCompactionRecord.bind(store);
    store.createCompactionRecord = async (args: Record<string, unknown>) => {
      await Message.create({
        thread_id: threadId,
        user_id: "1",
        created_at: new Date(Date.now() - 500).toISOString(),
        role: "user",
        content: "message inserted right before compaction write"
      });
      return origCreateCompaction({
        ...args,
        createdAt: new Date(Date.now() + 500).toISOString()
      });
    };

    await harness.handler.handleChatMessage({
      ...chatTurn(threadId, ""),
      compact: true
    });

    expect(await compactionRows(threadId)).toHaveLength(1);
    await harness.handler.handleChatMessage(chatTurn(threadId, "follow-up turn"));
    const prompt = sentPrompts[sentPrompts.length - 1].map(textOf).join("\n");
    expect(prompt).toContain("Summary of asks 1-4");
    expect(prompt).toContain("message inserted right before compaction write");
    expect(prompt).not.toContain("ask 1");
  });
});

describe("compactionThreshold", () => {
  it("is 90% of the window", () => {
    expect(compactionThreshold({ thresholdTokens: null }, 200_000)).toBe(
      180_000
    );
    expect(compactionThreshold({ thresholdTokens: null }, 1_000_000)).toBe(
      900_000
    );
  });

  it("leaves room for the summarizer call on a small window", () => {
    const window = 32_000;
    const threshold = compactionThreshold({ thresholdTokens: null }, window);
    expect(threshold).toBeLessThan(window * 0.9);
    expect(window - threshold).toBeGreaterThan(COMPACTION_SUMMARY_MAX_TOKENS);
  });

  it("uses an explicit setting over the window", () => {
    expect(compactionThreshold({ thresholdTokens: 50_000 }, 1_000_000)).toBe(
      50_000
    );
  });
});

describe("compactionPromptTokens", () => {
  const history = [
    { role: "user", content: "x".repeat(4_000) },
    { role: "assistant", content: "y".repeat(4_000) },
    { role: "user", content: "z".repeat(400) }
  ] as const;

  it("prefers the vendor-reported count and estimates only the newer messages", () => {
    const newer = estimatePromptTokens([history[2]] as never);
    expect(compactionPromptTokens(history as never, 5_000)).toBe(
      5_000 + withEstimateMargin(newer)
    );
  });

  it("ignores a measurement when no assistant reply is left in the thread", () => {
    const prompt = [history[0]];
    expect(compactionPromptTokens(prompt as never, 95_000)).toBe(
      withEstimateMargin(estimatePromptTokens(prompt as never))
    );
  });

  it("never counts less than the estimate of the whole thread", () => {
    // An unmeasured reply after the measured call, such as an aborted turn.
    const large = [
      { role: "user", content: "x".repeat(400_000) },
      { role: "assistant", content: "partial" },
      { role: "user", content: "continue" }
    ];
    expect(compactionPromptTokens(large as never, 2_000)).toBeGreaterThanOrEqual(
      estimatePromptTokens(large as never)
    );
  });

  it("estimates the whole thread with the margin when nothing was reported", () => {
    const all = estimatePromptTokens(history as never);
    expect(compactionPromptTokens(history as never, null)).toBe(
      withEstimateMargin(all)
    );
  });

  it("reaches the threshold 10% earlier than the bare estimate", () => {
    const all = estimatePromptTokens(history as never);
    const threshold = Math.ceil(all * 1.05);
    expect(all).toBeLessThan(threshold);
    expect(compactionPromptTokens(history as never, null)).toBeGreaterThanOrEqual(
      threshold
    );
    expect(compactionPromptTokens(history as never, null)).toBeLessThan(
      Math.ceil(all * 1.11)
    );
  });
});
