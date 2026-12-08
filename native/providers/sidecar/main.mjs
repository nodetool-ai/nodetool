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
// the C++ side keeps its codecs. An error in approve, toolResult or cancel
// never ends the call it names.
import { createInterface } from "node:readline";
import { format } from "node:util";
import {
  AnthropicProvider,
  GeminiProvider,
  GroqProvider,
  OpenAIProvider
} from "@nodetool-ai/runtime/providers";
import { answerApproval, answerHostTool, runTurn } from "./agent-turn.mjs";
import { createPublicFetch } from "./public-fetch.mjs";

// The keys of the calls that run. Error texts and log lines carry none of
// them. A text shorter than 8 characters is no key worth a cut.
const liveKeys = new Map();
const isKey = (key) => typeof key === "string" && key.trim().length >= 8;

function holdKeys(keys) {
  const held = Object.values(keys ?? {}).filter(isKey);
  for (const key of held) liveKeys.set(key, (liveKeys.get(key) ?? 0) + 1);
  return () => {
    for (const key of held) {
      const left = (liveKeys.get(key) ?? 1) - 1;
      if (left > 0) liveKeys.set(key, left);
      else liveKeys.delete(key);
    }
  };
}

function redact(text, keys = []) {
  let out = String(text);
  for (const key of [...liveKeys.keys(), ...Object.values(keys ?? {}).filter(isKey)]) {
    out = out.split(key).join("[redacted]");
  }
  return out;
}

// stdout carries the protocol only: every console line goes to stderr.
const protocolWrite = process.stdout.write.bind(process.stdout);
const toStderr = (...args) => { process.stderr.write(redact(format(...args)) + "\n"); };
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
let fetchPublic = createPublicFetch();

// A user-set base URL replaces the first origin of its provider, as Provider
// net did: base + path and query. The provider classes and the key check use
// this fetch through globalThis.fetch. It never follows a redirect: the 3xx
// answer comes back, so a key never reaches another origin, as x-api-key and
// x-goog-api-key would on a followed cross-origin redirect.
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
  const manual = { ...init, redirect: "manual" };
  if (typeof input === "string" || input instanceof URL) return nativeFetch(rewrite(String(input)), manual);
  if (input && typeof input.url === "string") {
    const target = rewrite(input.url);
    return nativeFetch(target === input.url ? input : new Request(target, input), manual);
  }
  return nativeFetch(input, manual);
};

const running = new Map();

// A new provider object for each call: it holds the key only while the call
// runs, and its usage totals count this call alone.
function provider(id, keys) {
  const entry = PROVIDERS[id];
  if (!entry) throw new Error(`provider not offered: ${id}`);
  return entry.make(String(keys?.[entry.key] ?? ""));
}

const emit = (id, data) => send({ op: "emit", id, data });
const end = (id, data) => send({ op: "end", id, data });

// `keys`: the keys of a call that holds none yet.
function errorText(err, keys = []) {
  if (err && typeof err === "object") {
    const status = typeof err.status === "number" ? err.status : 0;
    return JSON.stringify({ name: String(err.name ?? "Error"), message: redact(err.message ?? err, keys), status });
  }
  return JSON.stringify({ name: "Error", message: redact(err, keys), status: 0 });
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
    end(id, JSON.stringify({ ok: true, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, costUsd: null }));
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
    const added = await runTurn(id, request, p, controller, fetchPublic, (event) => {
      if (!controller.signal.aborted) emit(id, JSON.stringify(event));
    });
    if (controller.signal.aborted) throw controller.signal.reason ?? new Error("cancelled");
    const usage = p.usageTotals ?? {};
    end(id, JSON.stringify({
      ok: true,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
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
  try {
    const ids = Array.isArray(providerIds) ? providerIds : [];
    // async: a provider that throws while it is made fails its own entry.
    const settled = await Promise.allSettled(ids.map(async (pid) => provider(pid, keys).getAvailableLanguageModels()));
    const models = [];
    const errors = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") {
        for (const m of r.value) models.push({ providerId: ids[i], id: m.id, name: m.name ?? m.id });
      } else {
        errors.push({ providerId: ids[i], error: errorText(r.reason) });
      }
    });
    end(id, JSON.stringify({ ok: true, models, errors }));
  } catch (err) {
    end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  }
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

const CONTROL_METHODS = new Set(["approve", "toolResult", "cancel"]);

function dispatch(message) {
  const { method, id } = message;
  const arg = typeof message.arg === "string" && message.arg !== "" ? JSON.parse(message.arg) : null;
  const keys = message.keys ?? {};
  // Each run function ends its call once and never rejects.
  const run = (work) => {
    const release = holdKeys(keys);
    void work().finally(release);
  };
  switch (method) {
    case "chat": run(() => runChat(id, arg, keys)); break;
    case "turn": run(() => runAgentTurn(id, arg, keys)); break;
    case "listModels": run(() => runListModels(id, arg ?? [], keys)); break;
    case "checkKey": run(() => runCheckKey(id, arg ?? {}, keys)); break;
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
      fetchPublic = createPublicFetch({ any: message.publicFetch === "any" });
    } else if (message.op === "call") {
      dispatch(message);
    }
  } catch (err) {
    process.stderr.write(redact(format("provider sidecar:", err), message.keys) + "\n");
    if (message.op === "call" && typeof message.id === "number" && !CONTROL_METHODS.has(message.method)) {
      end(message.id, JSON.stringify({ ok: false, error: errorText(err, message.keys) }));
    }
  }
});
lines.on("close", () => process.exit(0));
process.on("unhandledRejection", (err) => toStderr("provider sidecar: unhandled rejection:", err));
