import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runWithBoundMcpServer,
  setExternalMcpResolver,
  type ExternalMcpAccess,
  type ExternalMcpServerInfo,
  type ExternalMcpToolInfo
} from "../../src/external-mcp-access.js";
import {
  McpGenerationProvider,
  clearMcpGenerationCatalogCache
} from "../../src/providers/mcp-generation-provider.js";
import {
  McpProfileRejectionError,
  McpSchemaDriftError,
  McpSubmissionUnknownError,
  McpToolNotAllowedError,
  checkProfileSchemaDrift,
  matchServerForProfile,
  type McpServiceProfile
} from "../../src/providers/mcp-service-profile.js";
import {
  ELEVENLABS_MCP_URL,
  ElevenLabsMcpProvider
} from "../../src/providers/mcp-profiles/elevenlabs-profile.js";
import { ProviderQueueTerminalError } from "../../src/providers/provider-queue.js";
import {
  downloadResultBytes,
  downloadResultMedia
} from "../../src/providers/result-download.js";
import { UnsafeUrlError } from "../../src/providers/safe-url.js";
import {
  getAttachedGenerationOutputs,
  isAuthoritativeProviderTerminalError,
  isSubmissionUnknownError,
  recordGenerationReceiptAsync,
  runWithGenerationReceipt
} from "../../src/generation-receipt.js";

vi.mock("../../src/generation-receipt.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/generation-receipt.js")>();
  return { ...actual, recordGenerationReceiptAsync: vi.fn() };
});

const FAKE_SERVICE_URL = "https://fake-mcp.example/v1/mcp";

const fakeTools: ExternalMcpToolInfo[] = [
  {
    name: "list_models",
    inputSchema: { type: "object", properties: {} },
    readOnly: true
  },
  {
    name: "generate_media",
    inputSchema: {
      type: "object",
      properties: { model: { type: "string" }, prompt: { type: "string" } },
      required: ["model", "prompt"]
    },
    readOnly: false
  },
  {
    name: "get_job",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"]
    },
    readOnly: true
  },
  {
    name: "cancel_job",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"]
    },
    readOnly: false
  },
  {
    name: "delete_workspace",
    inputSchema: { type: "object", properties: {} },
    readOnly: false
  }
];

function createFakeAsyncProfile(): McpServiceProfile {
  return {
    service: "fake-async",
    providerId: "kling_mcp",
    displayName: "Fake Async MCP",
    resources: [FAKE_SERVICE_URL],
    contractVerified: true,
    capabilities: ["text_to_image", "text_to_speech"],
    tools: {
      list_models: { required: true, spending: false },
      generate_media: {
        required: true,
        spending: true,
        expectedArgs: ["model", "prompt"]
      },
      get_job: {
        required: true,
        spending: false,
        expectedArgs: ["jobId"]
      },
      cancel_job: {
        required: false,
        spending: false,
        expectedArgs: ["jobId"]
      }
    },
    defaultPollIntervalMs: 1,
    supportsCancel: true,
    async catalog(api, signal) {
      const data = await api.callJson("list_models", {}, signal);
      const ids = Array.isArray(data.models) ? (data.models as string[]) : [];
      return {
        imageModels: ids.map((id) => ({
          id,
          name: id,
          provider: "kling_mcp",
          supportedTasks: ["text_to_image"]
        })),
        ttsModels: ids.map((id) => ({
          id,
          name: id,
          provider: "kling_mcp"
        }))
      };
    },
    plan(request, catalog) {
      const allowed = new Set([
        ...(catalog.imageModels ?? []).map((m) => m.id),
        ...(catalog.ttsModels ?? []).map((m) => m.id)
      ]);
      if (!allowed.has(request.modelId)) {
        throw new Error(`Unsupported model ${request.modelId}`);
      }
      return {
        tool: "generate_media",
        modelId: request.modelId,
        task: request.task,
        outputKind: request.task === "text_to_speech" ? "audio" : "image",
        payload: { model: request.modelId, prompt: request.prompt ?? "" }
      };
    },
    async submit(api, plan, _uploads, signal) {
      const data = await api.callJson(plan.tool, plan.payload, signal);
      if (typeof data.url === "string") {
        return {
          kind: "complete",
          remoteId: typeof data.id === "string" ? data.id : undefined,
          outputs: [
            { kind: plan.outputKind, url: data.url },
            ...(typeof data.url2 === "string"
              ? [{ kind: plan.outputKind, url: data.url2 }]
              : [])
          ]
        };
      }
      return {
        kind: "job",
        remoteId: String(data.jobId),
        statusLocator: plan.outputKind
      };
    },
    async poll(api, remoteId, context, signal) {
      const data = await api.callJson("get_job", { jobId: remoteId }, signal);
      const state = String(data.status ?? "running");
      if (state === "succeeded") {
        return {
          state: "succeeded",
          outputs: [
            {
              kind: context?.outputKind ?? "image",
              url: String(data.url)
            }
          ],
          raw: data
        };
      }
      if (state === "failed" || state === "cancelled") {
        return {
          state,
          error: typeof data.error === "string" ? data.error : state,
          raw: data
        };
      }
      return { state: state === "queued" ? "queued" : "running", raw: data };
    },
    async cancel(api, remoteId, signal) {
      await api.callJson("cancel_job", { jobId: remoteId }, signal);
    }
  };
}

