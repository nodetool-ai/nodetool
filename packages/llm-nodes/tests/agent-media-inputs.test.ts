import { describe, it, expect } from "vitest";
// Import from source (not the package's stale dist) so these exercise the
// current nodes.
import {
  SummarizerNode,
  ExtractorNode,
  ClassifierNode,
  DecisionNode
} from "../src/nodes/agents.js";
import {
  StructuredOutputGeneratorNode,
  ChartGeneratorNode
} from "../src/nodes/generators.js";

type Part = { type: string; image?: unknown; audio?: unknown };

function mediaParts(content: unknown): Part[] {
  return Array.isArray(content)
    ? (content as Part[]).filter(
        (p) => p.type === "image_url" || p.type === "audio"
      )
    : [];
}

const IMAGE = {
  type: "image",
  uri: "asset://pic.png",
  data: null,
  asset_id: null,
  metadata: null
};
const AUDIO = {
  type: "audio",
  uri: "asset://clip.mp3",
  data: null,
  asset_id: null,
  metadata: null
};

describe("declared image/audio props reach the provider", () => {
  it("SummarizerNode sends the image and audio it declares", async () => {
    let seen: unknown;
    const provider = {
      async *generateMessages(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        yield { type: "chunk", content: "ok", content_type: "text", done: true };
      }
    };
    const n = new (SummarizerNode as any)();
    n.assign({
      text: "Long text",
      model: { provider: "test", id: "m1" },
      image: IMAGE,
      audio: AUDIO
    });
    for await (const _ of n.genProcess({
      getProvider: async () => provider
    } as any)) {
      // drain
    }
    expect(mediaParts(seen).map((p) => p.type)).toEqual([
      "image_url",
      "audio"
    ]);
  });

  it("SummarizerNode keeps a plain string when no media is attached", async () => {
    let seen: unknown;
    const provider = {
      async *generateMessages(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        yield { type: "chunk", content: "ok", content_type: "text", done: true };
      }
    };
    const n = new (SummarizerNode as any)();
    n.assign({ text: "Long text", model: { provider: "test", id: "m1" } });
    for await (const _ of n.genProcess({
      getProvider: async () => provider
    } as any)) {
      // drain
    }
    expect(typeof seen).toBe("string");
    expect(seen).toContain("Long text");
  });

  it("ExtractorNode sends the image it declares", async () => {
    let seen: unknown;
    const provider = {
      async generateMessage(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        return {
          content: "",
          toolCalls: [{ id: "1", name: "extraction_result", args: { a: "b" } }]
        };
      }
    };
    const n = new (ExtractorNode as any)();
    n.assign({
      text: "Long text",
      model: { provider: "test", id: "m1" },
      image: IMAGE
    });
    await n.process({ getProvider: async () => provider } as any);
    expect(mediaParts(seen).map((p) => p.type)).toEqual(["image_url"]);
  });

  it("ClassifierNode sends the audio it declares", async () => {
    let seen: unknown;
    const provider = {
      async generateMessage(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        return {
          content: "",
          toolCalls: [
            { id: "1", name: "classification_result", args: { category: "a" } }
          ]
        };
      }
    };
    const n = new (ClassifierNode as any)();
    n.assign({
      text: "Long text",
      model: { provider: "test", id: "m1" },
      categories: ["a", "b"],
      audio: AUDIO
    });
    await n.process({ getProvider: async () => provider } as any);
    expect(mediaParts(seen).map((p) => p.type)).toEqual(["audio"]);
  });
});

describe("StructuredOutputGeneratorNode.max_tokens", () => {
  it("passes the declared max_tokens to the provider call", async () => {
    let seen: unknown;
    const context = {
      getProvider: async () => ({ provider: "test", cost: 0 }),
      setProviderCost: () => undefined,
      async runProviderPrediction({
        params
      }: {
        params: { max_tokens?: unknown };
      }) {
        seen = params.max_tokens;
        return { content: '{"a":1}' };
      }
    };
    const n = new (StructuredOutputGeneratorNode as any)();
    n.assign({
      instructions: "make one",
      model: { provider: "test", id: "m1" },
      max_tokens: 321
    });
    n._dynamic_outputs = { a: "int" };
    await n.process(context as any);
    expect(seen).toBe(321);
  });
});

