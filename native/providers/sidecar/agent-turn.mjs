// One agent turn in the provider sidecar: processChat with web_fetch and the
// caller's host tools. History comes in with the request, and the messages the
// turn added go back in the end message. A tool named in needsApproval emits
// an approvalRequest and waits for an "approve" call that names the open turn.
// A host tool emits a hostToolCall and waits for a "toolResult" call the same
// way: the caller runs it. execute_code (CodeAct) is not offered here.
import { processChat } from "@nodetool-ai/chat/guest";
import { Tool } from "@nodetool-ai/agents/guest";

const WEB_FETCH_MAX_CHARS = 100_000;

// turn id -> approval id -> resolve(approved)
const pendingApprovals = new Map();
let nextApproval = 1;

export function answerApproval(turnId, answer) {
  const waiting = pendingApprovals.get(turnId);
  const resolve = waiting?.get(String(answer?.approvalId ?? ""));
  if (!resolve) return;
  waiting.delete(String(answer.approvalId));
  resolve(answer.approved === true);
}

// turn id -> call id -> { resolve, reject }
const pendingHostCalls = new Map();
let nextHostCall = 1;

export function answerHostTool(turnId, answer) {
  const waiting = pendingHostCalls.get(turnId);
  const call = waiting?.get(String(answer?.callId ?? ""));
  if (!call) return;
  waiting.delete(String(answer.callId));
  let value;
  try { value = JSON.parse(answer.result ?? "null"); } catch { value = String(answer.result ?? ""); }
  if (answer.isError === true) {
    call.reject(new Error(typeof value?.error === "string" ? value.error : typeof value === "string" ? value : JSON.stringify(value)));
  } else {
    call.resolve(value);
  }
}

function canonicalArgs(args) {
  if (typeof args === "string") {
    try { return JSON.stringify(JSON.parse(args)); } catch { return args; }
  }
  return JSON.stringify(args ?? {});
}

// The approval gate of one turn: a call of a gated tool asks when it runs.
class ApprovalGate {
  constructor(turnId, tools, signal, emit) {
    this.turnId = turnId;
    this.tools = new Set(tools);
    this.signal = signal;
    this.emit = emit;
  }
  needs(name) {
    return this.tools.has(name);
  }
  ask(name, args) {
    this.signal.throwIfAborted();
    const approvalId = String(nextApproval++);
    let waiting = pendingApprovals.get(this.turnId);
    if (!waiting) pendingApprovals.set(this.turnId, (waiting = new Map()));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        waiting.delete(approvalId);
        reject(this.signal.reason ?? new Error("cancelled"));
      };
      this.signal.addEventListener("abort", onAbort, { once: true });
      waiting.set(approvalId, (approved) => {
        this.signal.removeEventListener("abort", onAbort);
        resolve(approved);
      });
      this.emit({ kind: "approvalRequest", approvalId, name, args: canonicalArgs(args) });
    });
  }
  // Throws when the person denies the call.
  async check(name, args) {
    if (!this.needs(name)) return;
    if (!(await this.ask(name, args))) throw new Error(`The user denied this ${name} call.`);
  }
  close() {
    pendingApprovals.delete(this.turnId);
  }
}

// The body as text up to `maxChars` characters. The rest is never read: the
// stream is cancelled, so a large body is never held whole.
async function readText(response, maxChars) {
  const reader = response.body?.getReader();
  if (!reader) return { text: "", truncated: false };
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: text + decoder.decode(), truncated: false };
    text += decoder.decode(value, { stream: true });
    if (text.length > maxChars) {
      // The body is dropped either way.
      await reader.cancel().catch(() => {});
      return { text: text.slice(0, maxChars), truncated: true };
    }
  }
}

// fetchPublic (public-fetch.mjs) takes the safeFetch rule for every URL:
// https only, public addresses, each redirect checked, and never a key.
class WebFetchTool extends Tool {
  name = "web_fetch";
  description = "Fetch a public https URL with GET and return its status and text body (cut at 100,000 characters).";
  inputSchema = {
    type: "object",
    properties: { url: { type: "string", description: "An https URL" } },
    required: ["url"]
  };
  constructor(signal, gate, fetchPublic) {
    super();
    this.signal = signal;
    this.gate = gate;
    this.fetchPublic = fetchPublic;
  }
  async process(_context, params) {
    const url = params?.url;
    if (typeof url !== "string" || !url) throw new Error("url is required");
    await this.gate.check(this.name, params);
    const response = await this.fetchPublic(url, { signal: this.signal });
    const { text, truncated } = await readText(response, WEB_FETCH_MAX_CHARS);
    return { url, status: response.status, content_type: response.headers.get("content-type") ?? "", text, truncated };
  }
}

// A tool the caller of the turn runs, such as an edit of the open document.
class HostTool extends Tool {
  constructor(spec, turnId, signal, emit) {
    super();
    this.name = spec.name;
    this.description = spec.description ?? "";
    this.parameters = spec.inputSchema ? JSON.parse(spec.inputSchema) : { type: "object" };
    this.turnId = turnId;
    this.signal = signal;
    this.emit = emit;
  }
  get inputSchema() {
    return this.parameters;
  }
  process(_context, args) {
    this.signal.throwIfAborted();
    const callId = `host:${this.turnId}:${nextHostCall++}`;
    let waiting = pendingHostCalls.get(this.turnId);
    if (!waiting) pendingHostCalls.set(this.turnId, (waiting = new Map()));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        waiting.delete(callId);
        reject(this.signal.reason ?? new Error("cancelled"));
      };
      this.signal.addEventListener("abort", onAbort, { once: true });
      const settle = (done) => (value) => {
        this.signal.removeEventListener("abort", onAbort);
        done(value);
      };
      waiting.set(callId, { resolve: settle(resolve), reject: settle(reject) });
      this.emit({ kind: "hostToolCall", callId, name: this.name, args: JSON.stringify(args ?? {}) });
    });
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

export async function runTurn(id, request, provider, controller, fetchPublic, emit) {
  const signal = controller.signal;
  const gate = new ApprovalGate(id, request.needsApproval ?? [], signal, emit);
  try {
    return await runWithTools(id, request, provider, signal, gate, fetchPublic, emit);
  } finally {
    gate.close();
    pendingHostCalls.delete(id);
  }
}

async function runWithTools(id, request, provider, signal, gate, fetchPublic, emit) {
  const context = makeContext();
  const tools = [];
  const offered = new Set(request.tools ?? []);
  const web = offered.has("web_fetch") ? new WebFetchTool(signal, gate, fetchPublic) : null;
  if (web) tools.push(web);
  for (const spec of request.hostTools ?? []) {
    if (!spec?.name || tools.some((tool) => tool.name === spec.name)) continue;
    tools.push(new HostTool(spec, id, signal, emit));
  }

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
