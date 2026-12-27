import { describe, it, expect, vi } from "vitest";
import {
  processChat,
  runTool,
  defaultSerializer
} from "../src/message-processor.js";
import { BaseProvider } from "@nodetool-ai/runtime";
import type {
  Message,
  ToolCall,
  ProviderStreamItem,
  ProviderTool
} from "@nodetool-ai/runtime";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { Chunk } from "@nodetool-ai/protocol";
import { Tool } from "@nodetool-ai/agents";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Mock Tool
// ---------------------------------------------------------------------------

class EchoTool extends Tool {
  readonly name = "echo";
  readonly description = "Echoes back the input";
  readonly inputSchema = {
    type: "object",
    properties: { text: { type: "string" } }
  };

  async process(
    _context: ProcessingContext,
    params: Record<string, unknown>
  ): Promise<unknown> {
    return { echoed: params.text };
  }
}

class AddTool extends Tool {
  readonly name = "add";
  readonly description = "Adds two numbers";
  readonly inputSchema = {
    type: "object",
    properties: { a: { type: "number" }, b: { type: "number" } }
  };

  async process(
    _context: ProcessingContext,
    params: Record<string, unknown>
  ): Promise<unknown> {
    return { sum: (params.a as number) + (params.b as number) };
  }
}

// ---------------------------------------------------------------------------
// Mock Provider
// ---------------------------------------------------------------------------

function createMockProvider(sequences: ProviderStreamItem[][]) {
  let callIndex = 0;
  return {
    provider: "mock",
    hasToolSupport: async () => true,
    generateMessages: async function* (_args: {
      messages: Message[];
      model: string;
      tools?: ProviderTool[];
    }): AsyncGenerator<ProviderStreamItem> {
      const seq = sequences[callIndex] ?? [];
      callIndex++;
      for (const item of seq) {
        yield item;
      }
    },
    async *generateMessagesTraced(...args: any[]) {
      yield* (this as any).generateMessages(...args);
    },
    // Exercise the real default agent loop against the scripted turns.
    generateLoop: BaseProvider.prototype.generateLoop,
    async generateMessageTraced(...args: any[]) {
      return (this as any).generateMessage(...args);
    },
    generateMessage: vi.fn(),
    getAvailableLanguageModels: vi.fn().mockResolvedValue([]),
    getAvailableImageModels: vi.fn().mockResolvedValue([]),
    getAvailableVideoModels: vi.fn().mockResolvedValue([]),
    getAvailableTTSModels: vi.fn().mockResolvedValue([]),
    getAvailableASRModels: vi.fn().mockResolvedValue([]),
    getAvailableEmbeddingModels: vi.fn().mockResolvedValue([]),
    getContainerEnv: () => ({}),
    textToImage: vi.fn(),
    imageToImage: vi.fn(),
    textToSpeech: vi.fn(),
    automaticSpeechRecognition: vi.fn(),
    textToVideo: vi.fn(),
    imageToVideo: vi.fn(),
    generateEmbedding: vi.fn(),
    isContextLengthError: () => false
  } as any;
}

function createMockContext(): ProcessingContext {
  const variables: Record<string, unknown> = {};
  return {
    get: (key: string) => variables[key],
    set: (key: string, value: unknown) => {
      variables[key] = value;
    }
  } as any;
}

function chunk(content: string): Chunk {
  return { type: "chunk", content, done: false };
}

function thinkingChunk(content: string): Chunk {
  return { type: "chunk", content, done: false, thinking: true };
}

function toolCall(
  id: string,
  name: string,
  args: Record<string, unknown>
): ToolCall {
  return { id, name, args };
}

// ---------------------------------------------------------------------------
// defaultSerializer tests
// ---------------------------------------------------------------------------

