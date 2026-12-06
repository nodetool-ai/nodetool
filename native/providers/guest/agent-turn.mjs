// One agent turn in the provider guest (design D24): processChat with the
// guest's own tools. History comes in with the request, and the messages the
// turn added go back in the end message. A tool named in needsApproval emits
// an approvalRequest and waits for __providers.approve (service modules Q4:
// a second call that names the open turn). A host tool emits a hostToolCall
// and waits for __providers.toolResult the same way: the caller runs it.
import { processChat } from "@nodetool-ai/chat/guest";
import { Tool, createChatCodeActSession } from "@nodetool-ai/agents/guest";
import { runInSandbox } from "./sandbox.mjs";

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
  let value = null;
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

// The approval gate of one turn. A CodeAct action asks before its tool call,
// while the sandbox clock is stopped (sandbox.mjs), and leaves a grant that
// the call then takes; any other call asks when it runs.
class ApprovalGate {
  constructor(turnId, tools, signal, emit) {
    this.turnId = turnId;
    this.tools = new Set(tools);
    this.signal = signal;
    this.emit = emit;
    this.grants = new Map(); // "name args" -> count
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
  // From a CodeAct action, before its bridged call.
  async preApprove(name, args) {
    const approved = await this.ask(name, args);
    if (approved) {
      const key = `${name} ${canonicalArgs(args)}`;
      this.grants.set(key, (this.grants.get(key) ?? 0) + 1);
    }
    return approved;
  }
  // Throws when the person denies the call.
  async check(name, args) {
    if (!this.needs(name)) return;
    const key = `${name} ${canonicalArgs(args)}`;
    const granted = this.grants.get(key) ?? 0;
    if (granted > 0) {
      if (granted === 1) this.grants.delete(key);
      else this.grants.set(key, granted - 1);
      return;
    }
    if (!(await this.ask(name, args))) throw new Error(`The user denied this ${name} call.`);
  }
  close() {
    pendingApprovals.delete(this.turnId);
  }
}

// __publicFetch takes the safeFetch rule for every URL, provider origins and
// base URLs included: https only, public addresses, each redirect checked,
// and never a key (D21, D22).
class WebFetchTool extends Tool {
  name = "web_fetch";
  description = "Fetch a public https URL with GET and return its status and text body (cut at 100,000 characters).";
  inputSchema = {
    type: "object",
    properties: { url: { type: "string", description: "An https URL" } },
    required: ["url"]
  };
  constructor(signal, gate) {
    super();
    this.signal = signal;
    this.gate = gate;
  }
  async process(_context, params) {
    const url = params?.url;
    if (typeof url !== "string" || !url) throw new Error("url is required");
    await this.gate.check(this.name, params);
    const response = await globalThis.__publicFetch(url, { signal: this.signal });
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

class CodeActTool extends Tool {
  constructor(session, gate) {
    super();
    this.session = session;
    this.gate = gate;
    this.name = session.providerTool.name;
    this.description = session.providerTool.description;
  }
  get inputSchema() {
    return this.session.providerTool.inputSchema;
  }
  async process(_context, args) {
    await this.gate.check(this.name, args);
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

// sandbox.mjs reads the turn id and the approval gate of an action's signal.
const turnOfSignal = new WeakMap();
globalThis.__turnOfSignal = turnOfSignal;
const gateOfSignal = new WeakMap();
globalThis.__approvalGateOfSignal = gateOfSignal;

export async function runTurn(id, request, provider, controller, emit) {
  const signal = controller.signal;
  turnOfSignal.set(signal, id);
  const gate = new ApprovalGate(id, request.needsApproval ?? [], signal, emit);
  gateOfSignal.set(signal, gate);
  try {
    return await runWithTools(id, request, provider, signal, gate, emit);
  } finally {
    gate.close();
    pendingHostCalls.delete(id);
  }
}

async function runWithTools(id, request, provider, signal, gate, emit) {
  const context = makeContext();
  const tools = [];
  const offered = new Set(request.tools ?? []);
  const web = offered.has("web_fetch") ? new WebFetchTool(signal, gate) : null;
  if (offered.has("execute_code")) {
    const bridged = web ? [web] : [];
    const session = createChatCodeActSession({
      tools: bridged,
      includeProductKnowledge: false,
      signal,
      actionTimeoutMs: request.codeActTimeoutMs ?? 60_000,
      runSandbox: runInSandbox,
      executeTool: async (call) => {
        const tool = bridged.find((t) => t.name === call.name);
        if (!tool) throw new Error(`Tool is not granted: ${call.name}`);
        return tool.process(context, call.args);
      }
    });
    tools.push(new CodeActTool(session, gate));
    request.system = [request.system, session.systemPromptSection].filter(Boolean).join("\n\n");
  }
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
