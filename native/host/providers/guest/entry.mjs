// Entry of the provider guest (design section 7.9). The Host calls
// globalThis.__providers; results go back through globalThis.__host.
// Every provider is created with the placeholder key: Provider net adds the
// real key on the provider's own origins, so no key enters this runtime.
import { OpenAIProvider } from "../../../../packages/runtime/src/providers/openai-provider.ts";
import { AnthropicProvider } from "../../../../packages/runtime/src/providers/anthropic-provider.ts";
import { GeminiProvider } from "../../../../packages/runtime/src/providers/gemini-provider.ts";
import { GroqProvider } from "../../../../packages/runtime/src/providers/groq-provider.ts";
import { answerApproval, runTurn } from "./agent-turn.mjs";

const KEY = "host-injected";

const FACTORIES = {
  openai: () => new OpenAIProvider({ OPENAI_API_KEY: KEY }),
  anthropic: () => new AnthropicProvider({ ANTHROPIC_API_KEY: KEY }),
  gemini: () => new GeminiProvider({ GEMINI_API_KEY: KEY }),
  groq: () => new GroqProvider({ GROQ_API_KEY: KEY })
};

const instances = new Map();
const running = new Map();

function provider(id) {
  let p = instances.get(id);
  if (!p) {
    const make = FACTORIES[id];
    if (!make) throw new Error(`provider not offered: ${id}`);
    p = make();
    instances.set(id, p);
  }
  return p;
}

function errorText(err) {
  if (err && typeof err === "object") {
    const status = typeof err.status === "number" ? err.status : 0;
    return JSON.stringify({
      name: String(err.name ?? "Error"),
      message: String(err.message ?? err),
      status
    });
  }
  return JSON.stringify({ name: "Error", message: String(err), status: 0 });
}

function toMessages(messages) {
  return messages.map((m) => {
    const out = { role: m.role, content: m.content ?? "" };
    if (m.toolCallId) out.toolCallId = m.toolCallId;
    if (m.toolCalls && m.toolCalls.length) {
      out.toolCalls = m.toolCalls.map((c) => ({
        id: c.id,
        name: c.name,
        args: c.args ? JSON.parse(c.args) : {}
      }));
    }
    return out;
  });
}

async function runChat(id, request) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const p = provider(request.providerId);
    const args = {
      model: request.model,
      messages: toMessages(request.messages),
      signal: controller.signal
    };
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
        globalThis.__host.emit(id, JSON.stringify({ kind: item.thinking ? "thinking" : "text", text: item.content }));
      } else if (item && item.type === undefined && typeof item.name === "string") {
        globalThis.__host.emit(id, JSON.stringify({
          kind: "toolCall",
          id: String(item.id ?? ""),
          name: item.name,
          args: JSON.stringify(item.args ?? {})
        }));
      }
    }
    const usage = p.usageTotals ?? {};
    globalThis.__host.end(id, JSON.stringify({
      ok: true,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      costUsd: null // the guest has no price tables (trims.mjs)
    }));
  } catch (err) {
    if (controller.signal.aborted) globalThis.__host.end(id, JSON.stringify({ ok: false, cancelled: true }));
    else globalThis.__host.end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  } finally {
    running.delete(id);
  }
}

async function runAgentTurn(id, request) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const p = provider(request.providerId);
    const before = { ...(p.usageTotals ?? {}) };
    const added = await runTurn(id, request, p, controller, (event) => {
      if (!controller.signal.aborted) globalThis.__host.emit(id, JSON.stringify(event));
    });
    if (controller.signal.aborted) throw controller.signal.reason ?? new Error("cancelled");
    const usage = p.usageTotals ?? {};
    globalThis.__host.end(id, JSON.stringify({
      ok: true,
      inputTokens: (usage.inputTokens ?? 0) - (before.inputTokens ?? 0),
      outputTokens: (usage.outputTokens ?? 0) - (before.outputTokens ?? 0),
      costUsd: null,
      added
    }));
  } catch (err) {
    if (controller.signal.aborted) globalThis.__host.end(id, JSON.stringify({ ok: false, cancelled: true }));
    else globalThis.__host.end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  } finally {
    running.delete(id);
  }
}

async function runListModels(id, providerIds) {
  const settled = await Promise.allSettled(
    providerIds.map((pid) => provider(pid).getAvailableLanguageModels())
  );
  const models = [];
  const errors = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") {
      for (const m of r.value) models.push({ providerId: providerIds[i], id: m.id, name: m.name ?? m.id });
    } else {
      errors.push({ providerId: providerIds[i], error: errorText(r.reason) });
    }
  });
  globalThis.__host.end(id, JSON.stringify({ ok: true, models, errors }));
}

// One authenticated models list per vendor, for the key check of the Host.
// The placeholder stands in the auth header; Provider net puts the key there.
const KEY_CHECKS = {
  openai: { url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${KEY}` } },
  anthropic: {
    url: "https://api.anthropic.com/v1/models",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01" }
  },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/models", headers: { "x-goog-api-key": KEY } },
  groq: { url: "https://api.groq.com/openai/v1/models", headers: { authorization: `Bearer ${KEY}` } }
};

async function runCheckKey(id, request) {
  try {
    const check = KEY_CHECKS[request.providerId];
    if (!check) throw new Error(`provider not offered: ${request.providerId}`);
    const response = await fetch(check.url, { headers: check.headers });
    await response.body?.cancel();
    globalThis.__host.end(id, JSON.stringify({ ok: true, status: response.status }));
  } catch (err) {
    globalThis.__host.end(id, JSON.stringify({ ok: false, error: errorText(err) }));
  }
}

globalThis.__providers = {
  offered: () => JSON.stringify(Object.keys(FACTORIES)),
  chat: (id, json) => { void runChat(id, JSON.parse(json)); },
  turn: (id, json) => { void runAgentTurn(id, JSON.parse(json)); },
  listModels: (id, json) => { void runListModels(id, JSON.parse(json)); },
  checkKey: (id, json) => { void runCheckKey(id, JSON.parse(json)); },
  approve: (id, json) => { answerApproval(id, JSON.parse(json)); },
  cancel: (id) => { running.get(id)?.abort(); }
};