const okReply = (value: unknown) => ({
  text: JSON.stringify(value),
  isError: false,
  images: [],
  links: []
});

afterEach(() => {
  setExternalMcpResolver(null);
  clearMcpGenerationCatalogCache();
  vi.resetAllMocks();
});

describe("McpGenerationProvider & McpServiceProfile", () => {
  it("supports immediate-result (kind: complete) submissions and preserves multiple variations", async () => {
    const call = vi.fn<ExternalMcpAccess["call"]>();
    call
      .mockResolvedValueOnce(okReply({ models: ["voice-1"] }))
      .mockResolvedValueOnce(
        okReply({
          id: "imm-1",
          url: "https://cdn.example/take1.mp3",
          url2: "https://cdn.example/take2.mp3"
        })
      );

    const server: ExternalMcpServerInfo = {
      id: "fake-srv",
      name: "Fake",
      transport: "http",
      url: FAKE_SERVICE_URL,
      connectionId: "conn-1",
      accountRef: "acct-1"
    };
    setExternalMcpResolver(() => ({
      servers: async () => [server],
      tools: async () => fakeTools,
      call
    }));

    const downloadFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "audio/mpeg" }
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([4, 5, 6]), {
          headers: { "content-type": "audio/mpeg" }
        })
      );

    const provider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "user-1",
      downloadOptions: { fetch: downloadFetch, initialBackoffMs: 1 }
    });

    const outputs = await provider.runGenerationWithOutputs({
      task: "text_to_speech",
      modelId: "voice-1",
      prompt: "Hello world"
    });
    expect(outputs).toHaveLength(2);
    expect(outputs[0].bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(outputs[1].bytes).toEqual(new Uint8Array([4, 5, 6]));
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith(
      { provider_request_id: "imm-1" },
      expect.objectContaining({
        provider: "kling_mcp",
        providerRequestId: "imm-1",
        bound: true
      })
    );
  });

  it("enforces the profile tool allowlist and blocks unlisted admin tools", async () => {
    const profile: McpServiceProfile = {
      ...createFakeAsyncProfile(),
      async catalog(api, signal) {
        await api.callJson("delete_workspace", {}, signal);
        return {};
      }
    };
    const call = vi.fn<ExternalMcpAccess["call"]>();
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call
    }));
    const provider = new McpGenerationProvider(profile, { _userId: "user-1" });
    await expect(provider.getAvailableImageModels()).rejects.toBeInstanceOf(
      McpToolNotAllowedError
    );
    expect(call).not.toHaveBeenCalled();
  });

  it("detects schema drift: missing tool, removed expected arg, and new unknown required arg", () => {
    const reqs = createFakeAsyncProfile().tools;

    // 1. Missing required tool
    const missing = checkProfileSchemaDrift(
      fakeTools.filter((t) => t.name !== "get_job"),
      reqs
    );
    expect(missing.ok).toBe(false);

    // 2. Removed expected arg
    const removedArg = checkProfileSchemaDrift(
      fakeTools.map((t) =>
        t.name === "generate_media"
          ? {
              ...t,
              inputSchema: {
                type: "object",
                properties: { model: { type: "string" } },
                required: ["model"]
              }
            }
          : t
      ),
      reqs
    );
    expect(removedArg.ok).toBe(false);

    // 3. New unknown required arg
    const newRequired = checkProfileSchemaDrift(
      fakeTools.map((t) =>
        t.name === "generate_media"
          ? {
              ...t,
              inputSchema: {
                type: "object",
                properties: {
                  model: { type: "string" },
                  prompt: { type: "string" },
                  billingTier: { type: "string" }
                },
                required: ["model", "prompt", "billingTier"]
              }
            }
          : t
      ),
      reqs
    );
    expect(newRequired.ok).toBe(false);

    // 4. End-to-end McpGenerationProvider throws McpSchemaDriftError with canonical message
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools.filter((t) => t.name !== "get_job"),
      call: vi.fn()
    }));
    const drifted = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "drift-user"
    });
    return expect(drifted.getAvailableImageModels()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof McpSchemaDriftError &&
        err.message === "This service changed. Update NodeTool."
    );
  });

  it("returns McpSubmissionUnknownError on a lost submission reply with exactly 1 submission, and McpProfileRejectionError on explicit rejection", async () => {
    const call = vi.fn<ExternalMcpAccess["call"]>();
    call
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockRejectedValueOnce(new Error("socket hang up"));

    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call
    }));

    const provider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "user-1"
    });
    await expect(
      provider.textToImage({
        model: { id: "m1", name: "m1", provider: "kling_mcp" },
        prompt: "sunset"
      })
    ).rejects.toBeInstanceOf(McpSubmissionUnknownError);
    expect(call.mock.calls.filter((c) => c[1] === "generate_media")).toHaveLength(1);

    // Explicit rejection (`isError: true`) throws McpProfileRejectionError (not submission_unknown)
    call.mockResolvedValueOnce({
      text: "Insufficient credits",
      isError: true,
      images: [],
      links: []
    });
    await expect(
      provider.textToImage({
        model: { id: "m1", name: "m1", provider: "kling_mcp" },
        prompt: "sunset"
      })
    ).rejects.toBeInstanceOf(McpProfileRejectionError);
  });

  it("re-polls once for a fresh link when a signed result URL expires (HTTP 403/410)", async () => {
    const call = vi.fn<ExternalMcpAccess["call"]>();
    call
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-exp" }))
      .mockResolvedValueOnce(
        okReply({ status: "succeeded", url: "https://cdn.example/expired.png" })
      )
      // Re-poll after 403 returns fresh URL
      .mockResolvedValueOnce(
        okReply({ status: "succeeded", url: "https://cdn.example/fresh.png" })
      );

    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call
    }));

    const downloadFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Link expired", { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 9, 9])));

    const provider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "user-1",
      pollIntervalMs: 1,
      downloadOptions: { fetch: downloadFetch, initialBackoffMs: 1 }
    });

    const bytes = await provider.textToImage({
      model: { id: "m1", name: "m1", provider: "kling_mcp" },
      prompt: "city"
    });
    expect(bytes).toEqual(new Uint8Array([9, 9, 9]));
    expect(call.mock.calls.filter((c) => c[1] === "generate_media")).toHaveLength(1);
    expect(call.mock.calls.filter((c) => c[1] === "get_job")).toHaveLength(2);
    expect(downloadFetch.mock.calls.map((c) => c[0])).toEqual([
      "https://cdn.example/expired.png",
      "https://cdn.example/fresh.png"
    ]);
  });

  it("exposes ProviderQueueAdapter with submit, bind, wait, cancel, terminal error, and account-change guard", async () => {
    let activeAccountRef = "acct-A";
    const call = vi.fn<ExternalMcpAccess["call"]>();
    const reopen = vi.fn(async () => undefined);
    setExternalMcpResolver(() => ({
      servers: async () => [
        {
          id: "srv",
          name: "Fake",
          transport: "http",
          url: FAKE_SERVICE_URL,
          connectionId: "conn-A",
          accountRef: activeAccountRef
        }
      ],
      tools: async () => fakeTools,
      call,
      reopen
    }));

    const provider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "user-1",
      pollIntervalMs: 1,
      pollTransientBackoffMs: 1
    });
    const queue = provider.createQueueAdapter();

    // 1. Submit + bind + wait (with 1 transient poll drop + reopen)
    call
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "q-job-1" }))
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(okReply({ status: "running" }))
      .mockResolvedValueOnce(
        okReply({ status: "succeeded", url: "https://cdn.example/out.png" })
      );

    const sub = await queue.submit({
      task: "text_to_image",
      modelId: "m1",
      prompt: "bridge"
    });
    const binding = await queue.bind(sub);
    expect(binding.bound).toBe(true);
    expect(binding.providerRequestId).toBe("q-job-1");

    const states: string[] = [];
    const obs = await queue.wait(binding, {
      pollIntervalMs: 1,
      onUpdate: (u) => states.push(u.state)
    });
    expect(reopen).toHaveBeenCalledWith("srv");
    expect(states).toEqual(["running", "succeeded"]);
    expect(obs.result?.outputs).toEqual([
      { kind: "image", url: "https://cdn.example/out.png" }
    ]);

    // 2. Terminal failure throws ProviderQueueTerminalError (not retried)
    call
      .mockResolvedValueOnce(okReply({ jobId: "q-job-2" }))
      .mockResolvedValueOnce(okReply({ status: "failed", error: "NSFW rejected" }));
    const sub2 = await queue.submit({
      task: "text_to_image",
      modelId: "m1",
      prompt: "test"
    });
    const binding2 = await queue.bind(sub2);
    await expect(queue.wait(binding2, { pollIntervalMs: 1 })).rejects.toBeInstanceOf(
      ProviderQueueTerminalError
    );

    // 3. Cancel delegates to profile.cancel with expectedConnection binding (F61)
    call.mockResolvedValueOnce(okReply({ ok: true }));
    await queue.cancel(binding2);
    expect(call).toHaveBeenLastCalledWith(
      "srv",
      "cancel_job",
      { jobId: "q-job-2" },
      undefined,
      undefined,
      { connectionId: "conn-A", accountRef: "acct-A" }
    );

    // 4. Account change refuses to poll old job with new account (including on fresh restarted instance via statusLocator)
    call.mockResolvedValueOnce(okReply({ jobId: "q-job-3" }));
    const sub3 = await queue.submit({
      task: "text_to_image",
      modelId: "m1",
      prompt: "test"
    });
    const binding3 = await queue.bind(sub3);
    activeAccountRef = "acct-B";
    const restarted = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "user-1",
      pollIntervalMs: 1
    });
    await expect(
      restarted.createQueueAdapter().wait(binding3, { pollIntervalMs: 1 })
    ).rejects.toThrow(/account changed/i);
  });

  it("pins bound MCP server, classifies terminal/unknown errors, halts uninterrupted poll on account switch, and forwards submission timeoutMs (F61, F64, F65, F71, F79, D9)", async () => {
    // F61: Bound disabled server is enforced (never falls back to another enabled server).
    const call = vi.fn<ExternalMcpAccess["call"]>();
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "enabled-srv", name: "Enabled", transport: "http", url: FAKE_SERVICE_URL, generationEnabled: true }
      ],
      tools: async () => fakeTools,
      call
    }));
    const provider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-bound",
      pollIntervalMs: 1
    });
    const disabledBound: ExternalMcpServerInfo = {
      id: "disabled-srv",
      name: "Disabled",
      transport: "http",
      url: FAKE_SERVICE_URL,
      generationEnabled: false
    };
    await expect(
      runWithBoundMcpServer(disabledBound, () => provider.getAvailableImageModels())
    ).rejects.toThrow(/Enable generation/i);
    expect(call).not.toHaveBeenCalled();

    // F64: Pre-submission plan error & explicit rejection are authoritative terminal; lost reply is submissionUnknown.
    call.mockResolvedValueOnce(okReply({ models: ["m1"] }));
    const planErr = await provider
      .textToImage({
        model: { id: "nonexistent", name: "X", provider: "kling_mcp" },
        prompt: "hi"
      })
      .catch((e: unknown) => e);
    expect(isAuthoritativeProviderTerminalError(planErr)).toBe(true);

    call.mockRejectedValueOnce(new Error("ECONNRESET"));
    const lostErr = await provider
      .textToImage({
        model: { id: "m1", name: "m1", provider: "kling_mcp" },
        prompt: "hi"
      })
      .catch((e: unknown) => e);
    expect(isSubmissionUnknownError(lostErr)).toBe(true);

    // D9: Profile tool timeoutMs is forwarded to ExternalMcpAccess.call on submission.
    const profileWithTimeout: McpServiceProfile = {
      ...createFakeAsyncProfile(),
      tools: {
        ...createFakeAsyncProfile().tools,
        generate_media: {
          required: true,
          spending: true,
          expectedArgs: ["model", "prompt"],
          timeoutMs: 95_000
        }
      }
    };
    const timeoutCall = vi.fn<ExternalMcpAccess["call"]>();
    timeoutCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(
        okReply({
          id: "imm-t",
          url: "https://cdn.example/a.png",
          url2: "https://cdn.example/b.png"
        })
      );
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-t", name: "Fake", transport: "http", url: FAKE_SERVICE_URL, accountRef: "acct-t" }
      ],
      tools: async () => fakeTools,
      call: timeoutCall
    }));
    const dlFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2])))
      .mockResolvedValueOnce(new Response(new Uint8Array([3, 4])));
    const timedProvider = new McpGenerationProvider(profileWithTimeout, {
      _userId: "u-timeout",
      downloadOptions: { fetch: dlFetch, initialBackoffMs: 1 }
    });
    const img = await timedProvider.textToImage({
      model: { id: "m1", name: "m1", provider: "kling_mcp" },
      prompt: "sunset"
    });
    expect(timeoutCall.mock.calls[1][4]).toBe(95_000);
    // F65: All variations attached onto primary Uint8Array.
    expect(getAttachedGenerationOutputs(img)).toHaveLength(2);

    // F79: Complete submission persists outputs in statusLocator so a restarted provider instance can wait().
    timeoutCall.mockResolvedValueOnce(
      okReply({ id: "imm-restart", url: "https://cdn.example/restored.png" })
    );
    const subComplete = await timedProvider.createQueueAdapter().submit({
      task: "text_to_image",
      modelId: "m1",
      prompt: "after restart"
    });
    const boundComplete = await timedProvider.createQueueAdapter().bind(subComplete);
    const freshInstance = new McpGenerationProvider(profileWithTimeout, {
      _userId: "u-timeout"
    });
    const restoredObs = await freshInstance.createQueueAdapter().wait(boundComplete);
    expect(restoredObs.state).toBe("succeeded");
    expect(restoredObs.result?.outputs).toEqual([
      { kind: "image", url: "https://cdn.example/restored.png" }
    ]);

    // F71: Uninterrupted poll loop (zero transient errors) halts immediately when accountRef switches mid-poll.
    let liveAccount = "acct-1";
    const pollCall = vi.fn<ExternalMcpAccess["call"]>();
    pollCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-acct-switch" }))
      .mockImplementationOnce(async () => {
        liveAccount = "acct-2";
        return okReply({ status: "running" });
      })
      .mockResolvedValueOnce(okReply({ status: "succeeded", url: "https://cdn.example/wrong.png" }));
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-p", name: "Fake", transport: "http", url: FAKE_SERVICE_URL, accountRef: liveAccount }
      ],
      tools: async () => fakeTools,
      call: pollCall
    }));
    const pollProvider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-poll-switch",
      pollIntervalMs: 1
    });
    await expect(
      pollProvider.textToImage({
        model: { id: "m1", name: "m1", provider: "kling_mcp" },
        prompt: "track"
      })
    ).rejects.toThrow(/account changed/i);
    // Second poll never ran under acct-2.
    expect(pollCall.mock.calls.filter((c) => c[1] === "get_job")).toHaveLength(1);
  });

  it("enforces expectedConnection + signInAt (surviving routine rowVersion refresh bumps), supports options-object getAccountSpendNotice, marks pre-submission discovery terminal, generates collision-free UUID complete IDs, and matches reordered/missing F86 variations (F61, F64, F71, F75, F79, F86, F87, F91)", async () => {
    // F61 + F71 + F87: expectedConnection carries signInAt (not rowVersion), so routine
    // OAuth token refresh (rowVersion 7 -> 8, same signInAt) succeeds cleanly, while
    // replacement sign-in (new signInAt) invalidates cache & halts polling immediately!
    let signInAt = "2026-12-30T10:00:00.000Z";
    let rowVersion = 7;
    const call = vi.fn<ExternalMcpAccess["call"]>();
    call
      .mockResolvedValueOnce(okReply({ models: ["v1-model"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-refresh-ok" }))
      .mockImplementationOnce(async () => {
        // Routine OAuth token refresh bumps rowVersion 7 -> 8 with SAME signInAt.
        rowVersion = 8;
        return okReply({ status: "running" });
      })
      .mockResolvedValueOnce(
        okReply({ status: "succeeded", url: "https://cdn.example/after-refresh.png" })
      )
      // Replacement sign-in reloads catalog and halts polling on mid-poll signInAt change.
      .mockResolvedValueOnce(okReply({ models: ["v2-model"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-replaced" }))
      .mockImplementationOnce(async () => {
        signInAt = "2026-12-30T12:00:00.000Z";
        return okReply({ status: "running" });
      });
    setExternalMcpResolver(() => ({
      servers: async () => [
        {
          id: "srv-ver",
          name: "Fake",
          transport: "http",
          url: FAKE_SERVICE_URL,
          connectionId: "conn-same-id",
          signInAt,
          rowVersion,
          accountLabel: "Studio Account"
        }
      ],
      tools: async () => fakeTools,
      call
    }));
    const verProvider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-ver",
      pollIntervalMs: 1,
      downloadOptions: {
        fetch: vi.fn(async () => new Response(new Uint8Array([4, 5]))),
        initialBackoffMs: 1
      }
    });

    // F75: Options-object signature returns integer requestCount (never [object Object]).
    const notice = await verProvider.getAccountSpendNotice({ requestCount: 3 });
    expect(notice.requestCount).toBe(3);
    expect(notice.accountLabel).toBe("Studio Account");

    expect((await verProvider.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "v1-model"
    ]);
    // Forwarded expectedConnection with connectionId + signInAt (NOT rowVersion).
    expect(call.mock.calls[0][5]).toEqual({
      connectionId: "conn-same-id",
      signInAt: "2026-12-30T10:00:00.000Z"
    });

    // F87: Bumping rowVersion 7 -> 8 during poll with same signInAt succeeds!
    const refreshedBytes = await verProvider.textToImage({
      model: { id: "v1-model", name: "v1", provider: "kling_mcp" },
      prompt: "survive refresh"
    });
    expect(refreshedBytes).toEqual(new Uint8Array([4, 5]));

    // Replacement sign-in advances signInAt (even with null accountRef) -> cache misses!
    signInAt = "2026-12-30T11:00:00.000Z";
    expect((await verProvider.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "v2-model"
    ]);

    // Replacement sign-in mid-poll halts polling immediately!
    await expect(
      verProvider.textToImage({
        model: { id: "v2-model", name: "v2", provider: "kling_mcp" },
        prompt: "poll"
      })
    ).rejects.toThrow(/replaced/i);

    // F64: Tool discovery failure before submission is authoritative terminal.
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-disc", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => {
        throw new Error("tools/list failed");
      },
      call: vi.fn()
    }));
    const discProvider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-disc"
    });
    const discErr = await discProvider
      .textToImage({
        model: { id: "m1", name: "m1", provider: "kling_mcp" },
        prompt: "hi"
      })
      .catch((e: unknown) => e);
    expect(isAuthoritativeProviderTerminalError(discErr)).toBe(true);

    // F79 + F91: Two separate provider instances receiving nameless immediate complete results
    // produce distinct UUID-backed receipt IDs (never colliding on `mcp-complete-1`).
    vi.mocked(recordGenerationReceiptAsync).mockClear();
    const immCall = vi.fn<ExternalMcpAccess["call"]>();
    immCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ url: "https://cdn.example/no-id-1.png" }))
      .mockResolvedValueOnce(okReply({ url: "https://cdn.example/no-id-2.png" }));
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-imm", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call: immCall
    }));
    const immProviderA = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-imm-noid",
      downloadOptions: {
        fetch: vi.fn(async () => new Response(new Uint8Array([5, 6]))),
        initialBackoffMs: 1
      }
    });
    const immProviderB = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-imm-noid",
      downloadOptions: {
        fetch: vi.fn(async () => new Response(new Uint8Array([7, 8]))),
        initialBackoffMs: 1
      }
    });
    await immProviderA.textToImage({
      model: { id: "m1", name: "m1", provider: "kling_mcp" },
      prompt: "instant-a"
    });
    await immProviderB.textToImage({
      model: { id: "m1", name: "m1", provider: "kling_mcp" },
      prompt: "instant-b"
    });
    const immBindingA = vi.mocked(recordGenerationReceiptAsync).mock.calls[0]?.[1] as {
      providerRequestId?: string;
      statusLocator?: string;
    };
    const immBindingB = vi.mocked(recordGenerationReceiptAsync).mock.calls[1]?.[1] as {
      providerRequestId?: string;
    };
    expect(immBindingA?.providerRequestId).toMatch(/^mcp-complete-/);
    expect(immBindingB?.providerRequestId).toMatch(/^mcp-complete-/);
    expect(immBindingA?.providerRequestId).not.toBe(immBindingB?.providerRequestId);
    expect(JSON.parse(immBindingA?.statusLocator ?? "{}")).toMatchObject({
      rawLocator: "__mcp_complete__",
      completeOutputs: [{ kind: "image", url: "https://cdn.example/no-id-1.png" }]
    });

    // F86: (a) Reordered refreshed outputs `[b, a]` match by stable id -> `[A-new, B-new]` (never `[A-new, A-new]`)
    // and (b) missing variation fails instead of duplicating variation 0.
    const multiIdProfile: McpServiceProfile = {
      ...createFakeAsyncProfile(),
      async poll(api, remoteId, context, signal) {
        const data = await api.callJson("get_job", { jobId: remoteId }, signal);
        const items = Array.isArray(data.items)
          ? (data.items as Array<{ id?: string; url: string }>)
          : [];
        return {
          state: "succeeded",
          outputs: items.map((item) => ({
            ...(item.id ? { id: item.id } : {}),
            kind: context?.outputKind ?? "image",
            url: item.url
          })),
          raw: data
        };
      }
    };
    const reorderCall = vi.fn<ExternalMcpAccess["call"]>();
    reorderCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-f86-reorder" }))
      .mockResolvedValueOnce(
        okReply({
          items: [
            { id: "a", url: "https://cdn.example/a-old.png" },
            { id: "b", url: "https://cdn.example/b-old.png" }
          ]
        })
      )
      // Refreshed poll returns `[b, a]` in reversed order!
      .mockResolvedValueOnce(
        okReply({
          items: [
            { id: "b", url: "https://cdn.example/b-new.png" },
            { id: "a", url: "https://cdn.example/a-new.png" }
          ]
        })
      );
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-f86-r", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call: reorderCall
    }));
    const reorderFetch = vi.fn<typeof fetch>(async (url) => {
      if (url === "https://cdn.example/a-old.png") {
        return new Response("Expired", { status: 410 });
      }
      if (url === "https://cdn.example/a-new.png") {
        return new Response(new Uint8Array([10]));
      }
      if (url === "https://cdn.example/b-new.png") {
        return new Response(new Uint8Array([20]));
      }
      throw new Error(`Unexpected url ${String(url)}`);
    });
    const reorderProvider = new McpGenerationProvider(multiIdProfile, {
      _userId: "u-f86-reorder",
      pollIntervalMs: 1,
      downloadOptions: { fetch: reorderFetch, initialBackoffMs: 1 }
    });
    const reordered = await reorderProvider.runGenerationWithOutputs({
      task: "text_to_image",
      modelId: "m1",
      prompt: "reordered takes"
    });
    expect(reordered.map((r) => Array.from(r.bytes))).toEqual([[10], [20]]);

    const f86Call = vi.fn<ExternalMcpAccess["call"]>();
    f86Call
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-f86" }))
      .mockResolvedValueOnce(
        okReply({
          items: [
            { url: "https://cdn.example/v1.png" },
            { url: "https://cdn.example/v2-expired.png" }
          ]
        })
      )
      // Refreshed poll returns ONLY v1 (variation 2 missing!)
      .mockResolvedValueOnce(okReply({ items: [{ url: "https://cdn.example/v1-fresh.png" }] }));
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-f86", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call: f86Call
    }));
    const f86Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([1])))
      .mockResolvedValueOnce(new Response("Expired", { status: 410 }));
    const f86Provider = new McpGenerationProvider(multiIdProfile, {
      _userId: "u-f86",
      pollIntervalMs: 1,
      downloadOptions: { fetch: f86Fetch, initialBackoffMs: 1 }
    });
    await expect(
      f86Provider.runGenerationWithOutputs({
        task: "text_to_image",
        modelId: "m1",
        prompt: "two takes"
      })
    ).rejects.toThrow(/variation 2 expired and was missing/i);
  });

  it("throws authoritative ProviderQueueTerminalError when expired-link renewal poll returns failed or cancelled (F103) and rejects duplicate original output ids (F101)", async () => {
    const terminalPollProfile: McpServiceProfile = {
      ...createFakeAsyncProfile(),
      async poll(api, remoteId, context, signal) {
        const data = await api.callJson("get_job", { jobId: remoteId }, signal);
        if (data.status === "failed") {
          return { state: "failed", error: String(data.error ?? "deleted"), raw: data };
        }
        if (data.status === "cancelled") {
          return { state: "cancelled", error: String(data.error ?? "cancelled"), raw: data };
        }
        const items = Array.isArray(data.items)
          ? (data.items as Array<{ id?: string; url: string }>)
          : [];
        return {
          state: "succeeded",
          outputs: items.map((item) => ({
            ...(item.id ? { id: item.id } : {}),
            kind: context?.outputKind ?? "image",
            url: item.url
          })),
          raw: data
        };
      }
    };

    for (const terminalState of ["failed", "cancelled"] as const) {
      const call = vi.fn<ExternalMcpAccess["call"]>();
      call
        .mockResolvedValueOnce(okReply({ models: ["m1"] }))
        .mockResolvedValueOnce(okReply({ jobId: `job-f103-${terminalState}` }))
        .mockResolvedValueOnce(
          okReply({ items: [{ id: "a", url: "https://cdn.example/expired.png" }] })
        )
        .mockResolvedValueOnce(
          okReply({ status: terminalState, error: `provider ${terminalState} job` })
        );
      setExternalMcpResolver(() => ({
        servers: async () => [
          { id: `srv-f103-${terminalState}`, name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
        ],
        tools: async () => fakeTools,
        call
      }));
      const expiredFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("Gone", { status: 410 }));
      const provider = new McpGenerationProvider(terminalPollProfile, {
        _userId: `u-f103-${terminalState}`,
        pollIntervalMs: 1,
        downloadOptions: { fetch: expiredFetch, initialBackoffMs: 1 }
      });

      const err = await provider
        .runGenerationWithOutputs({
          task: "text_to_image",
          modelId: "m1",
          prompt: `f103 ${terminalState}`
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderQueueTerminalError);
      expect((err as ProviderQueueTerminalError).state).toBe(terminalState);
      expect(isAuthoritativeProviderTerminalError(err)).toBe(true);
    }

    // F101: Duplicate original output IDs cannot match a single refreshed descriptor.
    const dupOrigCall = vi.fn<ExternalMcpAccess["call"]>();
    dupOrigCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      .mockResolvedValueOnce(okReply({ jobId: "job-f101-dup-orig" }))
      .mockResolvedValueOnce(
        okReply({
          items: [
            { id: "dup", url: "https://cdn.example/dup-1.png" },
            { id: "dup", url: "https://cdn.example/dup-2.png" }
          ]
        })
      )
      .mockResolvedValueOnce(
        okReply({ items: [{ id: "dup", url: "https://cdn.example/dup-fresh.png" }] })
      );
    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-f101-dup", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call: dupOrigCall
    }));
    const dupOrigFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Gone", { status: 410 }));
    const dupOrigProvider = new McpGenerationProvider(terminalPollProfile, {
      _userId: "u-f101-dup",
      pollIntervalMs: 1,
      downloadOptions: { fetch: dupOrigFetch, initialBackoffMs: 1 }
    });
    await expect(
      dupOrigProvider.runGenerationWithOutputs({
        task: "text_to_image",
        modelId: "m1",
        prompt: "duplicate original ids"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);
  });

  it("calls prepareGenerationSubmissionAsync before each submission (F89), records normalized outputs (F88), and binds immediate completeId before recording result in mixed batches (F90)", async () => {
    // Use real `recordGenerationReceiptAsync` behavior via a spy that still delegates to actual receipt recording.
    const actualReceipt = await vi.importActual<typeof import("../../src/generation-receipt.js")>(
      "../../src/generation-receipt.js"
    );
    vi.mocked(recordGenerationReceiptAsync).mockImplementation(
      actualReceipt.recordGenerationReceiptAsync
    );

    const mixedCall = vi.fn<ExternalMcpAccess["call"]>();
    mixedCall
      .mockResolvedValueOnce(okReply({ models: ["m1"] }))
      // Job A: async
      .mockResolvedValueOnce(okReply({ jobId: "job-A" }))
      .mockResolvedValueOnce(
        okReply({ status: "succeeded", url: "https://cdn.example/a.png", rawExtra: true })
      )
      // Job B: immediate complete
      .mockResolvedValueOnce(
        okReply({ id: "imm-B", url: "https://cdn.example/b.png" })
      );

    setExternalMcpResolver(() => ({
      servers: async () => [
        { id: "srv-mix", name: "Fake", transport: "http", url: FAKE_SERVICE_URL }
      ],
      tools: async () => fakeTools,
      call: mixedCall
    }));
    const dlFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([1])))
      .mockResolvedValueOnce(new Response(new Uint8Array([2])));
    const mixProvider = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "u-mixed",
      pollIntervalMs: 1,
      downloadOptions: { fetch: dlFetch, initialBackoffMs: 1 }
    });

    const events: string[] = [];
    const scopeResult = await runWithGenerationReceipt(
      async () => {
        await mixProvider.textToImage({
          model: { id: "m1", name: "m1", provider: "kling_mcp" },
          prompt: "job A"
        });
        await mixProvider.textToImage({
          model: { id: "m1", name: "m1", provider: "kling_mcp" },
          prompt: "job B"
        });
      },
      {
        onSubmissionStarting: async () => {
          events.push("prepare");
        },
        onProviderRequestBound: async (binding) => {
          const rec = binding as { providerRequestId?: string };
          events.push(`bind:${rec.providerRequestId}`);
        }
      }
    );

    expect(events).toEqual([
      "prepare",
      "bind:job-A",
      "prepare",
      "bind:imm-B"
    ]);
    const extracted = actualReceipt.extractAttemptProviderResults(
      scopeResult.providerResult
    );
    expect(extracted).toEqual([
      {
        providerRequestId: "job-A",
        result: {
          outputs: [{ kind: "image", url: "https://cdn.example/a.png" }]
        }
      },
      {
        providerRequestId: "imm-B",
        result: {
          kind: "complete",
          outputs: [{ kind: "image", url: "https://cdn.example/b.png" }]
        }
      }
    ]);
  });

  it("isolates catalogs and connections across two users", async () => {
    const aliceCall = vi
      .fn<ExternalMcpAccess["call"]>()
      .mockResolvedValue(okReply({ models: ["alice-model"] }));
    const bobCall = vi
      .fn<ExternalMcpAccess["call"]>()
      .mockResolvedValue(okReply({ models: ["bob-model"] }));

    setExternalMcpResolver((userId) => {
      if (userId === "alice") {
        return {
          servers: async () => [
            {
              id: "srv",
              name: "Fake",
              transport: "http",
              url: FAKE_SERVICE_URL,
              connectionId: "conn-alice",
              accountRef: "acct-alice"
            }
          ],
          tools: async () => fakeTools,
          call: aliceCall
        };
      }
      if (userId === "bob") {
        return {
          servers: async () => [
            {
              id: "srv",
              name: "Fake",
              transport: "http",
              url: FAKE_SERVICE_URL,
              connectionId: "conn-bob",
              accountRef: "acct-bob"
            }
          ],
          tools: async () => fakeTools,
          call: bobCall
        };
      }
      return null;
    });

    const alice = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "alice"
    });
    const bob = new McpGenerationProvider(createFakeAsyncProfile(), {
      _userId: "bob"
    });

    expect((await alice.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "alice-model"
    ]);
    expect((await bob.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "bob-model"
    ]);
  });

  it("keeps ElevenLabs Phase-0 scaffold unverified with zero capabilities and no guessed tool calls", async () => {
    const call = vi.fn<ExternalMcpAccess["call"]>();
    setExternalMcpResolver(() => ({
      servers: async () => [
        {
          id: "elevenlabs",
          name: "ElevenLabs",
          transport: "http",
          url: ELEVENLABS_MCP_URL
        }
      ],
      tools: async () => [],
      call
    }));

    const provider = new ElevenLabsMcpProvider({ _userId: "alice" });
    expect(provider.getCapabilities()).toEqual([]);
    expect(await provider.getAvailableTTSModels()).toEqual([]);
    expect(await provider.unavailableReason()).toMatch(/not ready/i);
    await expect(
      provider.textToSpeechEncoded({ model: "eleven_v3", text: "Hello" })
    ).rejects.toThrow(/does not support text_to_speech/i);
    expect(call).not.toHaveBeenCalled();
  });

  it("matches exact normalized URLs and never matches different hosts or paths", () => {
    const profile = { resources: [FAKE_SERVICE_URL] };
    expect(
      matchServerForProfile(
        [{ id: "a", name: "A", transport: "http", url: "https://FAKE-MCP.EXAMPLE/v1/mcp/" }],
        profile
      )?.id
    ).toBe("a");
    expect(
      matchServerForProfile(
        [{ id: "a", name: "A", transport: "http", url: "https://fake-mcp.example/v2/mcp" }],
        profile
      )
    ).toBeNull();
  });
});