describe("defaultSerializer", () => {
  it("calls toJSON on objects that have it", () => {
    const value = { toJSON: () => ({ serialized: true }) };
    expect(defaultSerializer("key", value)).toEqual({ serialized: true });
  });

  it("returns primitive values unchanged", () => {
    expect(defaultSerializer("key", 42)).toBe(42);
    expect(defaultSerializer("key", "hello")).toBe("hello");
    expect(defaultSerializer("key", null)).toBeNull();
  });

  it("returns objects without toJSON unchanged", () => {
    const obj = { a: 1 };
    expect(defaultSerializer("key", obj)).toBe(obj);
  });

  it("returns objects with a non-function toJSON property unchanged", () => {
    const withBool = { toJSON: true, a: 1 };
    const withString = { toJSON: "literal", a: 2 };
    const withNull = { toJSON: null, a: 3 };

    expect(defaultSerializer("key", withBool)).toBe(withBool);
    expect(defaultSerializer("key", withString)).toBe(withString);
    expect(defaultSerializer("key", withNull)).toBe(withNull);
    expect(JSON.parse(JSON.stringify(withString, defaultSerializer))).toEqual(
      withString
    );
  });
});

// ---------------------------------------------------------------------------
// runTool tests
// ---------------------------------------------------------------------------

describe("runTool", () => {
  it("finds and executes a tool, returning the result", async () => {
    const ctx = createMockContext();
    const tools = [new EchoTool()];
    const tc: ToolCall = { id: "tc1", name: "echo", args: { text: "hello" } };

    const result = await runTool(ctx, tc, tools);

    expect(result.id).toBe("tc1");
    expect(result.name).toBe("echo");
    expect(result.args).toEqual({ text: "hello" });
    expect((result as any).result).toEqual({ echoed: "hello" });
  });

  it("throws when the tool is not found", async () => {
    const ctx = createMockContext();
    const tools = [new EchoTool()];
    const tc: ToolCall = { id: "tc2", name: "nonexistent", args: {} };

    await expect(runTool(ctx, tc, tools)).rejects.toThrow(
      'Tool "nonexistent" not found'
    );
  });

  it("injects _tool_call_id when the tool opts into needsToolCallId", async () => {
    let seenParams: Record<string, unknown> | undefined;
    class SubtaskTool extends Tool {
      readonly name = "subtask";
      readonly description = "Needs the tool call id";
      override readonly needsToolCallId = true;
      async process(
        _context: ProcessingContext,
        params: Record<string, unknown>
      ): Promise<unknown> {
        seenParams = params;
        return { ok: true };
      }
    }

    const ctx = createMockContext();
    const tc: ToolCall = {
      id: "tc-subtask-1",
      name: "subtask",
      args: { prompt: "go", _message: "Running subtask" }
    };

    const executed = await runTool(ctx, tc, [new SubtaskTool()]);

    expect(executed.result).toEqual({ ok: true });
    expect(seenParams).toEqual({
      prompt: "go",
      _tool_call_id: "tc-subtask-1"
    });
  });

  it("validates and coerces arguments via Tool.executeTool when a Zod schema is defined", async () => {
    const processSpy = vi.fn(
      async (_context: ProcessingContext, params: Record<string, unknown>) => ({
        doubled: (params.count as number) * 2
      })
    );
    class SchemaTool extends Tool {
      readonly name = "double";
      readonly description = "Doubles a count";
      private readonly _schema = z.object({ count: z.number() });
      override get schema() {
        return this._schema;
      }
      process = processSpy;
    }

    const ctx = createMockContext();
    const tool = new SchemaTool();

    const invalid = await runTool(
      ctx,
      { id: "tc-bad", name: "double", args: { count: "not-a-number" } },
      [tool]
    );
    expect(invalid.result).toMatchObject({ error: "invalid_tool_arguments" });
    expect(processSpy).not.toHaveBeenCalled();

    const valid = await runTool(
      ctx,
      { id: "tc-ok", name: "double", args: { count: "7" } },
      [tool]
    );
    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith(ctx, { count: 7 });
    expect(valid.result).toEqual({ doubled: 14 });
  });
});

// ---------------------------------------------------------------------------
// processChat tests
// ---------------------------------------------------------------------------

