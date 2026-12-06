/**
 * Model-controlled action timeouts, `edit_context` and the meter
 * (`codeact/context-control.ts`), and a CodeAct step that uses them through
 * the real provider loop and sandbox.
 */
import { describe, it, expect } from "vitest";
import {
  BaseProvider,
  type Message,
  type ProviderStreamItem
} from "@nodetool-ai/runtime";
import {
  ContextEditor,
  EDIT_CONTEXT_TOOL_NAME,
  MAX_ACTION_TIMEOUT_SECONDS,
  actionTimeoutMs,
  formatMeterLine
} from "../src/codeact/context-control.js";
import { EXECUTE_CODE_INPUT_SCHEMA } from "../src/codeact/execute-code-contract.js";
import { buildCodeActSystemPrompt } from "../src/codeact/prompt.js";
import { CodeActExecutor } from "../src/codeact/codeact-executor.js";
import type { Step, Task } from "../src/types.js";
import { createMockContext } from "./_helpers/mock-context.js";

class IdleProvider extends BaseProvider {
  readonly provider = "openai" as const;
  constructor() {
    super("openai" as never);
  }
  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    yield { type: "chunk", content: "", done: true };
  }
  async generateMessage(): Promise<never> {
    throw new Error("not used");
  }
}

describe("action timeouts", () => {
  it("uses the model's timeout, clamped, and falls back to the host's", () => {
    expect(actionTimeoutMs({ timeout_seconds: 90 }, 600_000)).toBe(90_000);
    expect(actionTimeoutMs({ timeout_seconds: "120" }, 600_000)).toBe(120_000);
    expect(actionTimeoutMs({ timeout_seconds: 0.2 }, 600_000)).toBe(1_000);
    expect(actionTimeoutMs({ timeout_seconds: 1e9 }, 600_000)).toBe(
      MAX_ACTION_TIMEOUT_SECONDS * 1_000
    );
    expect(actionTimeoutMs({}, 600_000)).toBe(600_000);
    expect(actionTimeoutMs({ timeout_seconds: 0 }, 5_000)).toBe(5_000);
  });

  it("lists timeout_seconds as required in the strict schema", () => {
    expect(EXECUTE_CODE_INPUT_SCHEMA.required).toContain("timeout_seconds");
    for (const key of EXECUTE_CODE_INPUT_SCHEMA.required) {
      expect(EXECUTE_CODE_INPUT_SCHEMA.properties).toHaveProperty(key);
    }
  });

  it("describes timeouts, edit_context and the meter in the existing prompt", () => {
    for (const variant of ["step", "chat"] as const) {
      const prompt = buildCodeActSystemPrompt({
        tools: [],
        variant,
        contextEditing: true
      });
      expect(prompt).toContain("# CodeAct Execution");
      expect(prompt).toContain("# Timeouts and context");
      expect(prompt).toContain("timeout_seconds");
      expect(prompt).toContain("edit_context");
    }
  });

  it("describes only timeouts to a host that offers no edit_context", () => {
    const prompt = buildCodeActSystemPrompt({ tools: [], variant: "chat" });
    expect(prompt).toContain("timeout_seconds");
    expect(prompt).not.toContain("edit_context");
    expect(prompt).not.toContain("meter");
  });
});

describe("formatMeterLine", () => {
  it("formats context, tokens, cost and time", () => {
    expect(
      formatMeterLine({
        callId: "call_7",
        turn: 7,
        contextTokens: 41_200,
        inputTokens: 312_000,
        cachedTokens: 280_000,
        outputTokens: 9_100,
        costUsd: 0.84,
        elapsedMs: 192_000
      })
    ).toBe(
      "[meter] call call_7 · turn 7 · context 41k · tokens 312k in (280k cached), 9.1k out · $0.8400 · 3m12s"
    );
  });
});