describe("StructuredOutputGeneratorNode answer parsing", () => {
  const run = async (content: unknown) => {
    const context = {
      getProvider: async () => ({ provider: "test", cost: 0 }),
      setProviderCost: () => undefined,
      runProviderPrediction: async () => ({ role: "assistant", content })
    };
    const n = new (StructuredOutputGeneratorNode as any)();
    n.assign({ instructions: "make one", model: { provider: "test", id: "m1" } });
    n._dynamic_outputs = { narration: "str", music_prompt: "str" };
    return n.process(context as any);
  };
  const answer = '```json\n{"narration": "Night falls.", "music_prompt": "low strings"}\n```';

  it("reads the fenced object out of content parts", async () => {
    expect(await run([{ type: "text", text: answer }])).toEqual({
      narration: "Night falls.",
      music_prompt: "low strings"
    });
  });

  it("reads the fenced object out of a string answer", async () => {
    expect(await run(answer)).toEqual({
      narration: "Night falls.",
      music_prompt: "low strings"
    });
  });

  it("fails when the answer holds no object", async () => {
    await expect(run("I cannot help with that.")).rejects.toThrow(
      "did not return a JSON object"
    );
  });
});

describe("StructuredOutputGeneratorNode prompt", () => {
  it("sends the output schema the system prompt refers to", async () => {
    let sent = "";
    const context = {
      getProvider: async () => ({ provider: "test", cost: 0 }),
      setProviderCost: () => undefined,
      async runProviderPrediction({
        params
      }: {
        params: { messages: Array<{ role: string; content: unknown }> };
      }) {
        const user = params.messages.find((m) => m.role === "user");
        sent = JSON.stringify(user?.content);
        return { content: '{"narration":"x"}' };
      }
    };
    const n = new (StructuredOutputGeneratorNode as any)();
    n.assign({ instructions: "make one", model: { provider: "test", id: "m1" } });
    n._dynamic_outputs = { narration: "str" };
    await n.process(context as any);
    expect(sent).toContain("<JSON_SCHEMA>");
    expect(sent).toContain("narration");
    expect(sent).toContain("<INSTRUCTIONS>");
  });
});

