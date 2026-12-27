/**
 * Tests for src/stdin.ts
 *
 * Tests slash-command handling, direct chat, WebSocket chat, and agent mode
 * by mocking readline.createInterface and all external dependencies.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  DIRECT_TOOL_NAMES as DIRECT_TOOL_NAMES_STUB,
  ProcessingContext as ProcessingContextStub
} from "../../cli-common/tests/__stubs__/nodetool.js";

// ─── Top-level mocks (hoisted by vitest) ─────────────────────────────────────

// Controllable readline mock — each test sets _nextLines before calling runStdinMode
let _nextLines: string[] = [];

vi.mock("node:readline", () => ({
  default: {
    createInterface: vi.fn(() => ({
      [Symbol.asyncIterator]: async function* () {
        for (const line of _nextLines) yield line;
      }
    }))
  },
  createInterface: vi.fn(() => ({
    [Symbol.asyncIterator]: async function* () {
      for (const line of _nextLines) yield line;
    }
  }))
}));

vi.mock("@nodetool-ai/models", () => ({
  getSecret: vi.fn(async () => null),
  // Asset services install their file mover here when they load.
  setAssetFileMover: vi.fn()
}));

vi.mock("@nodetool-ai/runtime", () => ({
  // The shared stub's context, not a bare class: the chat context wires asset
  // persistence onto it, so a context without `setModelInterfaces` fails the
  // turn before `processChat` is ever reached.
  ProcessingContext: ProcessingContextStub,
  FileStorageAdapter: class {
    constructor(_root?: string) {}
  },
  // The chat context builds the run's workspace from the --workspace path.
  createLocalWorkspace: (dir: string) => ({ localDir: dir }),
  // This mock replaces the shared stub wholesale, so re-state the other
  // exports the CodeAct wiring and the turn budget read.
  DIRECT_TOOL_NAMES: DIRECT_TOOL_NAMES_STUB,
  RUN_BUDGET_CONTEXT_KEY: "nodetool_run_budget",
  createRunBudget: () => ({
    turns: { reserve: () => ({}), commit: () => {}, spentUsd: 0 },
    deadline: { at: Infinity, remainingMs: () => Infinity, expired: () => false },
    concurrency: {
      permits: 1,
      acquire: async () => () => {}
    },
    turnCount: { max: 1, current: 0, increment: () => true },
    exhausted: null
  })
}));

vi.mock("@nodetool-ai/chat", () => ({
  processChat: vi.fn(
    async (_opts: {
      userInput: string;
      messages: unknown[];
      model: string;
      provider: unknown;
      context: unknown;
      tools: unknown[];
      callbacks: { onChunk: (t: string) => void };
    }) => {
      _opts.callbacks.onChunk("response");
    }
  )
}));

vi.mock("@nodetool-ai/agents", async () => ({
  mergeSystemSkills: () => [],
  formatSkillCatalogForPrompt: () => "",
  setDocumentBackendPortResolver: vi.fn(),
  // The permission ladder is the real one: the session's gate is built from
  // it, and a second copy of the classification map is the thing A2 exists to
  // prevent.
  ...(await import("../../agents/src/tools/tool-permissions.js")),
  // The gate contract now lives in runtime, which this suite stubs; the real
  // module goes last so the stubbed re-export cannot shadow it.
  ...(await import("../../runtime/src/permission-gate.js")),
  EXECUTE_CODE_TOOL_NAME: "execute_code",
  PERMISSION_GATE_CONTEXT_KEY: "nodetool_permission_gate",
  capabilityRunForLegacyTool: () => undefined,
  gateLegacyTools: (tools: unknown[]) => tools,
  Tool: class {
    name = "";
    description = "";
    get inputSchema() {
      return { type: "object", properties: {} };
    }
    async process() {
      return null;
    }
    static async executeTool(
      tool: { process: (c: unknown, p: unknown) => Promise<unknown> },
      context: unknown,
      params: unknown
    ) {
      return tool.process(context, params);
    }
  },
  createChatCodeActSession: (_options: unknown) => ({
    providerTool: {
      name: "execute_code",
      description: "Execute a JavaScript action in the sandbox.",
      inputSchema: { type: "object", properties: { code: { type: "string" } } }
    },
    systemPromptSection: "CODEACT CONTRACT",
    executeAction: async () => JSON.stringify({ ok: true }),
    toolCallCount: () => 0
  }),
  Agent: class {
    constructor(public opts: unknown) {}
    // eslint-disable-next-line @typescript-eslint/require-await
    async *execute(_ctx?: unknown) {}
  },
  // The delegation tools reach the belt as capabilities now; the CLI names
  // them, so the mock answers by name.
  UNGATED: { mode: "auto", sessionAllow: new Set<string>() },
  // stdin.ts constructs one registry per turn and hands it to the runtime;
  // nothing in these tests reads it.
  BackgroundSubtaskRegistry: class {},
  // A representative belt: one core tool (goes top level beside
  // `execute_code`), one sandbox-only tool, and `view_image` — the one channel
  // that puts pixels in front of the model, which the turn appends only when
  // it finds it on the belt.
  getBuiltinTools: () =>
    ["read_file", "critique_image", "view_image"].map((name) => ({
      name,
      description: `stub ${name}`,
      inputSchema: { type: "object" },
      toProviderTool() {
        return {
          name: this.name,
          description: this.description,
          inputSchema: this.inputSchema
        };
      },
      async process() {
        return null;
      }
    })),
  createCapabilityRun: (options: unknown) => options,
  toolForCapabilityName: (name: string) => ({
    name,
    description: `stub ${name}`,
    inputSchema: { type: "object" },
    toProviderTool() {
      return {
        name: this.name,
        description: this.description,
        inputSchema: this.inputSchema
      };
    },
    async process() {
      return null;
    }
  })
}));

// The belt is the server's: builtins plus the platform tools. The platform
// half pulls in the websocket package, so the suite answers with the builtins.
const ledgers: Array<{ options: Record<string, unknown>; settled: boolean; detached: boolean }> = [];
vi.mock("@nodetool-ai/execution", () => ({
  attachRunCostLedger: (_context: unknown, options: Record<string, unknown>) => {
    const entry = { options, settled: false, detached: false };
    ledgers.push(entry);
    return Object.assign(
      () => {
        entry.detached = true;
      },
      {
        settled: async () => {
          entry.settled = true;
        }
      }
    );
  }
}));

// The chat context's asset persistence loads the folder service, which this
// file's wholesale `models` and `runtime` mocks cannot back.
vi.mock("@nodetool-ai/execution/service", () => ({}));

vi.mock("../src/agent-toolbelt.js", async () => {
  const agents = await import("@nodetool-ai/agents");
  return { buildCliToolbelt: () => agents.getBuiltinTools() };
});

let _mockChatSpy = vi.fn();
let _mockCancelJobSpy = vi.fn();
let _mockGetStatusSpy = vi.fn();
let _mockStopSpy = vi.fn();
let _mockRespondToolApprovalSpy = vi.fn();
let _mockRespondPlanApprovalSpy = vi.fn();
let _mockRespondSecretRequestSpy = vi.fn();
let _mockRespondToolResultSpy = vi.fn();
/** What the next WebSocket chat turn streams; null keeps the default reply. */
let _nextChatEvents: Array<Record<string, unknown>> | null = null;

