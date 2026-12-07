/**
 * The checks of a chat turn read its store port and nothing else
 * (docs/plans/native-apps/sidecar.md, section 5): credits, spend limits,
 * operator settings, saved tool rules, external MCP servers, provider keys
 * and the run trace. The model functions those checks used to call refuse
 * here, so a turn that still reached one fails.
 *
 * A store that is local spends with no limit. One that is not local and
 * lacks the spend reads refuses the spend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { initTestDb, Message, Secret, Setting } from "@nodetool-ai/models";
import { BaseProvider } from "@nodetool-ai/runtime";
import type {
  Message as ProviderMessage,
  ProcessingContextModelInterfaces,
  ProviderStreamItem
} from "@nodetool-ai/runtime";
import { closeExternalMcpPools } from "../src/external-mcp.js";
import { forgetQuota } from "../src/quota-gate.js";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";
import { makeChatTurnHarness } from "./chat-turn-test-harness.js";

const reached = vi.hoisted(() => [] as string[]);

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const refuse = (name: string) => () => {
    reached.push(name);
    throw new Error(`The turn reached models.${name}`);
  };
  return {
    ...actual,
    checkCredits: refuse("checkCredits"),
    getEffectiveQuota: refuse("getEffectiveQuota"),
    getEffectivePermissions: refuse("getEffectivePermissions"),
    getUserAccount: refuse("getUserAccount"),
    providerKeySource: refuse("providerKeySource"),
    quotaUsage: refuse("quotaUsage"),
    getSecret: refuse("getSecret"),
    registerRunTrace: refuse("registerRunTrace"),
    registerRunTraceParent: refuse("registerRunTraceParent"),
    registerRunTraceParents: refuse("registerRunTraceParents"),
    setRunTraceRoot: refuse("setRunTraceRoot"),
    settleRunTrace: refuse("settleRunTrace")
  };
});

/** Make a static method of a model class refuse, as the mocked functions do. */
function refuseStatic(name: string, spy: { mockImplementation(fn: () => never): unknown }): void {
  spy.mockImplementation(() => {
    reached.push(name);
    throw new Error(`The turn reached models.${name}`);
  });
}

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const MCP_SECRET = "sk-live-store-port";
const ENV_KEYS = [
  "NODETOOL_NODE_PROFILE",
  "NODETOOL_ENV",
  "SUPABASE_URL",
  "SUPABASE_KEY",
  "NODETOOL_ALLOW_STDIO_MCP",
  "ADMIN_USER_IDS"
] as const;

/** Answers "ok". */
class OkProvider extends BaseProvider {
  readonly provider = "nodetool";

  async generateMessage(): Promise<ProviderMessage> {
    return { role: "assistant", content: "unused" };
  }

  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    yield { type: "chunk", content: "ok", done: true };
  }
}

/** The check methods of the port, in memory, with every call recorded. */
function memoryChecks(calls: Array<{ method: string; key?: string }>) {
  const note = (method: string, key?: string) => calls.push({ method, key });
  const registration = (sourceId: string) => ({
    id: "a".repeat(32),
    user_id: "1",
    kind: "chat" as const,
    source_id: sourceId,
    parent_run_id: null,
    trace_id: "b".repeat(32),
    root_span_id: null,
    origin: "ui" as const,
    status: "running" as const,
    started_at: new Date().toISOString(),
    ended_at: null,
    cost_usd: null,
    error: null,
    content_expired: 0,
    truncated: 0,
    incomplete: 0,
    parents: []
  });
  const checks: ProcessingContextModelInterfaces = {
    isLocal: false,
    checkCredits: async () => {
      note("checkCredits");
      return { allowed: true };
    },
    getSpendPermissions: async () => {
      note("getSpendPermissions");
      return { use_llm: true, generate_media: true, use_server_keys: true };
    },
    getSpendQuota: async () => {
      note("getSpendQuota");
      return { period: "day", tokenLimit: 1_000, mediaUsdLimit: null };
    },
    getSpendUsage: async () => {
      note("getSpendUsage");
      return { tokens: 0, mediaUsd: 0 };
    },
    getProviderKeySource: async () => {
      note("getProviderKeySource");
      return "server";
    },
    isAdmin: async () => {
      note("isAdmin");
      return true;
    },
    listToolRules: async () => {
      note("listToolRules");
      return [];
    },
    setToolRule: async () => {
      note("setToolRule");
      return [];
    },
    getSetting: async ({ key }) => {
      note("getSetting", key);
      if (key !== "EXTERNAL_MCP_SERVERS") return null;
      return JSON.stringify([
        {
          id: "fake",
          name: "fake",
          enabled: true,
          transport: {
            type: "stdio",
            command: process.execPath,
            args: [FIXTURE],
            env: { FAKE_TOKEN: "${MCP_FAKE_TOKEN}" }
          }
        }
      ]);
    },
    getStoredSecret: async ({ key }) => {
      note("getStoredSecret", key);
      return key === "MCP_FAKE_TOKEN" ? MCP_SECRET : null;
    },
    getSecret: async ({ key }) => {
      note("getSecret", key);
      return null;
    },
    registerRunTrace: async ({ run }) => {
      note("registerRunTrace");
      return registration(run.sourceId);
    },
    getRunTrace: async () => {
      note("getRunTrace");
      return null;
    },
    setRunTraceRoot: async () => {
      note("setRunTraceRoot");
    },
    registerRunTraceParents: async () => {
      note("registerRunTraceParents");
    },
    settleRunTrace: async () => {
      note("settleRunTrace");
    }
  };
  return checks;
}