describe("resolveMessageMediaUris in Summarizer, Extractor, Classifier, and Decision", () => {
  const RESOLVED_IMAGE = {
    type: "image_url",
    image: { uri: "data:image/png;base64,resolved" }
  };

  function makeResolver() {
    let calls = 0;
    const resolveMessageMediaUris = async (
      messages: Array<{ role: string; content: unknown }>
    ) => {
      calls += 1;
      return messages.map((m) =>
        Array.isArray(m.content)
          ? {
              ...m,
              content: (m.content as Part[]).map((part) =>
                part.type === "image_url" ? RESOLVED_IMAGE : part
              )
            }
          : m
      );
    };
    return {
      resolveMessageMediaUris,
      getCalls: () => calls
    };
  }

  it("SummarizerNode resolves media URIs before streaming", async () => {
    let seen: unknown;
    const { resolveMessageMediaUris, getCalls } = makeResolver();
    const provider = {
      async *generateMessages(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        yield { type: "chunk", content: "summary", content_type: "text", done: true };
      }
    };
    const n = new (SummarizerNode as any)();
    n.assign({
      text: "Long text",
      model: { provider: "test", id: "m1" },
      image: IMAGE
    });
    for await (const _ of n.genProcess({
      getProvider: async () => provider,
      resolveMessageMediaUris
    } as any)) {
      // drain
    }
    expect(getCalls()).toBe(1);
    expect(seen).toContainEqual(RESOLVED_IMAGE);
  });

  it("ExtractorNode resolves media URIs before generateStructured", async () => {
    let seen: unknown;
    const { resolveMessageMediaUris, getCalls } = makeResolver();
    const provider = {
      async generateMessage(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        return {
          content: "",
          toolCalls: [{ id: "1", name: "extraction_result", args: { output: "ok" } }]
        };
      }
    };
    const n = new (ExtractorNode as any)();
    n.assign({
      text: "Extract this",
      model: { provider: "test", id: "m1" },
      image: IMAGE
    });
    await n.process({
      getProvider: async () => provider,
      resolveMessageMediaUris
    } as any);
    expect(getCalls()).toBe(1);
    expect(seen).toContainEqual(RESOLVED_IMAGE);
  });

  it("ClassifierNode resolves media URIs before generateStructured", async () => {
    let seen: unknown;
    const { resolveMessageMediaUris, getCalls } = makeResolver();
    const provider = {
      async generateMessage(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        return {
          content: "",
          toolCalls: [
            { id: "1", name: "classification_result", args: { category: "a" } }
          ]
        };
      }
    };
    const n = new (ClassifierNode as any)();
    n.assign({
      text: "Classify this",
      model: { provider: "test", id: "m1" },
      categories: ["a", "b"],
      image: IMAGE
    });
    await n.process({
      getProvider: async () => provider,
      resolveMessageMediaUris
    } as any);
    expect(getCalls()).toBe(1);
    expect(seen).toContainEqual(RESOLVED_IMAGE);
  });

  it("DecisionNode resolves media URIs before generateStructured", async () => {
    let seen: unknown;
    const { resolveMessageMediaUris, getCalls } = makeResolver();
    const provider = {
      async generateMessage(args: { messages: { content: unknown }[] }) {
        seen = args.messages[1].content;
        return {
          content: "",
          toolCalls: [
            {
              id: "1",
              name: "decision_result",
              args: { decision: true, reason: "Looks good" }
            }
          ]
        };
      }
    };
    const n = new (DecisionNode as any)();
    n.assign({
      prompt: "Is this image on-brand?",
      model: { provider: "test", id: "m1" },
      value: IMAGE
    });
    const out = await n.process({
      getProvider: async () => provider,
      resolveMessageMediaUris
    } as any);
    expect(getCalls()).toBe(1);
    expect(seen).toContainEqual(RESOLVED_IMAGE);
    expect(out.decision).toBe(true);
  });
});

describe("ChartGeneratorNode schema, fenced JSON, and null data handling", () => {
  it("embeds the chart schema in the user prompt and parses fenced JSON in content parts", async () => {
    let sentUserMessage = "";
    const fencedChart = [
      "Here is your chart:",
      "```json",
      JSON.stringify({
        title: "Monthly Revenue",
        x_label: "Month",
        y_label: "USD",
        legend: false,
        data: {
          series: [
            {
              type: "line",
              x_column: "month",
              y_column: "revenue",
              label: "Revenue"
            }
          ]
        }
      }),
      "```"
    ].join("\n");

    const context = {
      getProvider: async () => ({ provider: "test", cost: 0 }),
      setProviderCost: () => undefined,
      async runProviderPrediction({
        params
      }: {
        params: { messages: Array<{ role: string; content: unknown }> };
      }) {
        const user = params.messages.find((m) => m.role === "user");
        sentUserMessage = String(user?.content ?? "");
        return {
          role: "assistant",
          content: [{ type: "text", text: fencedChart }]
        };
      }
    };

    const n = new (ChartGeneratorNode as any)();
    n.assign({
      prompt: "Plot monthly revenue as a line chart",
      model: { provider: "test", id: "m1" },
      data: { rows: [{ month: "Jan", revenue: 120 }] }
    });
    const result = await n.process(context as any);
    const output = result.output as any;

    expect(sentUserMessage).toContain("<JSON_SCHEMA>");
    expect(sentUserMessage).toContain('"x_column"');
    expect(output.title).toBe("Monthly Revenue");
    expect(output.x_label).toBe("Month");
    expect(output.y_label).toBe("USD");
    expect(output.legend).toBe(false);
    expect(output.data.type).toBe("chart_data");
    expect(output.data.series[0].type).toBe("line");
  });

  it("handles null or undefined data without throwing", async () => {
    const n = new (ChartGeneratorNode as any)();
    n.assign({ prompt: "No data chart", data: null });
    const result = await n.process();
    const output = result.output as any;
    expect(output.type).toBe("chart_config");
    expect(output.title).toBe("No data chart");
    expect(output.data.series[0].x_column).toBe("x");
  });
});