vi.mock("../src/websocket-client.js", () => ({
  WebSocketChatClient: class {
    constructor(_url: string) {}
    async connect() {}
    disconnect() {}
    async *chat(
      ...args: unknown[]
    ): AsyncGenerator<Record<string, unknown>> {
      _mockChatSpy(...args);
      if (_nextChatEvents) {
        yield* _nextChatEvents;
        return;
      }
      yield { type: "chunk", content: "ws-response" };
      yield { type: "done" };
    }
    async *runJob(_opts: unknown): AsyncGenerator<{ type: string }> {
      yield { type: "job_update", status: "completed" };
      yield { type: "done" };
    }
    async *reconnectJob(_id: string): AsyncGenerator<{ type: string }> {
      yield { type: "job_update", status: "completed" };
      yield { type: "done" };
    }
    cancelJob(id: string) {
      _mockCancelJobSpy(id);
    }
    getStatus(id?: string) {
      _mockGetStatusSpy(id);
    }
    stop(threadId?: string) {
      _mockStopSpy(threadId);
    }
    respondToolApproval(approvalId: string, decision: string) {
      _mockRespondToolApprovalSpy(approvalId, decision);
    }
    respondPlanApproval(
      approvalId: string,
      decision: string,
      feedback?: string
    ) {
      _mockRespondPlanApprovalSpy(approvalId, decision, feedback);
    }
    respondSecretRequest(approvalId: string, status: string) {
      _mockRespondSecretRequestSpy(approvalId, status);
    }
    respondToolResult(
      id: string,
      threadId: string,
      result: unknown,
      ok?: boolean
    ) {
      _mockRespondToolResultSpy(id, threadId, result, ok);
    }
  }
}));