describe("ContextEditor", () => {
  const transcript = (): Message[] => [
    { role: "system", content: "sys" },
    { role: "user", content: "task" },
    {
      role: "assistant",
      content: null,
      toolCalls: [{ id: "a", name: "execute_code", args: {} }]
    },
    { role: "tool", toolCallId: "a", content: "A".repeat(500) },
    {
      role: "assistant",
      content: null,
      toolCalls: [
        { id: "b1", name: "execute_code", args: {} },
        { id: "b2", name: "execute_code", args: {} }
      ]
    },
    { role: "tool", toolCallId: "b1", content: "B1" },
    { role: "tool", toolCallId: "b2", content: "B2" },
    {
      role: "assistant",
      content: null,
      toolCalls: [{ id: "c", name: "execute_code", args: {} }]
    },
    { role: "tool", toolCallId: "c", content: "C" }
  ];

  it("stamps the meter on a tool result", () => {
    let now = 1_000;
    const editor = new ContextEditor({
      provider: new IdleProvider(),
      now: () => now
    });
    expect(editor.rewrite(transcript())).toBeUndefined();
    now += 5_000;
    const text = editor.stamp("C", "c");
    expect(text).toMatch(/^C\n\[meter\] call c · turn 1 · context \d+/);
    expect(text).toContain("· 5s");
    const blocks = editor.stamp([{ type: "text", text: "img" }], "d");
    expect(Array.isArray(blocks) && blocks).toHaveLength(2);
    const json = editor.stamp('{"ok":true}', "j");
    expect(JSON.parse(json)).toMatchObject({ ok: true });
    expect(JSON.parse(json).meter).toMatch(/^\[meter\] call j/);
    const pixels = [
      { type: "text" as const, text: "see image" },
      { type: "image" as const, image: { uri: "asset://x" } }
    ];
    expect(editor.stamp(pixels as never, "p")).toBe(pixels);
    const error = editor.stamp({ content: "boom", isError: true }, "e");
    expect(String((error as { content: string }).content)).toContain(
      "[meter] call e"
    );
  });

  it("leaves the transcript alone when no edit is queued", () => {
    const editor = new ContextEditor({ provider: new IdleProvider() });
    expect(editor.rewrite(transcript())).toBeUndefined();
  });

  it("removes and rewrites results by call id", () => {
    const editor = new ContextEditor({ provider: new IdleProvider() });
    expect(
      editor.queue({
        remove: ["a"],
        replace: [{ id: "b1", text: "short" }],
        summarize_through: "",
        summary: ""
      })
    ).toContain("queued");
    const out = editor.rewrite(transcript())!;
    expect(out).toHaveLength(9);
    expect(out[3].content).toBe("[result removed by edit_context]");
    expect(out[5].content).toBe("short");
  });

  it("summarizes through a whole round and keeps the task", () => {
    const editor = new ContextEditor({ provider: new IdleProvider() });
    editor.queue({
      remove: [],
      replace: [],
      summarize_through: "b1",
      summary: "a and b found 3 files"
    });
    const out = editor.rewrite(transcript())!;
    expect(out.map((m) => m.role)).toEqual([
      "system",
      "user",
      "user",
      "assistant",
      "tool"
    ]);
    expect(out[1].content).toBe("task");
    expect(String(out[2].content)).toContain("a and b found 3 files");
    // b2 answered the same assistant turn as b1, so it went with it.
    expect(out.some((m) => m.toolCallId === "b2")).toBe(false);
  });

  it("reports an unknown id instead of failing", () => {
    const editor = new ContextEditor({ provider: new IdleProvider() });
    editor.queue({
      remove: ["nope"],
      replace: [],
      summarize_through: "",
      summary: ""
    });
    const out = editor.rewrite(transcript())!;
    expect(String(out[out.length - 1].content)).toContain(
      "no result with call id nope"
    );
  });

  it("refuses a summarize without a summary", () => {
    const editor = new ContextEditor({ provider: new IdleProvider() });
    expect(
      editor.queue({
        remove: [],
        replace: [],
        summarize_through: "a",
        summary: ""
      })
    ).toContain("needs a non-empty summary");
  });
});

function makeStep(): { step: Step; task: Task } {
  const step: Step = {
    id: "step_1",
    instructions: "Compute the answer",
    completed: false,
    dependsOn: [],
    logs: []
  };
  return { step, task: { id: "task_1", title: "T", steps: [step] } };
}

describe("CodeActExecutor context control", () => {
  /** Acts, rewrites its own observation, then answers in prose. */
  class EditingProvider extends BaseProvider {
    readonly provider = "openai" as const;
    turns = 0;
    requests: Message[][] = [];
    toolNames: string[][] = [];
    constructor() {
      super("openai" as never);
    }
    async *generateMessages(args: {
      messages: Message[];
      tools?: Array<{ name: string }>;
    }): AsyncGenerator<ProviderStreamItem> {
      this.turns++;
      this.requests.push([...args.messages]);
      this.toolNames.push((args.tools ?? []).map((t) => t.name));
      if (this.turns === 1) {
        yield {
          id: "call_1",
          name: "execute_code",
          args: {
            title: "Big result",
            risk: "low",
            description: "",
            timeout_seconds: 30,
            code: 'return { big: "x".repeat(3000), answer: 42 };'
          }
        };
        return;
      }
      if (this.turns === 2) {
        yield {
          id: "call_2",
          name: EDIT_CONTEXT_TOOL_NAME,
          args: {
            remove: [],
            replace: [{ id: "call_1", text: "answer: 42" }],
            summarize_through: "",
            summary: ""
          }
        };
        return;
      }
      yield { type: "chunk", content: "The answer is 42.", done: true };
    }
    async generateMessage(): Promise<never> {
      throw new Error("not used");
    }
  }

  it("offers edit_context, applies the model's edit and meters each result", async () => {
    const { step, task } = makeStep();
    const provider = new EditingProvider();
    const executor = new CodeActExecutor({
      task,
      step,
      context: createMockContext() as never,
      provider,
      model: "gpt-4o-mini",
      tools: []
    });
    for await (const msg of executor.execute()) void msg;

    expect(provider.turns).toBe(3);
    expect(provider.toolNames[0]).toContain(EDIT_CONTEXT_TOOL_NAME);

    // Turn 2 sees the full observation with a meter line on it.
    const obs = provider.requests[1].find((m) => m.toolCallId === "call_1");
    expect(String(obs?.content)).toContain("x".repeat(100));
    expect(String(obs?.content)).toContain("[meter] call call_1 · turn 1");

    // Turn 3 sees the model's rewrite in its place, and the meter on the
    // edit_context result.
    const third = provider.requests[2];
    expect(third.find((m) => m.toolCallId === "call_1")?.content).toBe(
      "answer: 42"
    );
    expect(
      String(third.find((m) => m.toolCallId === "call_2")?.content)
    ).toContain("[meter] call call_2 · turn 2");
    expect(step.completed).toBe(true);
  });
});
