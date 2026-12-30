import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessingContext } from "../src/context.js";
import {
  currentBoundMcpServer,
  setExternalMcpResolver,
  type ExternalMcpAccess
} from "../src/external-mcp-access.js";
import {
  attachGenerationOutputs,
  getAttachedGenerationOutputs
} from "../src/generation-receipt.js";
import {
  ACCOUNT_SPEND_LOCAL_ABORT_NOTE,
  AccountSpendDeniedError,
  MCP_GENERATION_RULE_PREFIX,
  PERMISSION_GATE_CONTEXT_KEY,
  enforceAccountSpendPolicy,
  formatAccountSpendNotice,
  headlessGate,
  mcpGenerationRuleKey,
  type AccountSpendNotice,
  type ApprovalRequest,
  type PermissionGateOptions
} from "../src/permission-gate.js";
import { FakeProvider } from "../src/providers/fake-provider.js";
import {
  getRegisteredProvider,
  registerLazyProvider,
  registerProvider
} from "../src/providers/builtin-registry.js";

describe("D7: Account spend notice & generation-seam spend policy", () => {
  const originalRegistrations = new Map<
    string,
    NonNullable<ReturnType<typeof getRegisteredProvider>>
  >();

  afterEach(() => {
    setExternalMcpResolver(null);
    for (const [id, reg] of originalRegistrations.entries()) {
      if (reg.load) {
        registerLazyProvider(
          id,
          reg.load,
          reg.kwargs,
          reg.optionalKwargs,
          reg.metadata
        );
      } else if (reg.cls) {
        registerProvider(
          id,
          reg.cls,
          reg.kwargs,
          reg.optionalKwargs,
          reg.metadata
        );
      }
    }
    originalRegistrations.clear();
  });

  const baseNotice: AccountSpendNotice = {
    service: "Kling AI",
    accountLabel: "alice@example.com",
    requestCount: 1,
    estimate: null,
    balance: { amount: 42, unit: "credits" }
  };

  it("formats account spend notices with service-native units and never converts to USD", () => {
    const unknownText = formatAccountSpendNotice(baseNotice);
    expect(unknownText).toContain("Kling AI");
    expect(unknownText).toContain("alice@example.com");
    expect(unknownText).toContain("1 request");
    expect(unknownText).toContain("Cost not published by Kling AI");
    expect(unknownText).toContain("Balance: 42 credits");
    expect(unknownText).not.toContain("$");

    const knownBatchText = formatAccountSpendNotice({
      service: "Kling AI",
      accountLabel: "alice@example.com",
      requestCount: 4,
      estimate: { amount: 12, unit: "credits" },
      balance: { amount: 42, unit: "credits" }
    });
    expect(knownBatchText).toContain("4 requests");
    expect(knownBatchText).toContain("Estimated: 12 credits");
    expect(knownBatchText).not.toContain("$");
  });

  it("refuses generation on every surface when generationEnabled is false", async () => {
    for (const surface of [
      "interactive_ui",
      "workflow_manual",
      "agent",
      "unattended"
    ] as const) {
      await expect(
        enforceAccountSpendPolicy({
          serverId: "kling_ai",
          providerId: "kling_mcp",
          service: "Kling AI",
          notice: baseNotice,
          surface,
          generationEnabled: false,
          backgroundEnabled: true
        })
      ).rejects.toThrow(AccountSpendDeniedError);
    }
  });

  it("allows interactive UI clicks and manual workflows without prompting", async () => {
    const requestApproval = vi.fn(async () => "allow" as const);
    const gate: PermissionGateOptions = {
      mode: "auto",
      sessionAllow: new Set(),
      requestApproval
    };

    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "interactive_ui",
        generationEnabled: true,
        backgroundEnabled: false,
        gate
      })
    ).resolves.toBeUndefined();

    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "workflow_manual",
        generationEnabled: true,
        backgroundEnabled: false,
        gate
      })
    ).resolves.toBeUndefined();

    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("asks in agent auto mode with mcp_generation:<server_id> rule key and respects Always allow per connection", async () => {
    const seenRequests: ApprovalRequest[] = [];
    const sessionAllow = new Set<string>();
    const alwaysAllow = new Set<string>();
    const gate: PermissionGateOptions = {
      mode: "auto",
      sessionAllow,
      alwaysAllow,
      requestApproval: async (req) => {
        seenRequests.push(req);
        if (req.ruleKey) alwaysAllow.add(req.ruleKey);
        return "allow_always";
      }
    };

    expect(mcpGenerationRuleKey("kling_ai")).toBe(
      `${MCP_GENERATION_RULE_PREFIX}kling_ai`
    );

    // 1st agent call asks even in auto mode and saves the standing rule for kling_ai.
    await enforceAccountSpendPolicy({
      serverId: "kling_ai",
      providerId: "kling_mcp",
      service: "Kling AI",
      notice: { ...baseNotice, requestCount: 3 },
      surface: "agent",
      generationEnabled: true,
      backgroundEnabled: false,
      gate
    });

    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]).toMatchObject({
      ruleKey: "mcp_generation:kling_ai",
      asksInAuto: true,
      spendNotice: expect.objectContaining({
        service: "Kling AI",
        requestCount: 3
      })
    });
    expect(alwaysAllow.has("mcp_generation:kling_ai")).toBe(true);

    // 2nd agent call on the same connection is covered by the standing rule.
    await enforceAccountSpendPolicy({
      serverId: "kling_ai",
      providerId: "kling_mcp",
      service: "Kling AI",
      notice: baseNotice,
      surface: "agent",
      generationEnabled: true,
      backgroundEnabled: false,
      gate
    });
    expect(seenRequests).toHaveLength(1);

    // A different connection still asks.
    await enforceAccountSpendPolicy({
      serverId: "elevenlabs",
      providerId: "elevenlabs_mcp",
      service: "ElevenLabs",
      notice: { ...baseNotice, service: "ElevenLabs" },
      surface: "agent",
      generationEnabled: true,
      backgroundEnabled: false,
      gate
    });
    expect(seenRequests).toHaveLength(2);
    expect(seenRequests[1]?.ruleKey).toBe("mcp_generation:elevenlabs");
  });

  it("blocks agent generation in plan mode and when the user denies approval", async () => {
    const planGate: PermissionGateOptions = {
      mode: "plan",
      sessionAllow: new Set(),
      requestApproval: async () => "allow"
    };
    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "agent",
        generationEnabled: true,
        backgroundEnabled: false,
        gate: planGate
      })
    ).rejects.toThrow(AccountSpendDeniedError);

    const denyGate: PermissionGateOptions = {
      mode: "auto",
      sessionAllow: new Set(),
      requestApproval: async () => "deny"
    };
    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "agent",
        generationEnabled: true,
        backgroundEnabled: false,
        gate: denyGate
      })
    ).rejects.toThrow(AccountSpendDeniedError);
  });

  it("refuses unattended/headless runs by default and allows them only when backgroundEnabled is true", async () => {
    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "unattended",
        generationEnabled: true,
        backgroundEnabled: false
      })
    ).rejects.toThrow(/Allow in background runs/i);

    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "agent",
        generationEnabled: true,
        backgroundEnabled: false,
        gate: headlessGate("test-runner")
      })
    ).rejects.toThrow(/Allow in background runs/i);

    await expect(
      enforceAccountSpendPolicy({
        serverId: "kling_ai",
        providerId: "kling_mcp",
        service: "Kling AI",
        notice: baseNotice,
        surface: "unattended",
        generationEnabled: true,
        backgroundEnabled: true
      })
    ).resolves.toBeUndefined();
  });

  it("enforces spend policy inside ProcessingContext.runGenerationWith for MCP providers and annotates local aborts", async () => {
    const existing = getRegisteredProvider("kling_mcp");
    if (existing) originalRegistrations.set("kling_mcp", existing);

    const callSpy = vi.fn(async (_provider: unknown, signal: AbortSignal) => {
      if (signal.aborted) throw signal.reason ?? new Error("Aborted");
      return new Uint8Array([1, 2, 3]);
    });

    registerProvider(
      "kling_mcp",
      FakeProvider as never,
      {},
      {},
      {
        displayName: "Kling AI (your account)",
        connection: { kind: "mcp", service: "kling" }
      }
    );

    const mcpAccess: ExternalMcpAccess = {
      servers: async () => [
        {
          id: "kling_ai",
          name: "Kling AI",
          transport: "http",
          url: "https://kling.ai/mcp",
          accountLabel: "alice@example.com",
          generationEnabled: true,
          backgroundEnabled: false
        }
      ],
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    };
    setExternalMcpResolver(() => mcpAccess);

    // 1. Agent context in auto mode inherits the permission gate and asks before calling provider.
    const seenApprovals: ApprovalRequest[] = [];
    const agentCtx = new ProcessingContext({ jobId: "j-agent", userId: "u1" });
    agentCtx.set(PERMISSION_GATE_CONTEXT_KEY, {
      mode: "auto",
      sessionAllow: new Set(),
      requestApproval: async (req: ApprovalRequest) => {
        seenApprovals.push(req);
        return "deny";
      }
    } satisfies PermissionGateOptions);

    await expect(
      agentCtx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-video-v4_0",
          capability: "text_to_video",
          params: { prompt: "ocean waves" },
          origin: { surface: "chat" }
        },
        callSpy
      )
    ).rejects.toThrow(AccountSpendDeniedError);
    expect(seenApprovals).toHaveLength(1);
    expect(seenApprovals[0]?.ruleKey).toBe("mcp_generation:kling_ai");
    expect(callSpy).not.toHaveBeenCalled();

    // 2. Unattended trigger run is refused when backgroundEnabled is false.
    const triggerCtx = new ProcessingContext({ jobId: "j-trigger", userId: "u1" });
    await expect(
      triggerCtx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-video-v4_0",
          capability: "text_to_video",
          params: { prompt: "scheduled render" },
          origin: { surface: "trigger" }
        },
        callSpy
      )
    ).rejects.toThrow(/Allow in background runs/i);
    expect(callSpy).not.toHaveBeenCalled();

    // 3. Aborting local polling on an account-billed provider appends the local-abort warning.
    const abortController = new AbortController();
    const emitted: Array<Record<string, unknown>> = [];
    const interactiveCtx = new ProcessingContext({
      jobId: "j-abort",
      userId: "u1",
      onMessage: (msg) => {
        emitted.push(msg as unknown as Record<string, unknown>);
      }
    });
    await expect(
      interactiveCtx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-video-v4_0",
          capability: "text_to_video",
          params: { prompt: "abort mid-poll" },
          origin: { surface: "create_panel" },
          signal: abortController.signal
        },
        async () => {
          abortController.abort(new Error("User stopped waiting"));
          throw new Error("User stopped waiting");
        }
      )
    ).rejects.toThrow("User stopped waiting");

    const terminalMsg = emitted.find((m) => m.status === "cancelled");
    expect(String(terminalMsg?.error ?? "")).toContain(
      ACCOUNT_SPEND_LOCAL_ABORT_NOTE
    );
  });

  it("fails closed on missing/errored/disconnected MCP connections, pins bound server, honors manual chat & workflow modes, and persists multi-output variations (F61/F65/F70/F73/F74/F75)", async () => {
    const existing = getRegisteredProvider("kling_mcp");
    if (existing) originalRegistrations.set("kling_mcp", existing);

    class NoticeFakeProvider extends FakeProvider {
      async getAccountSpendNotice(opts?: { requestCount?: number }): Promise<AccountSpendNotice> {
        return {
          service: "Kling AI",
          accountLabel: "alice@kling.ai",
          requestCount: opts?.requestCount ?? 1,
          estimate: { amount: 6, unit: "credits" },
          balance: { amount: 90, unit: "credits" }
        };
      }
    }

    registerProvider(
      "kling_mcp",
      NoticeFakeProvider as never,
      {},
      {},
      {
        displayName: "Kling AI (your account)",
        connection: { kind: "mcp", service: "kling" }
      }
    );

    // 1. F61: Server enumeration failure fails CLOSED (never silently allows).
    setExternalMcpResolver(() => ({
      servers: async () => {
        throw new Error("DB unreachable");
      },
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    }));
    const ctx = new ProcessingContext({ jobId: "j-fail-closed", userId: "u1" });
    await expect(
      ctx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-video-v4_0",
          capability: "text_to_video",
          params: { prompt: "x" },
          origin: { surface: "create_panel" }
        },
        async () => new Uint8Array([1])
      )
    ).rejects.toThrow(AccountSpendDeniedError);

    // 2. F70: Disconnected OAuth server fails CLOSED.
    setExternalMcpResolver(() => ({
      servers: async () => [
        {
          id: "kling_ai",
          name: "Kling AI",
          transport: "http",
          url: "https://kling.ai/mcp",
          authType: "oauth",
          connected: false,
          generationEnabled: true
        }
      ],
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    }));
    await expect(
      ctx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-video-v4_0",
          capability: "text_to_video",
          params: { prompt: "x" },
          origin: { surface: "create_panel" }
        },
        async () => new Uint8Array([1])
      )
    ).rejects.toThrow(AccountSpendDeniedError);

    // 3. Connected HTTP server: test F61 bound server, F73 interactiveUserAction, F74 manual headlessGate, F75 notice & num_images, F65 attached variations.
    setExternalMcpResolver(() => ({
      servers: async () => [
        {
          id: "kling_ai",
          name: "Kling AI",
          transport: "http",
          url: "https://kling.ai/mcp",
          authType: "oauth",
          connected: true,
          accountRef: "kling:alice",
          accountLabel: "alice@kling.ai",
          generationEnabled: true,
          backgroundEnabled: false
        }
      ],
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    }));

    // F73: Manual chat composer click (`interactiveUserAction: true`) succeeds without no_gate AND pins bound server.
    let seenBoundId: string | null = null;
    const savedNames: string[] = [];
    const manualChatCtx = new ProcessingContext({
      jobId: "j-manual-chat",
      userId: "u1"
    });
    manualChatCtx.setModelInterfaces({
      createAsset: async (args) => {
        savedNames.push(args.name);
        return {
          id: `asset_${savedNames.length}`,
          name: args.name,
          content_type: args.contentType,
          metadata: args.metadata
        };
      }
    });
    const png1 = new Uint8Array([137, 80, 78, 71, 1]);
    const png2 = new Uint8Array([137, 80, 78, 71, 2]);
    const manualRes = await manualChatCtx.runGenerationWith(
      {
        provider: "kling_mcp",
        model: "kling-image",
        capability: "text_to_image",
        params: { prompt: "two takes", num_images: 2 },
        origin: { surface: "chat" },
        interactiveUserAction: true,
        persist: {}
      },
      async () => {
        seenBoundId = currentBoundMcpServer()?.id ?? null;
        return attachGenerationOutputs(png1, [
          { kind: "image", bytes: png1, mimeType: "image/png" },
          { kind: "image", bytes: png2, mimeType: "image/png" }
        ]);
      }
    );
    expect(seenBoundId).toBe("kling_ai");
    // F65: Both variations persisted as real assets with primary at index 0.
    expect(manualRes.assets.map((a) => a.asset_id)).toEqual([
      "asset_1",
      "asset_2"
    ]);

    // F74: Manual workflow with `headlessGate(..., { executionMode: "manual" })` succeeds even when backgroundEnabled is false.
    const manualWfCtx = new ProcessingContext({
      jobId: "j-manual-wf",
      userId: "u1"
    });
    manualWfCtx.set(
      PERMISSION_GATE_CONTEXT_KEY,
      headlessGate("workflow_run", { executionMode: "manual" })
    );
    await expect(
      manualWfCtx.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-image",
          capability: "text_to_image",
          params: { prompt: "manual wf" },
          origin: { surface: "workflow" }
        },
        async () => png1
      )
    ).resolves.toBeDefined();

    // F75: Agent call populates AccountSpendNotice via provider.getAccountSpendNotice with num_images count.
    const seenAgentNotices: AccountSpendNotice[] = [];
    const agentCtx = new ProcessingContext({ jobId: "j-agent-notice", userId: "u1" });
    agentCtx.set(PERMISSION_GATE_CONTEXT_KEY, {
      mode: "auto",
      sessionAllow: new Set(),
      requestApproval: async (req) => {
        if (req.spendNotice) seenAgentNotices.push(req.spendNotice);
        return "allow";
      }
    });
    await agentCtx.runGenerationWith(
      {
        provider: "kling_mcp",
        model: "kling-image",
        capability: "text_to_image",
        params: { prompt: "batch", num_images: 3 },
        origin: { surface: "chat" }
      },
      async () => png1
    );
    expect(seenAgentNotices).toEqual([
      {
        service: "Kling AI",
        accountLabel: "alice@kling.ai",
        requestCount: 3,
        estimate: { amount: 6, unit: "credits" },
        balance: { amount: 90, unit: "credits" }
      }
    ]);
    // F75: requestCount formats cleanly (never "[object Object] requests").
    const formatted = formatAccountSpendNotice(seenAgentNotices[0]!);
    expect(formatted).toContain("3 requests");
    expect(formatted).not.toContain("[object Object]");

    // F65: Batch Uint8Array[] where each element carries 2 attached variations flattens & persists all 4.
    const batchAssets: string[] = [];
    const batchCtx = new ProcessingContext({ jobId: "j-batch-4", userId: "u1" });
    batchCtx.setModelInterfaces({
      createAsset: async (args) => {
        const id = `batch_asset_${batchAssets.length + 1}`;
        batchAssets.push(id);
        return {
          id,
          name: args.name,
          content_type: args.contentType,
          metadata: args.metadata
        };
      }
    });
    const b1 = new Uint8Array([137, 80, 78, 71, 10]);
    const b2 = new Uint8Array([137, 80, 78, 71, 20]);
    const b3 = new Uint8Array([137, 80, 78, 71, 30]);
    const b4 = new Uint8Array([137, 80, 78, 71, 40]);
    const batchRes = await batchCtx.runGenerationWith(
      {
        provider: "kling_mcp",
        model: "kling-image",
        capability: "text_to_image",
        params: { prompt: "4 variations", num_images: 2 },
        origin: { surface: "chat" },
        interactiveUserAction: true,
        persist: {}
      },
      async () => [
        attachGenerationOutputs(b1, [
          { kind: "image", bytes: b1, mimeType: "image/png" },
          { kind: "image", bytes: b2, mimeType: "image/png" }
        ]),
        attachGenerationOutputs(b3, [
          { kind: "image", bytes: b3, mimeType: "image/png" },
          { kind: "image", bytes: b4, mimeType: "image/png" }
        ])
      ]
    );
    expect(getAttachedGenerationOutputs(batchRes.output)).toHaveLength(4);
    expect(batchRes.assets.map((a) => a.asset_id)).toEqual([
      "batch_asset_1",
      "batch_asset_2",
      "batch_asset_3",
      "batch_asset_4"
    ]);

    // F65: image_to_image chat-edit batches flatten identically and keep 1:1 asset indexing.
    const editRes = await batchCtx.runGenerationWith(
      {
        provider: "kling_mcp",
        model: "kling-image-edit",
        capability: "image_to_image",
        params: { prompt: "edit 4 variations", num_images: 2 },
        origin: { surface: "chat" },
        interactiveUserAction: true,
        persist: {}
      },
      async () => [
        attachGenerationOutputs(b1, [
          { kind: "image", bytes: b1, mimeType: "image/png" },
          { kind: "image", bytes: b2, mimeType: "image/png" }
        ]),
        attachGenerationOutputs(b3, [
          { kind: "image", bytes: b3, mimeType: "image/png" },
          { kind: "image", bytes: b4, mimeType: "image/png" }
        ])
      ]
    );
    const editBuffers =
      getAttachedGenerationOutputs(editRes.output)?.map((entry) => entry.bytes) ??
      editRes.output;
    expect(editBuffers).toHaveLength(4);
    expect(editRes.assets.map((a) => a.asset_id)).toEqual([
      "batch_asset_5",
      "batch_asset_6",
      "batch_asset_7",
      "batch_asset_8"
    ]);
  });

  it("refuses generation on OAuth MCP connections without a verified accountRef while allowing legacy non-OAuth servers (F66)", async () => {
    const existing = getRegisteredProvider("kling_mcp");
    if (existing) originalRegistrations.set("kling_mcp", existing);

    registerProvider(
      "kling_mcp",
      FakeProvider as never,
      {},
      {},
      {
        displayName: "Kling AI",
        connection: { kind: "mcp", service: "kling" }
      }
    );

    const makeAccess = (server: Partial<ExternalMcpServerInfo>): ExternalMcpAccess => ({
      servers: async () => [
        {
          id: "kling_ai",
          name: "Kling AI",
          transport: "http",
          url: "https://kling.ai/mcp",
          connected: true,
          generationEnabled: true,
          backgroundEnabled: false,
          ...server
        }
      ],
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    });

    // OAuth connection with null/missing accountRef MUST be refused at generation acceptance.
    setExternalMcpResolver(() =>
      makeAccess({ authType: "oauth", accountRef: undefined })
    );
    const ctxOAuth = new ProcessingContext({ jobId: "j-f66-oauth", userId: "u1" });
    await expect(
      ctxOAuth.runGenerationWith(
        {
          provider: "kling_mcp",
          model: "kling-image",
          capability: "text_to_image",
          params: { prompt: "unverified account" },
          origin: { surface: "chat" },
          interactiveUserAction: true
        },
        async () => new Uint8Array([1, 2, 3])
      )
    ).rejects.toThrow(/account identity is not verified/i);

    // Non-OAuth header server without accountRef continues working.
    setExternalMcpResolver(() =>
      makeAccess({ authType: "headers", accountRef: undefined })
    );
    const ctxHeaders = new ProcessingContext({ jobId: "j-f66-headers", userId: "u1" });
    const res = await ctxHeaders.runGenerationWith(
      {
        provider: "kling_mcp",
        model: "kling-image",
        capability: "text_to_image",
        params: { prompt: "legacy header server" },
        origin: { surface: "chat" },
        interactiveUserAction: true
      },
      async () => new Uint8Array([1, 2, 3])
    );
    expect(res.output).toEqual(new Uint8Array([1, 2, 3]));
  });
});