describe("result-download.ts retries", () => {
  it("retries transient 503 and network errors and stops immediately on 404 or UnsafeUrlError", async () => {
    const retryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Busy", { status: 503, headers: { "Retry-After": "0" } }))
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(new Response(new Uint8Array([42, 43])));

    const bytes = await downloadResultBytes("https://cdn.example/video.mp4", {
      fetch: retryFetch,
      initialBackoffMs: 1,
      maxAttempts: 4
    });
    expect(bytes).toEqual(new Uint8Array([42, 43]));
    expect(retryFetch).toHaveBeenCalledTimes(3);

    // Non-retryable 404 fails on attempt 1.
    const notFoundFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Not found", { status: 404 }));
    await expect(
      downloadResultBytes("https://cdn.example/missing.mp4", {
        fetch: notFoundFetch,
        initialBackoffMs: 1,
        maxAttempts: 4
      })
    ).rejects.toThrow(/404/);
    expect(notFoundFetch).toHaveBeenCalledTimes(1);

    // UnsafeUrlError is never retried.
    const unsafeFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new UnsafeUrlError("Blocked private host"));
    await expect(
      downloadResultBytes("https://169.254.169.254/latest", {
        fetch: unsafeFetch,
        initialBackoffMs: 1,
        maxAttempts: 4
      })
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(unsafeFetch).toHaveBeenCalledTimes(1);
  });

  it("enforces a single unified maxAttempts budget across open + stream errors (F80)", async () => {
    const failingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.error(new Error("truncated stream"));
      }
    });
    const budgetedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Busy", { status: 503 }))
      .mockResolvedValueOnce(new Response(failingStream, { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 9]), { status: 200 }));

    await expect(
      downloadResultBytes("https://cdn.example/clip.mp4", {
        fetch: budgetedFetch,
        initialBackoffMs: 1,
        maxAttempts: 2
      })
    ).rejects.toThrow(/truncated stream/i);
    // Must NEVER exceed maxAttempts (2) across open + body read.
    expect(budgetedFetch).toHaveBeenCalledTimes(2);
  });

  it("enforces maxBytes on the streaming downloadResultMedia path without falling back (F81)", async () => {
    const streamFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
    const written: number[] = [];
    const sink = {
      save: vi.fn(async ({ stream }: { stream: ReadableStream<Uint8Array> }) => {
        for await (const chunk of stream) {
          written.push(...chunk);
        }
        return { assetId: "a1", uri: "asset://a1", contentType: "application/octet-stream" };
      })
    };

    await expect(
      runWithGenerationReceipt(
        () =>
          downloadResultMedia("https://cdn.example/big.bin", {
            fetch: streamFetch,
            maxBytes: 1,
            maxAttempts: 3,
            initialBackoffMs: 1
          }),
        { mediaSink: sink }
      )
    ).rejects.toThrow(/larger than 1 bytes/i);
    expect(written).toEqual([]);
    expect(streamFetch).toHaveBeenCalledTimes(1);
  });
});
