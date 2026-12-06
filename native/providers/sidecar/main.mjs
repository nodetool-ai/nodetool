// The provider sidecar (docs/plans/native-apps/sidecar.md, O5): chat, agent
// turns, model lists and key checks for an app with no server. The app starts
// it as a child process and speaks JSON lines on stdin and stdout. It owns no
// data and stores nothing. It exits when stdin closes.
//
// App to sidecar:
//   {"op":"configure","baseUrls":{"openai":"http://..."},"publicFetch":"safe"|"any"}
//   {"op":"call","method":"chat"|"turn"|"listModels"|"checkKey"|"approve"|"toolResult"|"cancel",
//    "id":N,"arg":"<json text>","keys":{"OPENAI_API_KEY":"..."}}
// Sidecar to app:
//   {"op":"emit","id":N,"data":"<json text>"}
//   {"op":"end","id":N,"data":"<json text>"}
// The arg and data texts are those of the former QuickJS provider guest, so
// the C++ side keeps its codecs.
import { createInterface } from "node:readline";
import { format } from "node:util";
import {
  AnthropicProvider,
  GeminiProvider,
  GroqProvider,
  OpenAIProvider
} from "@nodetool-ai/runtime/providers";
import { safeFetch } from "@nodetool-ai/runtime/safe-url";
import { answerApproval, answerHostTool, runTurn } from "./agent-turn.mjs";

// stdout carries the protocol only: every console line goes to stderr.
const protocolWrite = process.stdout.write.bind(process.stdout);
const toStderr = (...args) => { process.stderr.write(format(...args) + "\n"); };
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;
console.warn = toStderr;

function send(message) {
  protocolWrite(JSON.stringify(message) + "\n");
}

const PROVIDERS = {
  openai: { key: "OPENAI_API_KEY", origin: "https://api.openai.com", make: (k) => new OpenAIProvider({ OPENAI_API_KEY: k }) },
  anthropic: { key: "ANTHROPIC_API_KEY", origin: "https://api.anthropic.com", make: (k) => new AnthropicProvider({ ANTHROPIC_API_KEY: k }) },
  gemini: { key: "GEMINI_API_KEY", origin: "https://generativelanguage.googleapis.com", make: (k) => new GeminiProvider({ GEMINI_API_KEY: k }) },
  groq: { key: "GROQ_API_KEY", origin: "https://api.groq.com", make: (k) => new GroqProvider({ GROQ_API_KEY: k }) }
};

let baseUrls = {};
let publicFetchAny = false;

// A user-set base URL replaces the first origin of its provider, as Provider
// net did: base + path and query.
const nativeFetch = globalThis.fetch.bind(globalThis);
function rewrite(url) {
  for (const [id, base] of Object.entries(baseUrls)) {
    const origin = PROVIDERS[id]?.origin;
    if (base && origin && (url === origin || url.startsWith(origin + "/") || url.startsWith(origin + "?"))) {
      return base.replace(/\/+$/, "") + url.slice(origin.length);
    }
  }
  return url;
}
globalThis.fetch = (input, init) => {
  if (typeof input === "string" || input instanceof URL) return nativeFetch(rewrite(String(input)), init);
  if (input && typeof input.url === "string") {
    const target = rewrite(input.url);
    return nativeFetch(target === input.url ? input : new Request(target, input), init);
  }
  return nativeFetch(input, init);
};
globalThis.__publicFetch = (url, init) => (publicFetchAny ? nativeFetch(url, init) : safeFetch(url, init));

// One provider object per provider and key.
const instances = new Map();
const running = new Map();

function provider(id, keys) {
  const entry = PROVIDERS[id];
  if (!entry) throw new Error(`provider not offered: ${id}`);
  const key = String(keys?.[entry.key] ?? "");
  const cacheKey = `${id}\u0000${key}`;
  let p = instances.get(cacheKey);
  if (!p) {
    p = entry.make(key);
    instances.set(cacheKey, p);
  }
  return p;
}

const emit = (id, data) => send({ op: "emit", id, data });
const end = (id, data) => send({ op: "end", id, data });

function errorText(err) {
  if (err && typeof err === "object") {
    const status = typeof err.status === "number" ? err.status : 0;
    return JSON.stringify({ name: String(err.name ?? "Error"), message: String(err.message ?? err), status });
  }
  return JSON.stringify({ name: "Error", message: String(err), status: 0 });
}

function toMessages(messages) {
  return messages.map((m) => {
    const out = { role: m.role, content: m.content ?? "" };
    if (m.toolCallId) out.toolCallId = m.toolCallId;
    if (m.toolCalls && m.toolCalls.length) {
      out.toolCalls = m.toolCalls.map((c) => ({ id: c.id, name: c.name, args: c.args ? JSON.parse(c.args) : {} }));
    }
    return out;
  });
}

