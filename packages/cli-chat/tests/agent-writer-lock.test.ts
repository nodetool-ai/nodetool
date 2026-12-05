import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  tryAcquireWriterLock,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { closeLocalDb } from "@nodetool-ai/cli-local/local-db";

const { mockBuildConfiguredProviders, mockCreateProvider, mockProcessChat } = vi.hoisted(() => ({
  mockBuildConfiguredProviders: vi.fn(async () => ({})),
  mockCreateProvider: vi.fn(async () => ({ id: "mock-provider" })),
  mockProcessChat: vi.fn()
}));

vi.mock("@nodetool-ai/cli-providers", () => ({
  createProvider: mockCreateProvider,
  buildConfiguredProviders: mockBuildConfiguredProviders,
  resolveDefaultModel: vi.fn(async () => "test-model"),
  sessionDefaultProvider: vi.fn(() => undefined)
}));
vi.mock("@nodetool-ai/cli-execution/node-registry", () => ({
  buildFullRegistry: vi.fn(async () => ({}))
}));
vi.mock("@nodetool-ai/chat", () => ({
  processChat: mockProcessChat
}));
vi.mock("@nodetool-ai/execution", () => ({
  attachRunCostLedger: vi.fn(() => {
    const fn = (() => undefined) as (() => void) & { settled: () => Promise<void> };
    fn.settled = async () => undefined;
    return fn;
  })
}));
vi.mock("../src/agent-toolbelt.js", () => ({
  buildCliToolbelt: vi.fn(() => [])
}));
vi.mock("../src/chat-codeact.js", () => ({
  applySystemPrompt: vi.fn(),
  buildCliAgentBelt: vi.fn(() => []),
  createCliCodeActTurn: vi.fn(() => ({ systemPrompt: "sys", tools: [] })),
  loadCliSkillCatalog: vi.fn(async () => [])
}));
vi.mock("../src/chat-context.js", () => ({
  createChatContext: vi.fn(async () => ({
    userId: "1",
    registerProvider: vi.fn(),
    set: vi.fn()
  }))
}));
vi.mock("@nodetool-ai/cli-execution/run-budget", () => ({
  createCliRunBudget: vi.fn(async () => ({})),
  budgetStopReason: vi.fn(() => null),
  budgetSummaryLine: vi.fn(() => "budget ok")
}));
vi.mock("../src/permission-gate.js", () => ({
  createCliPermissionGate: vi.fn(() => ({})),
  parsePermissionMode: vi.fn(() => "auto"),
  PERMISSION_MODE_NAMES: ["auto"]
}));

describe("nodetool agent run writer.lock routing (A1R5-2)", () => {
  let tempDir: string | null = null;
  let heldLock: WriterLockHandle | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    mockBuildConfiguredProviders.mockClear();
    mockCreateProvider.mockClear();
    mockProcessChat.mockReset();
    await closeLocalDb().catch(() => undefined);
    if (heldLock) {
      await heldLock.release().catch(() => undefined);
      heldLock = null;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("leaves SQLite unopened on writer.lock conflict (env-key fallback), then acquires and releases cleanly when uncontended", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-chat-agent-lock-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    const dbPath = join(dbDir, "agent.sqlite3");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);

    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);

    const { runAgentCommand } = await import("../src/commands/agent.js");

    // 1. While another writer holds writer.lock, `agent run` falls back to env vars with DB completely unopened
    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "server-holder",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    mockProcessChat.mockImplementationOnce(async ({ messages }: { messages: Array<{ role: string; content: string }> }) => {
      messages.push({ role: "assistant", content: "fallback answer" });
    });

    const fallbackCode = await runAgentCommand({
      provider: "openai",
      model: "gpt-test",
      objective: "say hello",
      workspace: tempDir
    });
    expect(fallbackCode).toBe(0);
    // DB must NOT have been created or opened while writer.lock was held
    expect(existsSync(dbPath)).toBe(false);

    // 2. Once writer.lock is released, `agent run` acquires it for the run and releases it in finally
    await heldLock!.release();
    heldLock = null;

    let lockHeldDuringAgentRun = false;
    mockProcessChat.mockImplementationOnce(async ({ messages }: { messages: Array<{ role: string; content: string }> }) => {
      lockHeldDuringAgentRun = (await tryAcquireWriterLock(dbDir, "probe-during-agent")) === null;
      messages.push({ role: "assistant", content: "locked answer" });
    });

    const okCode = await runAgentCommand({
      provider: "openai",
      model: "gpt-test",
      objective: "say hello again",
      workspace: tempDir
    });
    expect(okCode).toBe(0);
    expect(lockHeldDuringAgentRun).toBe(true);
    expect(existsSync(dbPath)).toBe(true);

    // Lock must be released before runAgentCommand returned
    const afterLock = await tryAcquireWriterLock(dbDir, "probe-after-agent");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();
  }, 30_000);
});
