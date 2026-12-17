// One chat turn in the graph-runner guest: processChat against a scripted
// fake provider, with CodeAct, download_file and read_file as tools.
// Result: globalThis.__agentLoopResult (JSON text).
import "../../../unittests/context-env.mjs";
import "../../env/index.mjs";
import { Buffer } from "buffer";
globalThis.Buffer ??= Buffer;
const t0 = Date.now();
const { processChat } = await import("../../../../../packages/chat/src/message-processor.ts");
const { BaseProvider, countTokens } = await import("@nodetool-ai/runtime");
const { Tool, toolFromCapability, ungatedCapabilityRun, createChatCodeActSession } = await import("./agents-slice.mjs");
const { readFileCapability } = await import("../../../../../packages/agents/src/capabilities/files.ts");
const { downloadFile } = await import("../../../../../packages/agents/src/capabilities/web.ts");
const { estimatePromptTokens } = await import("guest-real:@nodetool-ai/runtime/providers/base-provider.js");
const { GuestContext } = await import("../../host/context.mjs");
const tImport = Date.now() - t0;

const events = [];
const errors = [];
class ScriptedProvider extends BaseProvider {
  constructor(script) { super("fake"); this.script = script; this.round = 0; this.wait = 0; }
  async generateMessage() { throw new Error("not scripted"); }
  async *generateMessages() {
    const t = Date.now();
    const round = this.script[Math.min(this.round++, this.script.length - 1)];
    this.wait += Date.now() - t;
    for (const item of round) yield item;
  }
}
const chunk = (content, done = false) => ({ type: "chunk", content, done });
const script = [
  [chunk("Let me look."), { id: "c1", name: "read_file", args: { file_path: "notes.txt" } },
   { id: "c2", name: "execute_code", args: { code: "return 1 + 2;" } },
   { id: "c3", name: "download_file", args: { url: "https://example.com/a.txt", output_file: "a.txt" } }],
  [chunk("Done: 3.", true)]
];

const context = new GuestContext();
const run = (ctx) => ungatedCapabilityRun(ctx);
const readTool = toolFromCapability(readFileCapability.spec, readFileCapability.impl, run);
const fetchTool = toolFromCapability(downloadFile.spec, downloadFile.impl, run);
let session;
try {
  session = createChatCodeActSession({
    tools: [readTool],
    sandboxModuleCatalog: null,
    executeTool: async (call) => readTool.process(context, call.args)
  });
} catch (e) { errors.push(`codeact session: ${e}`); }
class CodeActTool extends Tool {
  get name() { return "execute_code"; }
  get description() { return session?.providerTool.description ?? ""; }
  get inputSchema() { return session?.providerTool.inputSchema ?? { type: "object", properties: {} }; }
  process(_ctx, args) { if (!session) throw new Error("no CodeAct session"); return session.executeAction(args); }
}
const tools = [readTool, new CodeActTool(), fetchTool];

const callbacks = {
  onChunk: (text) => events.push({ e: "chunk", text }),
  onToolCall: (c) => events.push({ e: "tool_call", name: c.name }),
  onToolResult: (c, r) => events.push({ e: "tool_result", name: c.name, result: String(typeof r === "string" ? r : JSON.stringify(r)).slice(0, 160) })
};
let messages = [];
const tTurn = Date.now();
const provider = new ScriptedProvider(script);
try {
  messages = await processChat({ userInput: "What is in notes.txt?", messages, model: "fake-model", provider, context, tools, callbacks });
} catch (e) { errors.push(`processChat: ${e?.stack ?? e}`); }
const turnMs = Date.now() - tTurn;
const final = messages.at(-1);
events.push({ e: "final_message", role: final?.role, content: final?.content });

// Loop cost per turn with a large history: text-only reply, no tools.
function history(n, charsPerMsg) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ role: i % 2 ? "assistant" : "user", content: "lorem ipsum dolor sit amet ".repeat(charsPerMsg / 27) });
  return out;
}
const perf = [];
for (const [n, chars] of [[10, 400], [100, 800], [1000, 400]]) {
  const h = history(n, chars);
  const p = new ScriptedProvider([[chunk("ok", true)]]);
  const a = Date.now();
  await processChat({ userInput: "next", messages: h, model: "fake-model", provider: p, context, tools: [readTool], callbacks: {} });
  const loop = Date.now() - a - p.wait;
  const b = Date.now(); const s = JSON.stringify(h); const js = Date.now() - b;
  const c = Date.now(); JSON.parse(s); const jp = Date.now() - c;
  let tok = null, tokMs = null;
  try { const d = Date.now(); tok = countTokens(s); tokMs = Date.now() - d; } catch (e) { errors.push(`countTokens: ${e}`); }
  const e = Date.now(); const est = estimatePromptTokens(h); const estMs = Date.now() - e;
  perf.push({ messages: n, estimate: est, estimateMs: estMs, chars: s.length, loopMs: loop, stringifyMs: js, parseMs: jp, tokens: tok, countTokensMs: tokMs });
}
// The runner expects a node bundle to define it; this bundle has no nodes.
globalThis.__nodetool ??= {};
globalThis.__agentLoopResult = JSON.stringify({ importMs: tImport, turnMs, events, errors, perf, messages: messages.map((m) => `${m.role}: ${String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 140)}`) });
if (typeof print === "function") print(globalThis.__agentLoopResult);