async function runChat(id, request, keys) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const p = provider(request.providerId, keys);
    const args = { model: request.model, messages: toMessages(request.messages), signal: controller.signal };
    if (request.maxTokens) args.maxTokens = request.maxTokens;
    if (request.tools && request.tools.length) {
      args.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema ? JSON.parse(t.inputSchema) : { type: "object" }
      }));
    }
    const before = { ...(p.usageTotals ?? {}) };
    for await (const item of p.generateMessages(args)) {
      if (controller.signal.aborted) break;
      if (item && item.type === "chunk") {
        if (typeof item.content !== "string" || item.content === "") continue;
        emit(id, JSON.stringify({ kind: item.thinking ? "thinking" : "text", text: item.content }));
      } else if (item && item.type === undefined && typeof item.name === "string") {
        emit(id, JSON.stringify({ kind: "toolCall", id: String(item.id ?? ""), name: item.name, args: JSON.stringify(item.args ?? {}) }));
      }
    }
    if (controller.signal.aborted) throw controller.signal.reason ?? new Error("cancelled");
    const usage = p.usageTotals ?? {};
    end(id, JSON.stringify({
      ok: true,
      inputTokens: (usage.inputTokens ?? 0) - (before.inputTokens ?? 0),
      outputTokens: (usage.outputTokens ?? 0) - (before.outputTokens ?? 0),
      costUsd: null
    }));
  } catch (err) {
    if (controller.signal.aborted) end(id, JSON.stringify({ ok: false, cancelled: true }));
    else end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  } finally {
    running.delete(id);
  }
}

async function runAgentTurn(id, request, keys) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const p = provider(request.providerId, keys);
    const before = { ...(p.usageTotals ?? {}) };
    const added = await runTurn(id, request, p, controller, (event) => {
      if (!controller.signal.aborted) emit(id, JSON.stringify(event));
    });
    if (controller.signal.aborted) throw controller.signal.reason ?? new Error("cancelled");
    const usage = p.usageTotals ?? {};
    end(id, JSON.stringify({
      ok: true,
      inputTokens: (usage.inputTokens ?? 0) - (before.inputTokens ?? 0),
      outputTokens: (usage.outputTokens ?? 0) - (before.outputTokens ?? 0),
      costUsd: null,
      added
    }));
  } catch (err) {
    if (controller.signal.aborted) end(id, JSON.stringify({ ok: false, cancelled: true }));
    else end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  } finally {
    running.delete(id);
  }
}

async function runListModels(id, providerIds, keys) {
  const settled = await Promise.allSettled(providerIds.map((pid) => provider(pid, keys).getAvailableLanguageModels()));
  const models = [];
  const errors = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") {
      for (const m of r.value) models.push({ providerId: providerIds[i], id: m.id, name: m.name ?? m.id });
    } else {
      errors.push({ providerId: providerIds[i], error: errorText(r.reason) });
    }
  });
  end(id, JSON.stringify({ ok: true, models, errors }));
}

// One authenticated models list per vendor, for the key check.
function keyCheck(providerId, key) {
  switch (providerId) {
    case "openai": return { url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${key}` } };
    case "anthropic": return { url: "https://api.anthropic.com/v1/models", headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } };
    case "gemini": return { url: "https://generativelanguage.googleapis.com/v1beta/models", headers: { "x-goog-api-key": key } };
    case "groq": return { url: "https://api.groq.com/openai/v1/models", headers: { authorization: `Bearer ${key}` } };
    default: return null;
  }
}

async function runCheckKey(id, request, keys) {
  try {
    const entry = PROVIDERS[request.providerId];
    const check = entry ? keyCheck(request.providerId, String(keys?.[entry.key] ?? "")) : null;
    if (!check) throw new Error(`provider not offered: ${request.providerId}`);
    const response = await globalThis.fetch(check.url, { headers: check.headers });
    await response.body?.cancel();
    end(id, JSON.stringify({ ok: true, status: response.status }));
  } catch (err) {
    end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  }
}

function dispatch(message) {
  const { method, id } = message;
  const arg = typeof message.arg === "string" && message.arg !== "" ? JSON.parse(message.arg) : null;
  const keys = message.keys ?? {};
  switch (method) {
    case "chat": void runChat(id, arg, keys); break;
    case "turn": void runAgentTurn(id, arg, keys); break;
    case "listModels": void runListModels(id, arg ?? [], keys); break;
    case "checkKey": void runCheckKey(id, arg ?? {}, keys); break;
    case "approve": answerApproval(id, arg); break;
    case "toolResult": answerHostTool(id, arg); break;
    case "cancel": running.get(id)?.abort(); break;
    default: if (typeof id === "number") end(id, JSON.stringify({ ok: false, error: errorText(new Error(`unknown method: ${method}`)) }));
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    toStderr("provider sidecar: a line is not JSON");
    return;
  }
  try {
    if (message.op === "configure") {
      baseUrls = message.baseUrls ?? {};
      publicFetchAny = message.publicFetch === "any";
    } else if (message.op === "call") {
      dispatch(message);
    }
  } catch (err) {
    toStderr("provider sidecar:", err);
    if (typeof message.id === "number" && message.op === "call") end(message.id, JSON.stringify({ ok: false, error: errorText(err) }));
  }
});
lines.on("close", () => process.exit(0));
process.on("unhandledRejection", (err) => toStderr("provider sidecar: unhandled rejection:", err));