vi.mock("@nodetool-ai/cli-providers", () => ({
  createProvider: vi.fn(async () => ({ id: "openai" })),
  WebSocketProvider: class {
    constructor(_client: unknown, _model: string, _provider: string) {}
  }
}));

// ─── Captured I/O helpers ─────────────────────────────────────────────────────

let stdoutLines: string[];
let stderrLines: string[];

function captureIO() {
  stdoutLines = [];
  stderrLines = [];
  vi.spyOn(process.stdout, "write").mockImplementation((data: unknown) => {
    stdoutLines.push(String(data));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((data: unknown) => {
    stderrLines.push(String(data));
    return true;
  });
}

function releaseIO() {
  vi.restoreAllMocks();
}

// ─── Import runStdinMode once ─────────────────────────────────────────────────

import { runStdinMode } from "../src/stdin.js";

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("runStdinMode — empty / whitespace input", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("completes without error when all lines are empty", async () => {
    _nextLines = ["", "   ", "\t"];
    await expect(
      runStdinMode({
        provider: "openai",
        model: "gpt-4o",
        workspaceDir: "/tmp"
      })
    ).resolves.toBe(0);
  });
});

describe("runStdinMode — slash commands without wsUrl", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("names --url for a WebSocket-only command", async () => {
    _nextLines = ["/status"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp"
    });
    expect(stderrLines.join("")).toContain("/status requires --url");
  });

  it("answers /help with the commands direct mode accepts", async () => {
    _nextLines = ["/help"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp"
    });
    const help = stdoutLines.join("");
    expect(help).toContain("/compact");
    expect(help).not.toContain("/run");
  });

  it("compacts the conversation with /compact and keeps only the summary", async () => {
    const { processChat } = await import("@nodetool-ai/chat");
    const { createProvider } = await import("@nodetool-ai/cli-providers");
    const prompts: string[] = [];
    vi.mocked(createProvider).mockResolvedValueOnce({
      id: "openai",
      async *generateMessagesTraced(request: {
        messages: Array<{ content: string }>;
      }) {
        prompts.push(request.messages[0]!.content);
        yield { type: "chunk", content: "SUMMARY" };
      }
    } as never);
    const seen: unknown[][] = [];
    vi.mocked(processChat).mockImplementation(async (options) => {
      seen.push([...options.messages]);
      options.messages.push(
        { role: "user", content: options.userInput },
        { role: "assistant", content: "reply" }
      );
      return options.messages;
    });
    _nextLines = ["first question", "/compact keep the file names", "next"];
    try {
      await expect(
        runStdinMode({ provider: "openai", model: "gpt-4o", workspaceDir: "/tmp" })
      ).resolves.toBe(0);
    } finally {
      vi.mocked(processChat).mockReset();
    }
    expect(prompts[0]).toContain("keep the file names");
    expect(prompts[0]).toContain("first question");
    expect(stderrLines.join("")).toContain("Conversation compacted");
    // The next turn starts from the summary, not the full exchange.
    expect(JSON.stringify(seen[1])).toContain("SUMMARY");
    expect(JSON.stringify(seen[1])).not.toContain("first question");
  });
});

describe("runStdinMode — /help command", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("writes available commands list to stdout", async () => {
    _nextLines = ["/help"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stdoutLines.some((s) => s.includes("Available commands"))).toBe(
      true
    );
  });
});

