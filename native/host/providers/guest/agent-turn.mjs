// One agent turn in the provider guest (design D24): processChat with the
// guest's own tools. History comes in with the request, and the messages the
// turn added go back in the end message. No tool here needs an approval.
import { processChat } from "../../../../packages/chat/src/message-processor.ts";
import { Tool } from "../../../../packages/agents/src/chat-loop.ts";
import { createChatCodeActSession } from "../../../../packages/agents/src/codeact/chat-codeact.ts";

const WEB_FETCH_MAX_CHARS = 100_000;

// Provider net applies the safeFetch rule to every URL outside the
// providers' origins: https only, public addresses, each redirect checked.
class WebFetchTool extends Tool {
  name = "web_fetch";
  description = "Fetch a public https URL with GET and return its status and text body (cut at 100,000 characters).";
  inputSchema = {
    type: "object",
    properties: { url: { type: "string", description: "An https URL" } },
    required: ["url"]
  };
  constructor(signal) {
    super();
    this.signal = signal;
  }
  async process(_context, params) {
    const url = params?.url;
    if (typeof url !== "string" || !url) throw new Error("url is required");
    const response = await fetch(url, { signal: this.signal });
    const text = await response.text();
    return {
      url,
      status: response.status,
      content_type: response.headers.get("content-type") ?? "",
      text: text.length > WEB_FETCH_MAX_CHARS ? text.slice(0, WEB_FETCH_MAX_CHARS) : text,
      truncated: text.length > WEB_FETCH_MAX_CHARS
    };
  }
}

class CodeActTool extends Tool {
  constructor(session) {
    super();
    this.session = session;
    this.name = session.providerTool.name;
    this.description = session.providerTool.description;
  }
  get inputSchema() {
    return this.session.providerTool.inputSchema;
  }
  process(_context, args) {
    return this.session.executeAction(args);
  }
}

function makeContext() {
  const vars = new Map();
  return { get: (k) => vars.get(k), set: (k, v) => vars.set(k, v) };
}

function toMessage(m) {
  const out = { role: m.role, content: m.content ?? "" };
  if (m.toolCallId) out.toolCallId = m.toolCallId;
  if (m.toolCalls && m.toolCalls.length) {
    out.toolCalls = m.toolCalls.map((c) => ({ id: c.id, name: c.name, args: c.args ? JSON.parse(c.args) : {} }));
  }
  return out;
}

function fromMessage(m) {
  const content = typeof m.content === "string"
    ? m.content
    : Array.isArray(m.content)
      ? m.content.filter((p) => p?.type === "text").map((p) => p.text).join("")
      : "";
  const out = { role: m.role, content };
  if (m.toolCallId) out.toolCallId = m.toolCallId;
  if (m.toolCalls?.length) {
    out.toolCalls = m.toolCalls.map((c) => ({ id: String(c.id ?? ""), name: c.name, args: JSON.stringify(c.args ?? {}) }));
  }
  return out;
}

// A throwing tool reaches onToolResult as exactly { error } (processChat).
function isThrownError(result) {
  return result !== null && typeof result === "object" && Object.keys(result).length === 1 && typeof result.error === "string";
}

const turnOfSignal = new WeakMap();
globalThis.__turnOfSignal = turnOfSignal;

export async function runTurn(id, request, provider, controller, emit) {
  const signal = controller.signal;
  turnOfSignal.set(signal, id);
  const context = makeContext();
  const tools = [];
  const offered = new Set(request.tools ?? []);
  const web = offered.has("web_fetch") ? new WebFetchTool(signal) : null;
  if (offered.has("execute_code")) {
    const bridged = web ? [web] : [];
    const session = createChatCodeActSession({
      tools: bridged,
      includeProductKnowledge: false,
      sandboxModuleCatalog: null,
      signal,
      executeTool: async (call) => {
        const tool = bridged.find((t) => t.name === call.name);
        if (!tool) throw new Error(`Tool is not granted: ${call.name}`);
        return tool.process(context, call.args);
      }
    });
    tools.push(new CodeActTool(session));
    request.system = [request.system, session.systemPromptSection].filter(Boolean).join("\n\n");
  }
  if (web) tools.push(web);

  const messages = (request.history ?? []).map(toMessage);
  if (request.system) messages.unshift({ role: "system", content: request.system });
  const start = messages.length;
  const result = await processChat({
    userInput: request.userInput ?? "",
    messages,
    model: request.model,
    provider,
    context,
    tools,
    signal,
    maxIterations: request.maxIterations ?? 25,
    callbacks: {
      onChunk: (text) => { if (text) emit({ kind: "text", text }); },
      onToolCall: (call) => emit({ kind: "toolCall", id: String(call.id ?? ""), name: call.name, args: JSON.stringify(call.args ?? {}) }),
      onToolResult: (call, value) => emit({
        kind: "toolResult",
        id: String(call.id ?? ""),
        name: call.name,
        result: JSON.stringify(value ?? null),
        isError: isThrownError(value)
      })
    }
  });
  return result.slice(start).map(fromMessage);
}