/** The server's store with the check methods left out. */
function withoutChecks(): ProcessingContextModelInterfaces {
  const store: ProcessingContextModelInterfaces = { ...serverModelInterfaces() };
  for (const method of Object.keys(memoryChecks([]))) {
    delete store[method as keyof ProcessingContextModelInterfaces];
  }
  return store;
}

async function turn(
  threadId: string,
  store: ProcessingContextModelInterfaces
): Promise<{ errors: string[]; replied: boolean }> {
  const harness = makeChatTurnHarness({
    session: { resolveProvider: async () => new OkProvider() },
    deps: { store }
  });
  await harness.handler.handleChatMessage({
    thread_id: threadId,
    role: "user",
    content: "paint the wall",
    provider: "nodetool",
    model: "managed-model"
  });
  const [rows] = await Message.paginate(threadId, { limit: 100 });
  return {
    errors: harness.session
      .messagesOfType("error")
      .map((message) => String(message.message)),
    replied: rows.some((row) => row.role === "assistant" && row.content === "ok")
  };
}

describe("the checks of a chat turn on the store port", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    initTestDb();
    forgetQuota();
    reached.length = 0;
    refuseStatic("Setting.find", vi.spyOn(Setting, "find"));
    refuseStatic("Setting.upsert", vi.spyOn(Setting, "upsert"));
    refuseStatic("Secret.find", vi.spyOn(Secret, "find"));
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeExternalMcpPools();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("reads credits, limits, settings, tool rules, MCP secrets and the trace from the store", async () => {
    const calls: Array<{ method: string; key?: string }> = [];
    const result = await turn("t-checks-port", {
      ...serverModelInterfaces(),
      ...memoryChecks(calls)
    });
    expect(result.errors).toEqual([]);
    expect(result.replied).toBe(true);
    expect(reached).toEqual([]);
    const methods = new Set(calls.map((call) => call.method));
    for (const method of [
      "checkCredits",
      "getSpendPermissions",
      "getSpendQuota",
      "getSpendUsage",
      "getProviderKeySource",
      "isAdmin",
      "listToolRules",
      "registerRunTrace",
      "registerRunTraceParents",
      "settleRunTrace"
    ]) {
      expect(methods, method).toContain(method);
    }
    const keys = calls.map((call) => `${call.method}:${call.key ?? ""}`);
    expect(keys).toContain("getSetting:NODETOOL_AGENT_MAX_TURNS");
    expect(keys).toContain("getSetting:NODETOOL_CHAT_COMPACTION_TOKENS");
    expect(keys).toContain("getSetting:EXTERNAL_MCP_SERVERS");
    expect(keys).toContain("getStoredSecret:MCP_FAKE_TOKEN");
  }, 30_000);

  it("spends with no limit on a local store that keeps none of the checks", async () => {
    const result = await turn("t-checks-local", { ...withoutChecks(), isLocal: true });
    expect(result.errors).toEqual([]);
    expect(result.replied).toBe(true);
    expect(reached).toEqual([]);
  });

  it("refuses managed spend on a store that is not local and keeps no credits", async () => {
    const result = await turn("t-checks-unmetered", withoutChecks());
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("keeps no credit balance");
    expect(result.replied).toBe(false);
    expect(reached).toEqual([]);
  });

  it("refuses spend under limits that a store that is not local cannot read", async () => {
    const calls: Array<{ method: string; key?: string }> = [];
    const { getSpendUsage: _usage, ...checks } = memoryChecks(calls);
    const result = await turn("t-checks-unlimited", {
      ...withoutChecks(),
      ...checks
    });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("cannot check your spend limits");
    expect(result.replied).toBe(false);
    expect(reached).toEqual([]);
  });
});