describe("runStdinMode — /stop command", () => {
  beforeEach(() => {
    _mockStopSpy = vi.fn();
    captureIO();
  });
  afterEach(releaseIO);

  it("calls stop() and writes 'Stop requested' to stderr", async () => {
    _nextLines = ["/stop"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Stop requested"))).toBe(true);
  });
});

describe("runStdinMode — /cancel command", () => {
  beforeEach(() => {
    _mockCancelJobSpy = vi.fn();
    captureIO();
  });
  afterEach(releaseIO);

  it("calls cancelJob and writes confirmation to stderr", async () => {
    _nextLines = ["/cancel job-abc"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(_mockCancelJobSpy).toHaveBeenCalledWith("job-abc");
    expect(stderrLines.some((s) => s.includes("job-abc"))).toBe(true);
  });

  it("writes usage hint when job_id is missing", async () => {
    _nextLines = ["/cancel"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Usage:"))).toBe(true);
    expect(_mockCancelJobSpy).not.toHaveBeenCalled();
  });
});

describe("runStdinMode — /reconnect command", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("writes reconnection message to stderr", async () => {
    _nextLines = ["/reconnect job-xyz"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("job-xyz"))).toBe(true);
  });

  it("writes usage hint when job_id is missing", async () => {
    _nextLines = ["/reconnect"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Usage:"))).toBe(true);
  });
});

describe("runStdinMode — /status command", () => {
  beforeEach(() => {
    _mockGetStatusSpy = vi.fn();
    captureIO();
  });
  afterEach(releaseIO);

  it("calls getStatus(jobId) and writes message to stderr", async () => {
    _nextLines = ["/status job-s1"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(_mockGetStatusSpy).toHaveBeenCalledWith("job-s1");
    expect(stderrLines.some((s) => s.includes("job-s1"))).toBe(true);
  });

  it("calls getStatus() with no arg for all jobs", async () => {
    _nextLines = ["/status"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(_mockGetStatusSpy).toHaveBeenCalledWith(undefined);
  });
});

describe("runStdinMode — /compact over WebSocket", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("says the server keeps remote context instead of 'Unknown command'", async () => {
    _nextLines = ["/compact"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.join("")).toContain("The server keeps remote context");
    expect(stderrLines.join("")).not.toContain("Unknown command");
  });
});

describe("runStdinMode — unknown command", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("writes 'Unknown command' to stderr", async () => {
    _nextLines = ["/notacommand"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Unknown command"))).toBe(true);
  });
});

describe("runStdinMode — direct provider chat", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("calls processChat for regular messages without wsUrl", async () => {
    const { processChat } = await import("@nodetool-ai/chat");
    (processChat as ReturnType<typeof vi.fn>).mockClear();
    _nextLines = ["Hello AI"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp"
    });
    expect(processChat).toHaveBeenCalled();
  });

  it("records the turn's generations in the cost ledger", async () => {
    // A generation in a chat turn emits prediction messages on the turn's
    // context. Without a ledger on it, none reached `costs list`.
    ledgers.length = 0;
    _nextLines = ["Hello AI"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp"
    });
    expect(ledgers).toHaveLength(1);
    expect(ledgers[0]).toMatchObject({
      options: { workflowId: null },
      settled: true,
      detached: true
    });
  });

  it("runs the turn in CodeAct — the provider sees execute_code and the core tools, not the whole belt", async () => {
    const { processChat } = await import("@nodetool-ai/chat");
    (processChat as ReturnType<typeof vi.fn>).mockClear();
    _nextLines = ["Hello AI"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp"
    });
    const call = (processChat as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      tools: Array<{ name: string }>;
      messages: Array<{ role: string; content: string }>;
    };
    // The split: core tools ride alongside `execute_code` (`run_subtask` from
    // the delegation pair, `read_file` off the belt), and `view_image` is
    // appended because pixels have no other channel. `critique_image` is on
    // the same belt and is absent here — a non-core tool stays inside the
    // sandbox, reachable by import rather than as a provider tool.
    expect(call.tools.map((t) => t.name)).toEqual([
      "execute_code",
      "run_subtask",
      "read_file",
      "view_image"
    ]);
    expect(call.messages[0]).toEqual({
      role: "system",
      content: "CODEACT CONTRACT"
    });
  });
});