describe("processChat", () => {
  it("returns assembled assistant message for a simple text response", async () => {
    const provider = createMockProvider([[chunk("Hello "), chunk("world!")]]);

    const messages: Message[] = [];
    const result = await processChat({
      userInput: "Hi",
      messages,
      model: "test-model",
      provider,
      context: createMockContext()
    });

    // Should have user message + assistant message
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ role: "user", content: "Hi" });
    expect(result[1]).toEqual({ role: "assistant", content: "Hello world!" });
  });

  it("executes a tool call and feeds result back for final response", async () => {
    const provider = createMockProvider([
      // First round: tool call
      [toolCall("tc1", "echo", { text: "ping" })],
      // Second round: final text after tool result
      [chunk("Got it: pong")]
    ]);

    const messages: Message[] = [];
    const result = await processChat({
      userInput: "Echo ping",
      messages,
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new EchoTool()]
    });

    // user, assistant (tool_calls), tool (result), assistant (final text)
    expect(result.some((m) => m.role === "tool")).toBe(true);
    const toolMsg = result.find((m) => m.role === "tool");
    expect(toolMsg?.toolCallId).toBe("tc1");
    expect(JSON.parse(toolMsg!.content as string)).toEqual({ echoed: "ping" });

    const lastMsg = result[result.length - 1];
    expect(lastMsg.role).toBe("assistant");
    expect(lastMsg.content).toBe("Got it: pong");
  });

  it("invokes onChunk, onToolCall, and onToolResult callbacks", async () => {
    const onChunk = vi.fn();
    const onToolCall = vi.fn();
    const onToolResult = vi.fn();

    const provider = createMockProvider([
      [chunk("Thinking..."), toolCall("tc1", "echo", { text: "x" })],
      [chunk("Done")]
    ]);

    await processChat({
      userInput: "test",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new EchoTool()],
      callbacks: { onChunk, onToolCall, onToolResult }
    });

    expect(onChunk).toHaveBeenCalledWith("Thinking...");
    expect(onChunk).toHaveBeenCalledWith("Done");
    expect(onToolCall).toHaveBeenCalledTimes(1);
    expect(onToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tc1", name: "echo" })
    );
    expect(onToolResult).toHaveBeenCalledTimes(1);
    expect(onToolResult).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tc1" }),
      { echoed: "x" }
    );
  });

  it("reports a throwing tool through onToolResult as an error", async () => {
    class FailTool extends Tool {
      readonly name = "fail";
      readonly description = "Always throws";
      readonly inputSchema = { type: "object", properties: {} };
      async process(): Promise<unknown> {
        throw new Error("disk is gone");
      }
    }
    const onToolResult = vi.fn();
    const provider = createMockProvider([
      [toolCall("tc1", "fail", {})],
      [chunk("Sorry")]
    ]);

    const result = await processChat({
      userInput: "test",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new FailTool()],
      callbacks: { onToolResult }
    });

    expect(onToolResult).toHaveBeenCalledTimes(1);
    expect(onToolResult).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tc1", name: "fail" }),
      { error: 'Error executing tool "fail": disk is gone' }
    );
    const toolMsg = result.find((m) => m.role === "tool");
    expect(String(toolMsg?.content)).toContain("disk is gone");
    expect(result.at(-1)?.content).toBe("Sorry");
  });

  it("handles multiple tool calls in sequence across rounds", async () => {
    const provider = createMockProvider([
      // First round: two tool calls
      [
        toolCall("tc1", "echo", { text: "a" }),
        toolCall("tc2", "add", { a: 1, b: 2 })
      ],
      // Second round: final text
      [chunk("All done")]
    ]);

    const messages: Message[] = [];
    const result = await processChat({
      userInput: "Do both",
      messages,
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new EchoTool(), new AddTool()]
    });

    const toolMsgs = result.filter((m) => m.role === "tool");
    expect(toolMsgs).toHaveLength(2);

    const echoResult = JSON.parse(toolMsgs[0].content as string);
    expect(echoResult).toEqual({ echoed: "a" });

    const addResult = JSON.parse(toolMsgs[1].content as string);
    expect(addResult).toEqual({ sum: 3 });

    const lastMsg = result[result.length - 1];
    expect(lastMsg.role).toBe("assistant");
    expect(lastMsg.content).toBe("All done");
  });

  it("caps oversized tool results so message content can't exceed provider limits", async () => {
    // A tool that returns a multi-megabyte string — e.g. a broad grep over a
    // large repo. Unbounded, this becomes a single message-content string that
    // the provider rejects ("string too long"). It must be truncated.
    class FloodTool extends Tool {
      readonly name = "flood";
      readonly description = "Returns a huge string";
      readonly inputSchema = { type: "object", properties: {} };
      async process(): Promise<unknown> {
        return "Z".repeat(30_000_000);
      }
    }

    const provider = createMockProvider([
      [toolCall("tc1", "flood", {})],
      [chunk("done")]
    ]);

    const result = await processChat({
      userInput: "flood me",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new FloodTool()]
    });

    const toolMsg = result.find((m) => m.role === "tool");
    expect(toolMsg).toBeDefined();
    const content = toolMsg!.content as string;
    // Bounded well under the original 30 MB and under provider string limits.
    expect(content.length).toBeLessThan(100_000);
    expect(content).toContain("truncated");
  });

  it("handles chunks with null/undefined content", async () => {
    const provider = createMockProvider([
      [
        { type: "chunk", content: undefined, done: false } as unknown as Chunk,
        chunk("hello")
      ]
    ]);

    const result = await processChat({
      userInput: "Hi",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext()
    });

    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({ role: "assistant", content: "hello" });
  });

  it("executes multiple tool calls in a single round in parallel", async () => {
    const executionLog: string[] = [];

    class SlowTool extends Tool {
      readonly name = "slow";
      readonly description = "Sleeps briefly";
      readonly inputSchema = {
        type: "object",
        properties: { id: { type: "string" } }
      };
      async process(
        _ctx: ProcessingContext,
        params: Record<string, unknown>
      ): Promise<unknown> {
        executionLog.push(`start_${params.id}`);
        await new Promise((r) => setTimeout(r, 50));
        executionLog.push(`end_${params.id}`);
        return { id: params.id };
      }
    }

    const provider = createMockProvider([
      // Single round with two tool calls
      [
        toolCall("tc1", "slow", { id: "a" }),
        toolCall("tc2", "slow", { id: "b" })
      ],
      // Final text
      [chunk("Done")]
    ]);

    await processChat({
      userInput: "Go",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new SlowTool()]
    });

    // If parallel: both start before either finishes
    expect(executionLog[0]).toBe("start_a");
    expect(executionLog[1]).toBe("start_b");
    // Both ends come after both starts
    expect(executionLog.slice(2).sort()).toEqual(["end_a", "end_b"]);
  });

  it("works with no tools provided", async () => {
    const provider = createMockProvider([[chunk("Simple reply")]]);

    const result = await processChat({
      userInput: "Hello",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext()
    });

    expect(result).toHaveLength(2);
    expect(result[1].content).toBe("Simple reply");
  });

  it("excludes thinking chunks from text output and onChunk callback", async () => {
    const provider = createMockProvider([
      [thinkingChunk("internal reasoning"), chunk("visible text")]
    ]);

    const onChunk = vi.fn();
    const result = await processChat({
      userInput: "Hello",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      callbacks: { onChunk }
    });

    // onChunk should only be called for the visible text chunk, not the thinking chunk
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("visible text");

    // The assistant message should contain only the visible text
    const assistantMsg = result.find((m) => m.role === "assistant");
    expect(assistantMsg?.content).toBe("visible text");
  });

  it("tolerates a void/undefined tool result in the inline onToolCall path", async () => {
    // A tool returning undefined makes JSON.stringify produce primitive
    // `undefined`. Without a `?? ""` guard, truncateToolResult would read
    // `.length` on undefined and throw, killing the whole turn.
    class VoidTool extends Tool {
      readonly name = "void";
      readonly description = "Returns nothing";
      readonly inputSchema = { type: "object", properties: {} };
      async process(): Promise<unknown> {
        return undefined;
      }
    }

    let inlineResult: string | undefined;
    // Provider that drives the inline onToolCall callback (the path providers
    // like the Codex/Anthropic SDK use to execute tools mid-stream).
    const provider = {
      ...createMockProvider([[chunk("done")]]),
      generateMessagesTraced: async function* (args: any) {
        if (args.onToolCall) {
          inlineResult = await args.onToolCall("void", {});
        }
        yield chunk("done");
      }
    } as any;

    const result = await processChat({
      userInput: "do nothing",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new VoidTool()]
    });

    expect(inlineResult).toBe("");
    const lastMsg = result[result.length - 1];
    expect(lastMsg.role).toBe("assistant");
    expect(lastMsg.content).toBe("done");
  });

  it("fires onProviderSession when the provider emits a session item", async () => {
    const session = {
      providerId: "claude_agent_sdk",
      model: "haiku",
      token: "sess-1",
      checkpoint: 2
    };
    const provider = createMockProvider([
      [
        { type: "session", session } as unknown as ProviderStreamItem,
        chunk("hi there")
      ]
    ]);

    const onProviderSession = vi.fn();
    const onChunk = vi.fn();
    const result = await processChat({
      userInput: "Hello",
      messages: [],
      model: "haiku",
      provider,
      context: createMockContext(),
      callbacks: { onProviderSession, onChunk }
    });

    expect(onProviderSession).toHaveBeenCalledTimes(1);
    expect(onProviderSession).toHaveBeenCalledWith(session);
    // The session item is internal and never becomes visible assistant text.
    expect(onChunk).toHaveBeenCalledWith("hi there");
    const assistantMsg = result.find((m) => m.role === "assistant");
    expect(assistantMsg?.content).toBe("hi there");
  });

  it("returns empty assistant message when only thinking chunks are present", async () => {
    const provider = createMockProvider([
      [thinkingChunk("only thinking, no visible output")]
    ]);

    const onChunk = vi.fn();
    const result = await processChat({
      userInput: "Hello",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      callbacks: { onChunk }
    });

    // onChunk must not be called at all
    expect(onChunk).not.toHaveBeenCalled();

    // No assistant message should be added (thinking-only turn produces no visible text)
    const assistantMsgs = result.filter((m) => m.role === "assistant");
    expect(assistantMsgs).toHaveLength(0);
  });

  it("does not forward non-string or non-text chunks to onChunk", async () => {
    const provider = createMockProvider([
      [
        { type: "chunk", content: undefined, done: false } as unknown as Chunk,
        { type: "chunk", content: null, done: false } as unknown as Chunk,
        {
          type: "chunk",
          content: new Float32Array([0.25, -0.25]),
          content_type: "audio",
          done: false
        },
        {
          type: "chunk",
          content: "UklGRg==",
          content_type: "audio",
          done: false
        },
        {
          type: "chunk",
          content: "iVBORw0KGgo=",
          content_type: "image",
          done: false
        },
        {
          type: "chunk",
          content: "Hello ",
          content_type: "text",
          done: false
        },
        chunk("world")
      ]
    ]);

    const onChunk = vi.fn();
    const result = await processChat({
      userInput: "Hi",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      callbacks: { onChunk }
    });

    expect(onChunk.mock.calls).toEqual([["Hello "], ["world"]]);
    expect(result.find((m) => m.role === "assistant")?.content).toBe(
      "Hello world"
    );
  });

  it("serializes tool results containing a non-function toJSON property", async () => {
    class LiteralToJsonTool extends Tool {
      readonly name = "literal_to_json";
      readonly description = "Returns an object with a non-function toJSON key";
      async process(): Promise<unknown> {
        return { toJSON: "not-a-function", ok: true };
      }
    }

    const provider = createMockProvider([
      [toolCall("tc1", "literal_to_json", {})],
      [chunk("Done")]
    ]);

    const result = await processChat({
      userInput: "run it",
      messages: [],
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new LiteralToJsonTool()]
    });

    const toolMsg = result.find((m) => m.role === "tool");
    expect(toolMsg).toBeDefined();
    expect(toolMsg?.isError).toBeUndefined();
    expect(JSON.parse(toolMsg!.content as string)).toEqual({
      toJSON: "not-a-function",
      ok: true
    });
  });

  it("drains in-flight tool results when aborted during tool execution", async () => {
    const controller = new AbortController();
    let roundCount = 0;

    class AbortingTool extends Tool {
      readonly name = "save";
      readonly description = "Aborts the turn while running and returns a result";
      async process(): Promise<unknown> {
        controller.abort();
        return { saved: true };
      }
    }

    const provider = {
      ...createMockProvider([]),
      generateMessages: async function* (): AsyncGenerator<ProviderStreamItem> {
        roundCount++;
        if (roundCount === 1) {
          yield toolCall("tc1", "save", {});
        } else {
          yield chunk("should not run");
        }
      }
    } as any;

    const onChunk = vi.fn();
    const messages: Message[] = [];
    const result = await processChat({
      userInput: "save now",
      messages,
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new AbortingTool()],
      callbacks: { onChunk },
      signal: controller.signal
    });

    expect(roundCount).toBe(1);
    expect(onChunk).not.toHaveBeenCalled();

    const assistantMsg = result.find((m) => m.role === "assistant");
    expect(assistantMsg?.toolCalls?.map((tc) => tc.id)).toEqual(["tc1"]);
    const toolMsgs = result.filter((m) => m.role === "tool");
    expect(toolMsgs).toHaveLength(1);
    expect(toolMsgs[0]?.toolCallId).toBe("tc1");
    expect(JSON.parse(toolMsgs[0]!.content as string)).toEqual({ saved: true });
  });

  it("closes open tool calls when aborted before tool results are emitted", async () => {
    const controller = new AbortController();
    const provider = {
      ...createMockProvider([]),
      generateLoop: async function* (): AsyncGenerator<ProviderStreamItem> {
        yield {
          type: "message",
          message: {
            role: "assistant",
            content: null,
            toolCalls: [
              toolCall("tc1", "echo", { text: "a" }),
              toolCall("tc2", "echo", { text: "b" })
            ]
          }
        };
        controller.abort();
        yield {
          type: "stop",
          reason: "aborted",
          detail: "the run was aborted"
        };
      }
    } as any;

    const messages: Message[] = [];
    const result = await processChat({
      userInput: "run both",
      messages,
      model: "test-model",
      provider,
      context: createMockContext(),
      tools: [new EchoTool()],
      signal: controller.signal
    });

    const toolMsgs = result.filter((m) => m.role === "tool");
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["tc1", "tc2"]);
    for (const msg of toolMsgs) {
      expect(msg.isError).toBe(true);
      expect(String(msg.content)).toContain("[interrupted]");
    }
  });

  it("closes remaining open tool calls in messages when generateLoop throws mid-round", async () => {
    const provider = {
      ...createMockProvider([]),
      generateLoop: async function* (): AsyncGenerator<ProviderStreamItem> {
        yield {
          type: "message",
          message: {
            role: "assistant",
            content: null,
            toolCalls: [
              toolCall("tc1", "echo", { text: "a" }),
              toolCall("tc2", "echo", { text: "b" })
            ]
          }
        };
        yield {
          type: "message",
          message: {
            role: "tool",
            toolCallId: "tc1",
            content: '{"echoed":"a"}'
          }
        };
        throw new Error("stream interrupted");
      }
    } as any;

    const messages: Message[] = [];
    await expect(
      processChat({
        userInput: "run both",
        messages,
        model: "test-model",
        provider,
        context: createMockContext(),
        tools: [new EchoTool()]
      })
    ).rejects.toThrow("stream interrupted");

    const toolMsgs = messages.filter((m) => m.role === "tool");
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["tc1", "tc2"]);
    expect(toolMsgs[0]?.content).toBe('{"echoed":"a"}');
    expect(toolMsgs[1]?.isError).toBe(true);
    expect(String(toolMsgs[1]?.content)).toContain("[interrupted]");
  });
});
