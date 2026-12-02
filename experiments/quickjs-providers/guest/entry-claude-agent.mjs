import { ClaudeAgentProvider } from "../../../packages/runtime/dist/providers/claude-agent-provider.js";

const args = JSON.parse(globalThis.__exp.argsJson);
const provider = new ClaudeAgentProvider({ CLAUDE_CLI_PATH: args.cliPath });
const model = args.model ?? "sonnet";
const t0 = globalThis.__exp.nowMs();

if (args.testCase === "non_streaming") {
  const message = await provider.generateMessage({
    model,
    messages: [{ role: "user", content: "Reply with exactly: SONNET_OK_42" }]
  });
  globalThis.__exp.report(
    JSON.stringify({
      case: "non_streaming",
      ok: true,
      message,
      usage: provider.usageTotals,
      elapsedMs: globalThis.__exp.nowMs() - t0
    })
  );
} else if (args.testCase === "streaming") {
  const chunks = [];
  let ttfcMs = null;
  for await (const item of provider.generateMessages({
    model,
    messages: [
      {
        role: "user",
        content: "Write one short sentence saying hello from QuickJS."
      }
    ]
  })) {
    if (ttfcMs === null) ttfcMs = globalThis.__exp.nowMs() - t0;
    chunks.push(item);
  }
  const fullText = chunks
    .filter((c) => c && c.type === "chunk" && !c.thinking && typeof c.content === "string")
    .map((c) => c.content)
    .join("");
  globalThis.__exp.report(
    JSON.stringify({
      case: "streaming",
      ok: true,
      chunkCount: chunks.length,
      hasDoneChunk: chunks.some((c) => c && c.type === "chunk" && c.done === true),
      text: fullText,
      usage: provider.usageTotals,
      ttfcMs,
      elapsedMs: globalThis.__exp.nowMs() - t0
    })
  );
} else if (args.testCase === "tool_loop") {
  const toolExecutions = [];
  const items = [];
  let ttfcMs = null;
  for await (const item of provider.generateLoop({
    model,
    messages: [
      {
        role: "user",
        content:
          "Use the get_weather tool to check the weather in Berlin, then reply in one short sentence with the temperature."
      }
    ],
    tools: [
      {
        name: "get_weather",
        description: "Return the current weather for a city",
        inputSchema: {
          type: "object",
          properties: {
            city: { type: "string", description: "City name" }
          },
          required: ["city"]
        }
      }
    ],
    providedToolsOnly: true,
    executeTool: async (tc) => {
      toolExecutions.push({ id: tc.id, name: tc.name, args: tc.args });
      return JSON.stringify({
        city: tc.args?.city ?? "unknown",
        tempC: 19,
        condition: "sunny"
      });
    }
  })) {
    if (ttfcMs === null) ttfcMs = globalThis.__exp.nowMs() - t0;
    items.push(item);
  }
  const fullText = items
    .filter((c) => c && c.type === "chunk" && !c.thinking && typeof c.content === "string")
    .map((c) => c.content)
    .join("");
  globalThis.__exp.report(
    JSON.stringify({
      case: "tool_loop",
      ok: true,
      toolExecutions,
      itemCount: items.length,
      text: fullText,
      usage: provider.usageTotals,
      ttfcMs,
      elapsedMs: globalThis.__exp.nowMs() - t0
    })
  );
} else {
  throw new Error(`Unknown ClaudeAgent live test case: ${args.testCase}`);
}