describe("runStdinMode — WebSocket chat", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("writes chunk content to stdout when using wsUrl", async () => {
    _nextLines = ["Hello WS"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stdoutLines.some((s) => s.includes("ws-response"))).toBe(true);
  });

  it("resolves 0 when every turn is answered", async () => {
    _nextLines = ["Hello WS"];
    const code = await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(code).toBe(0);
  });

  // A server-side failure (bad key, dropped socket) used to print `Error:` and
  // still exit 0, so a script could not tell it from an answer.
  it("resolves 1 when the server reports an error for a turn", async () => {
    _nextLines = ["Hello WS"];
    _nextChatEvents = [{ type: "error", message: "provider rejected the key" }];
    try {
      const code = await runStdinMode({
        provider: "openai",
        model: "gpt-4o",
        workspaceDir: "/tmp",
        wsUrl: "ws://test"
      });
      expect(code).toBe(1);
      expect(stderrLines.join("")).toContain("provider rejected the key");
    } finally {
      _nextChatEvents = null;
    }
  });

  it("sends --permission-mode to the server, which holds the gate", async () => {
    _mockChatSpy = vi.fn();
    _nextLines = ["Hello WS"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test",
      permissionMode: "auto"
    });
    expect(_mockChatSpy).toHaveBeenCalledWith(
      "Hello WS",
      expect.any(String),
      "gpt-4o",
      "openai",
      undefined,
      { permissionMode: "auto" }
    );
  });

  it("answers approval, secret, and client-tool requests in piped mode instead of deadlocking", async () => {
    _mockRespondToolApprovalSpy = vi.fn();
    _mockRespondPlanApprovalSpy = vi.fn();
    _mockRespondSecretRequestSpy = vi.fn();
    _mockRespondToolResultSpy = vi.fn();
    _nextLines = ["Do work"];
    _nextChatEvents = [
      {
        type: "tool_approval_request",
        approvalId: "a1",
        threadId: "t1",
        toolName: "delete_file",
        category: "write",
        message: "Delete file",
        description: "",
        args: { path: "x" }
      },
      {
        type: "plan_approval_request",
        approvalId: "p1",
        threadId: "t1",
        plan: { title: "Ship release", tasks: [] }
      },
      {
        type: "secret_request",
        approvalId: "s1",
        threadId: "t1",
        key: "OPENAI_API_KEY",
        description: null,
        reason: null,
        helpUrl: null
      },
      {
        type: "client_tool_call",
        id: "ui1",
        name: "ui_open",
        args: {},
        threadId: "t1"
      },
      { type: "done" }
    ];
    try {
      const code = await runStdinMode({
        provider: "openai",
        model: "gpt-4o",
        workspaceDir: "/tmp",
        wsUrl: "ws://test"
      });
      expect(code).toBe(0);
      expect(_mockRespondToolApprovalSpy).toHaveBeenCalledWith("a1", "deny");
      expect(_mockRespondPlanApprovalSpy).toHaveBeenCalledWith(
        "p1",
        "reject",
        expect.stringContaining("Non-interactive")
      );
      expect(_mockRespondSecretRequestSpy).toHaveBeenCalledWith(
        "s1",
        "declined"
      );
      expect(_mockRespondToolResultSpy).toHaveBeenCalledWith(
        "ui1",
        "t1",
        expect.objectContaining({
          error: expect.stringContaining("ui_open")
        }),
        false
      );
      const errOut = stderrLines.join("");
      expect(errOut).toContain("delete_file");
      expect(errOut).toContain("Ship release");
      expect(errOut).toContain("OPENAI_API_KEY");
      expect(errOut).toContain("ui_open");
    } finally {
      _nextChatEvents = null;
    }
  });

  it("writes unstreamed assistant_message text to stdout and attachments to stderr", async () => {
    _nextLines = ["Draw a cat"];
    _nextChatEvents = [
      {
        type: "assistant_message",
        text: "Stopped: budget reached",
        content: [
          { type: "text", text: "Stopped: budget reached" },
          {
            type: "image_url",
            image: { asset_id: "1234567890abcdef1234567890abcdef" }
          }
        ]
      },
      { type: "done" }
    ];
    try {
      const code = await runStdinMode({
        provider: "openai",
        model: "gpt-4o",
        workspaceDir: "/tmp",
        wsUrl: "ws://test"
      });
      expect(code).toBe(0);
      expect(stdoutLines.join("")).toContain("Stopped: budget reached");
      expect(stderrLines.join("")).toContain(
        "asset://1234567890abcdef1234567890abcdef"
      );
    } finally {
      _nextChatEvents = null;
    }
  });
});

describe("runStdinMode — /run command", () => {
  beforeEach(captureIO);
  afterEach(releaseIO);

  it("writes 'Running workflow' to stderr", async () => {
    _nextLines = ["/run my-workflow"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("my-workflow"))).toBe(true);
  });

  it("writes usage hint when workflow_id is missing", async () => {
    _nextLines = ["/run"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Usage:"))).toBe(true);
  });

  it("passes JSON params through with the spacing inside their strings", async () => {
    const { WebSocketChatClient } = await import("../src/websocket-client.js");
    const runJob = vi.spyOn(WebSocketChatClient.prototype, "runJob");
    _nextLines = ['/run wf1 {"text": "two  spaces"}'];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(runJob).toHaveBeenCalledWith({
      workflowId: "wf1",
      params: { text: "two  spaces" }
    });
  });

  it("refuses params that are not a JSON object", async () => {
    _nextLines = ["/run wf1 [1, 2]"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.join("")).toContain("Params must be a JSON object");
    expect(stderrLines.join("")).not.toContain("Running workflow");
  });

  it("writes invalid JSON error when params are malformed", async () => {
    _nextLines = ["/run wf1 {not-json}"];
    await runStdinMode({
      provider: "openai",
      model: "gpt-4o",
      workspaceDir: "/tmp",
      wsUrl: "ws://test"
    });
    expect(stderrLines.some((s) => s.includes("Invalid JSON"))).toBe(true);
  });
});
