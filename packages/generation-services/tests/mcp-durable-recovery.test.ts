import { describe, expect, it, vi } from "vitest";
import {
  KlingMcpProvider,
  ProviderQueueTerminalError,
  clearMcpGenerationCatalogCache,
  runWithBoundMcpServer,
  setExternalMcpResolver,
  type ExternalMcpAccess,
  type ExternalMcpServerInfo,
  type GenerationRequest,
  type ProviderQueueAdapter,
  type ProviderQueueBinding,
  type ProviderQueueObservation
} from "@nodetool-ai/runtime";
import {
  AccountMismatchRecoveryError,
  DURABLE_QUEUE_PROVIDERS,
  DurableGenerationRecoveryWorker,
  ReconnectRequiredRecoveryError,
  createDurableGenerationLifecycleHooks,
  createGenerationRecoveryWorker,
  createMcpRecoveryQueueProvider,
  createProviderExpiredUrlRefresher,
  createProviderRecoveryQueueRouter,
  createRecoveryOutputFinalizer,
  generationStoreOf,
  isDurableQueueProvider,
  type RecoveryAdapterPort
} from "../src/index.js";
import { createDurableMemoryStore } from "./durable-memory-store.js";

const USER_ID = "user-1";

function klingRequest(overrides: Partial<GenerationRequest> = {}): GenerationRequest {
  return {
    provider: "kling_mcp",
    model: "kling-video-v4_0",
    capability: "text_to_video",
    nodeId: "node-1",
    workflowId: "wf-1",
    params: { prompt: "aurora over mountains" },
    origin: { surface: "chat", request_id: "req-1" },
    destination: {
      document_id: "sb-1",
      target_type: "storyboard_shot",
      target_id: "shot-1"
    },
    ...overrides
  };
}

describe("D6/T8/T9: Generalized durable queue lifecycle & MCP recovery", () => {
  it("recognizes only durable queue providers backed by registered recovery adapters (F63)", () => {
    for (const id of ["fal_ai", "kling_mcp", "elevenlabs_mcp"]) {
      expect(isDurableQueueProvider(id)).toBe(true);
      expect(DURABLE_QUEUE_PROVIDERS.has(id)).toBe(true);
    }
    expect(isDurableQueueProvider("openai")).toBe(false);
  });

  it("recovers after acceptance, submission, download, and attachment restarts with at most 1 submission", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({
      saving: "id",
      now: () => new Date(clockMs)
    });
    const attachments = new Map<
      string,
      {
        id: string;
        generation_id: string;
        output_id: string;
        target_type: string;
        target_id: string;
        document_id: string | null;
        status: string;
        selected: boolean;
        error: string | null;
        created_at: string;
        updated_at: string;
      }
    >();
    const baseStore = generationStoreOf(mem.port);
    const store = {
      ...baseStore,
      trackGenerationAttachment: async (args: {
        generationId: string;
        outputId: string;
        targetType: string;
        targetId: string;
        documentId?: string | null;
      }) => {
        const key = `${args.generationId}:${args.outputId}:${args.targetType}:${args.targetId}`;
        const existing = attachments.get(key);
        if (existing) return existing as never;
        const now = new Date(clockMs).toISOString();
        const row = {
          id: key,
          generation_id: args.generationId,
          output_id: args.outputId,
          target_type: args.targetType,
          target_id: args.targetId,
          document_id: args.documentId ?? null,
          status: "pending",
          selected: false,
          error: null,
          created_at: now,
          updated_at: now
        };
        attachments.set(key, row);
        return row as never;
      },
      transitionGenerationAttachment: async (args: {
        id: string;
        change: { status: string; selected?: boolean; error?: string | null };
      }) => {
        const row = attachments.get(args.id);
        if (!row) return { ok: false as const, error: "not_found" as const };
        const updated = {
          ...row,
          status: args.change.status,
          selected: args.change.selected ?? row.selected,
          error: args.change.error ?? null,
          updated_at: new Date(clockMs).toISOString()
        };
        attachments.set(args.id, updated);
        return { ok: true as const, row: updated as never };
      }
    };

    // Stage 1: Accept generation and simulate crash right after acceptance (before submission).
    const generationId = "a".repeat(32);
    const req = klingRequest({ id: generationId });
    await store.acceptGeneration({
      userId: USER_ID,
      input: {
        id: generationId,
        provider: "kling_mcp",
        model: req.model,
        idempotency_key: "kling_mcp:req-1",
        input_fingerprint: "fp-1",
        node_id: req.nodeId ?? "",
        capability: req.capability,
        workflow_id: req.workflowId ?? null,
        surface: "chat",
        thread_id: null,
        tool_call_id: null,
        request_id: "req-1",
        job_id: "job-1",
        project_id: "proj-1",
        parameters: req.params ?? {},
        metadata: { attachments: [req.destination] },
        document_id: req.destination?.document_id ?? null,
        endpoint: "text_to_video",
        provider_account_ref: "kling:acct-alice"
      }
    });

    const attempt = [...mem.attempts.values()][0]!;
    expect(attempt.provider).toBe("kling_mcp");
    expect(attempt.provider_account_ref).toBe("kling:acct-alice");
    expect(attempt.submission_status).toBe("accepted");

    // Expire the live worker lease to simulate a crash/restart.
    clockMs += 10 * 60_000;

    let submitCount = 0;
    let pollCount = 0;
    let downloadCount = 0;
    const attachedAssets: string[] = [];

    const mcpQueue: Pick<ProviderQueueAdapter, "bind" | "wait" | "cancel"> = {
      bind: async (binding: ProviderQueueBinding) => binding,
      wait: async (binding: ProviderQueueBinding): Promise<ProviderQueueObservation> => {
        pollCount += 1;
        expect(binding.provider).toBe("kling_mcp");
        expect(binding.providerRequestId).toBe("remote-job-101");
        return {
          provider: binding.provider,
          endpoint: binding.endpoint,
          providerRequestId: binding.providerRequestId,
          state: "succeeded",
          result: {
            outputs: [{ url: "https://cdn.kling.ai/video-101.mp4" }]
          }
        };
      },
      cancel: async () => undefined
    };

    const recoveryProvider = createProviderRecoveryQueueRouter({
      kling_mcp: createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: async () => mcpQueue
      })
    });

    const finalizeOutput = createRecoveryOutputFinalizer(
      mem.port as unknown as RecoveryAdapterPort,
      {
        fetchMedia: async () => {
          downloadCount += 1;
          return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            status: 200,
            headers: { "content-type": "video/mp4" }
          });
        }
      }
    );

    // Pass 1: Worker submits the accepted attempt once, then "restarts" before polling.
    const worker1 = new DurableGenerationRecoveryWorker({
      store,
      provider: recoveryProvider,
      finalizeOutput,
      now: () => new Date(clockMs),
      submitAccepted: async () => {
        submitCount += 1;
        return { providerRequestId: "remote-job-101" };
      }
    });
    await worker1.runOnce();
    expect(submitCount).toBe(1);
    expect(pollCount).toBe(0);
    expect([...mem.attempts.values()][0]?.provider_request_id).toBe("remote-job-101");

    // Pass 2: Simulate restart after submission — worker polls & downloads, but attachment fails once.
    clockMs += 10 * 60_000;
    let allowAttach = false;
    const worker2 = new DurableGenerationRecoveryWorker({
      store,
      provider: recoveryProvider,
      finalizeOutput,
      now: () => new Date(clockMs),
      attachOutput: async ({ output }) => {
        if (!allowAttach) return null;
        if (output.asset_id) attachedAssets.push(output.asset_id);
        return { status: "attached", selected: true, error: null };
      }
    });
    await worker2.runOnce();
    expect(submitCount).toBe(1);
    expect(pollCount).toBe(1);
    expect(downloadCount).toBe(1);
    expect(mem.assets.size).toBe(1);
    expect(attachedAssets).toHaveLength(0);

    // Pass 3: Simulate restart after download, before attachment — ZERO re-submits, ZERO re-downloads.
    clockMs += 10 * 60_000;
    allowAttach = true;
    const worker3 = new DurableGenerationRecoveryWorker({
      store,
      provider: recoveryProvider,
      finalizeOutput,
      now: () => new Date(clockMs),
      attachOutput: async ({ output }) => {
        if (output.asset_id) attachedAssets.push(output.asset_id);
        return { status: "attached", selected: true, error: null };
      }
    });
    await worker3.runOnce();

    expect(submitCount).toBe(1);
    expect(downloadCount).toBe(1);
    expect(attachedAssets).toHaveLength(1);
    expect(mem.generations.get(generationId)?.status).toBe("completed");
    expect(mem.generations.get(generationId)?.attachment_status).toBe("attached");
  });

  it("marks lost submission replies as submission_unknown with zero automatic retries", async () => {
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      jobId: "job-lost"
    });

    const generationId = "b".repeat(32);
    const req = klingRequest({
      id: generationId,
      origin: { surface: "chat", request_id: "req-lost" }
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onGenerationTerminal?.({
      generationId,
      request: req,
      status: "failed",
      output: null,
      assetIds: [],
      error:
        "kling_mcp submission reply was lost (text_to_video): socket hang up. Check the service before trying again."
    });

    const gen = mem.generations.get(generationId);
    const attempt = [...mem.attempts.values()][0];
    expect(gen?.status).toBe("needs_attention");
    expect(gen?.submission_status).toBe("submission_unknown");
    expect(gen?.next_check_at).toBeNull();
    expect(attempt?.submission_status).toBe("submission_unknown");
    expect(attempt?.next_check_at).toBeNull();
  });

  it("halts recovery without polling when the user switches to a different account", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({
      saving: "id",
      now: () => new Date(clockMs)
    });
    const attachments = new Map<
      string,
      {
        id: string;
        generation_id: string;
        output_id: string;
        target_type: string;
        target_id: string;
        document_id: string | null;
        status: string;
        selected: boolean;
        error: string | null;
        created_at: string;
        updated_at: string;
      }
    >();
    const baseStore = generationStoreOf(mem.port);
    const store = {
      ...baseStore,
      trackGenerationAttachment: async (args: {
        generationId: string;
        outputId: string;
        targetType: string;
        targetId: string;
        documentId?: string | null;
      }) => {
        const key = `${args.generationId}:${args.outputId}:${args.targetType}:${args.targetId}`;
        const existing = attachments.get(key);
        if (existing) return existing as never;
        const now = new Date(clockMs).toISOString();
        const row = {
          id: key,
          generation_id: args.generationId,
          output_id: args.outputId,
          target_type: args.targetType,
          target_id: args.targetId,
          document_id: args.documentId ?? null,
          status: "pending",
          selected: false,
          error: null,
          created_at: now,
          updated_at: now
        };
        attachments.set(key, row);
        return row as never;
      },
      transitionGenerationAttachment: async (args: {
        id: string;
        change: { status: string; selected?: boolean; error?: string | null };
      }) => {
        const row = attachments.get(args.id);
        if (!row) return { ok: false as const, error: "not_found" as const };
        const updated = {
          ...row,
          status: args.change.status,
          selected: args.change.selected ?? row.selected,
          error: args.change.error ?? null,
          updated_at: new Date(clockMs).toISOString()
        };
        attachments.set(args.id, updated);
        return { ok: true as const, row: updated as never };
      }
    };
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "c".repeat(32);
    const req = klingRequest({
      id: generationId,
      origin: { surface: "chat", request_id: "req-acct" }
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_video",
        providerRequestId: "remote-alice-job"
      },
      generationId
    );

    clockMs += 10 * 60_000;
    const createQueueSpy = vi.fn();
    const provider = createMcpRecoveryQueueProvider({
      // User switched to Bob's Kling account!
      resolveAccount: async () => ({ accountRef: "kling:acct-bob" }),
      createQueue: createQueueSpy
    });

    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort
      ),
      now: () => new Date(clockMs)
    });

    await worker.runOnce();

    // Must never construct a queue or query Alice's job under Bob's account.
    expect(createQueueSpy).not.toHaveBeenCalled();
    const gen = mem.generations.get(generationId);
    expect(gen?.status).toBe("needs_attention");
    expect(gen?.error).toMatch(/account changed/i);
    expect(gen?.next_check_at).toBeNull();
    expect([...mem.attempts.values()][0]?.next_check_at).toBeNull();
  });

  it("keeps the attempt and schedules retry when OAuth reconnect is required", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({
      saving: "id",
      now: () => new Date(clockMs)
    });
    const attachments = new Map<
      string,
      {
        id: string;
        generation_id: string;
        output_id: string;
        target_type: string;
        target_id: string;
        document_id: string | null;
        status: string;
        selected: boolean;
        error: string | null;
        created_at: string;
        updated_at: string;
      }
    >();
    const baseStore = generationStoreOf(mem.port);
    const store = {
      ...baseStore,
      trackGenerationAttachment: async (args: {
        generationId: string;
        outputId: string;
        targetType: string;
        targetId: string;
        documentId?: string | null;
      }) => {
        const key = `${args.generationId}:${args.outputId}:${args.targetType}:${args.targetId}`;
        const existing = attachments.get(key);
        if (existing) return existing as never;
        const now = new Date(clockMs).toISOString();
        const row = {
          id: key,
          generation_id: args.generationId,
          output_id: args.outputId,
          target_type: args.targetType,
          target_id: args.targetId,
          document_id: args.documentId ?? null,
          status: "pending",
          selected: false,
          error: null,
          created_at: now,
          updated_at: now
        };
        attachments.set(key, row);
        return row as never;
      },
      transitionGenerationAttachment: async (args: {
        id: string;
        change: { status: string; selected?: boolean; error?: string | null };
      }) => {
        const row = attachments.get(args.id);
        if (!row) return { ok: false as const, error: "not_found" as const };
        const updated = {
          ...row,
          status: args.change.status,
          selected: args.change.selected ?? row.selected,
          error: args.change.error ?? null,
          updated_at: new Date(clockMs).toISOString()
        };
        attachments.set(args.id, updated);
        return { ok: true as const, row: updated as never };
      }
    };
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "d".repeat(32);
    const req = klingRequest({
      id: generationId,
      origin: { surface: "chat", request_id: "req-reauth" }
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_video",
        providerRequestId: "remote-reauth-job"
      },
      generationId
    );

    clockMs += 10 * 60_000;
    const createQueueSpy = vi.fn();
    const provider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({
        accountRef: "kling:acct-alice",
        reconnectRequired: true
      }),
      createQueue: createQueueSpy
    });

    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort
      ),
      now: () => new Date(clockMs)
    });

    await worker.runOnce();

    expect(createQueueSpy).not.toHaveBeenCalled();
    const attempt = [...mem.attempts.values()][0];
    expect(attempt?.provider_request_id).toBe("remote-reauth-job");
    expect(attempt?.last_error).toMatch(/Reconnect .* to finish this take/);
    expect(attempt?.next_check_at).not.toBeNull();
    expect(new AccountMismatchRecoveryError("changed").code).toBe(
      "account_mismatch"
    );
    expect(new ReconnectRequiredRecoveryError().code).toBe(
      "reconnect_required"
    );
  });

  it("re-polls for a fresh download URL when a result link returns HTTP 403 or 410", async () => {
    const mem = createDurableMemoryStore({ saving: "id" });
    const seenUrls: string[] = [];
    const refreshExpiredUrl = vi.fn(async () => "https://cdn.kling.ai/fresh-link.mp4");

    const finalize = createRecoveryOutputFinalizer(
      mem.port as unknown as RecoveryAdapterPort,
      {
        fetchMedia: async (url) => {
          seenUrls.push(url);
          if (url.includes("expired-link")) {
            return new Response("Expired", { status: 410 });
          }
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "video/mp4" }
          });
        },
        refreshExpiredUrl
      }
    );

    const state = await finalize({
      generation: {
        id: "e".repeat(32),
        user_id: USER_ID,
        provider: "kling_mcp",
        project_id: "p1",
        workflow_id: "wf-1",
        job_id: "job-1",
        node_id: "node-1"
      } as never,
      attempt: {
        id: "att-1",
        generation_id: "e".repeat(32),
        user_id: USER_ID,
        provider: "kling_mcp"
      } as never,
      payload: {},
      descriptor: {
        outputKey: "outputs",
        outputIndex: 0,
        outputType: "media",
        providerRef: "https://cdn.kling.ai/expired-link.mp4",
        rawResult: { url: "https://cdn.kling.ai/expired-link.mp4" }
      },
      output: {
        id: "out-1",
        generation_id: "e".repeat(32),
        attempt_id: "att-1",
        status: "retrying",
        pending_import: null
      } as never,
      fence: { attemptId: "att-1", workerId: "w1", leaseVersion: 1 }
    });

    expect(refreshExpiredUrl).toHaveBeenCalledTimes(1);
    expect(seenUrls).toEqual([
      "https://cdn.kling.ai/expired-link.mp4",
      "https://cdn.kling.ai/fresh-link.mp4"
    ]);
    expect(state).toMatchObject({
      status: "ready",
      provider_ref: "https://cdn.kling.ai/fresh-link.mp4"
    });
    expect(state.asset_id).toBeTruthy();
  });

  it("persists statusLocator in provider_execution_id and forwards it to queue.bind on restart (F79)", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({
      saving: "id",
      now: () => new Date(clockMs)
    });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "f".repeat(32);
    const req = klingRequest({
      id: generationId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-locator" },
      destination: undefined
    });
    const statusLocator = JSON.stringify({
      outputKind: "image",
      accountRef: "kling:acct-alice",
      connectionId: "conn-1"
    });

    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "remote-img-77",
        statusLocator
      },
      generationId
    );

    const attempt = [...mem.attempts.values()][0]!;
    expect(attempt.provider_execution_id).toBe(statusLocator);

    clockMs += 10 * 60_000;
    let boundLocator: string | undefined;
    const provider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
      createQueue: () => ({
        bind: async (sub) => {
          boundLocator = sub.statusLocator;
          return { ...sub, bound: true };
        },
        wait: async (binding) => ({
          provider: binding.provider,
          endpoint: binding.endpoint,
          providerRequestId: binding.providerRequestId,
          state: "succeeded",
          result: { outputs: [{ url: "https://cdn.kling.ai/img-77.png" }] }
        }),
        cancel: async () => undefined
      })
    });

    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });
    await worker.runOnce();

    expect(boundLocator).toBe(statusLocator);
    expect(mem.generations.get(generationId)?.status).toBe("completed");
    expect(mem.assets.size).toBe(1);
  });

  it("marks pre-submission failures terminal with submission_status accepted and records multi-variation media outputs (F64/F65)", async () => {
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID
    });

    // F64: Pre-submission rejection before onProviderRequestBound -> terminal failed, NOT submitted/recovering.
    const failedId = "1".repeat(32);
    const failedReq = klingRequest({
      id: failedId,
      origin: { surface: "chat", request_id: "req-presubmit-fail" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: failedId, request: failedReq });
    await hooks.onGenerationTerminal?.({
      generationId: failedId,
      request: failedReq,
      status: "failed",
      output: null,
      assetIds: [],
      error: "Model does not support requested resolution"
    });
    expect(mem.generations.get(failedId)).toMatchObject({
      status: "failed",
      submission_status: "accepted",
      provider_status: "failed"
    });

    // F65: Multi-variation completion without URLs records every variation as outputType: "media" with its saved assetId.
    const okId = "2".repeat(32);
    const okReq = klingRequest({
      id: okId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-multi-media" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: okId, request: okReq });
    await hooks.onGenerationTerminal?.({
      generationId: okId,
      request: okReq,
      status: "completed",
      output: { outputs: [{ kind: "image" }, { kind: "image" }] },
      assetIds: ["asset-primary-0", "asset-variation-1"]
    });
    const outputs = [...mem.outputs.values()].filter(
      (row) => row.generation_id === okId
    );
    expect(outputs).toHaveLength(2);
    expect(outputs.map((o) => ({ type: o.output_type, asset: o.asset_id, status: o.status }))).toEqual([
      { type: "media", asset: "asset-primary-0", status: "ready" },
      { type: "media", asset: "asset-variation-1", status: "ready" }
    ]);
  });

  it("persists independent durable attempts for every paid job in a multi-variation batch and rejects failed bindings (F85)", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({
      saving: "id",
      now: () => new Date(clockMs)
    });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "3".repeat(32);
    const req = klingRequest({
      id: generationId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-batch-2" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });

    const locA = JSON.stringify({ outputKind: "image", accountRef: "kling:acct-alice", variation: 0 });
    const locB = JSON.stringify({ outputKind: "image", accountRef: "kling:acct-alice", variation: 1 });

    // Concurrent multi-variation submissions inside ONE durable generation scope.
    await Promise.all([
      hooks.onProviderRequestBound?.(
        {
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: "job-A",
          statusLocator: locA
        },
        generationId
      ),
      hooks.onProviderRequestBound?.(
        {
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: "job-B",
          statusLocator: locB
        },
        generationId
      )
    ]);

    const persistedAttempts = [...mem.attempts.values()]
      .filter((row) => row.generation_id === generationId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
    expect(persistedAttempts).toHaveLength(2);
    expect(persistedAttempts.map((a) => a.provider_request_id)).toEqual([
      "job-A",
      "job-B"
    ]);
    expect(persistedAttempts.map((a) => a.provider_execution_id)).toEqual([
      locA,
      locB
    ]);
    expect(persistedAttempts.map((a) => a.attempt_number)).toEqual([1, 2]);

    // Simulate restart: BOTH job-A and job-B are recovered from durable storage without re-submission.
    clockMs += 10 * 60_000;
    const polledIds: string[] = [];
    const provider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
      createQueue: () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async (binding) => {
          polledIds.push(binding.providerRequestId);
          return {
            provider: binding.provider,
            endpoint: binding.endpoint,
            providerRequestId: binding.providerRequestId,
            state: "succeeded",
            result: {
              outputs: [{ url: `https://cdn.kling.ai/${binding.providerRequestId}.png` }]
            }
          };
        },
        cancel: async () => undefined
      })
    });
    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });
    await worker.runOnce();

    expect(polledIds.sort()).toEqual(["job-A", "job-B"]);
    expect(mem.assets.size).toBe(2);
    expect(mem.generations.get(generationId)?.status).toBe("completed");
    expect(mem.generations.get(generationId)?.asset_ids).toHaveLength(2);

    // Also verify bindAttemptRequest returning ok: false throws (never silently ignored).
    const brokenStore = {
      ...store,
      bindAttemptRequest: async () => ({ ok: false as const, error: "conflict" as const })
    };
    const brokenHooks = createDurableGenerationLifecycleHooks({
      store: brokenStore,
      userId: USER_ID
    });
    const brokenGenId = "4".repeat(32);
    const brokenReq = klingRequest({
      id: brokenGenId,
      origin: { surface: "chat", request_id: "req-broken-bind" },
      destination: undefined
    });
    await brokenHooks.onGenerationAccepted?.({ generationId: brokenGenId, request: brokenReq });
    await expect(
      brokenHooks.onProviderRequestBound?.(
        { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-fail" },
        brokenGenId
      )
    ).rejects.toThrow(/binding rejected/i);
  });

  it("records live batch outputs against each owning attempt and computes per-attempt deterministic asset IDs (F90)", async () => {
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "3".repeat(32);
    const req = klingRequest({
      id: generationId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f90-batch" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f90-A"
      },
      generationId
    );
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f90-B"
      },
      generationId
    );

    const [attemptA, attemptB] = [...mem.attempts.values()]
      .filter((row) => row.generation_id === generationId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
    expect(attemptA?.provider_request_id).toBe("job-f90-A");
    expect(attemptB?.provider_request_id).toBe("job-f90-B");

    const batchEnvelope = {
      __nodetool_attempt_results__: [
        {
          providerRequestId: "job-f90-A",
          result: { outputs: [{ url: "https://cdn.kling.ai/f90-a.png" }] }
        },
        {
          providerRequestId: "job-f90-B",
          result: { outputs: [{ url: "https://cdn.kling.ai/f90-b.png" }] }
        }
      ]
    };

    const assetHintA = hooks.generationOutputAsset?.({
      generationId,
      request: req,
      providerResult: batchEnvelope,
      mediaIndex: 0
    });
    const assetHintB = hooks.generationOutputAsset?.({
      generationId,
      request: req,
      providerResult: batchEnvelope,
      mediaIndex: 1
    });
    expect(assetHintA?.id).toBeTruthy();
    expect(assetHintB?.id).toBeTruthy();
    expect(assetHintA?.id).not.toBe(assetHintB?.id);

    await hooks.onGenerationTerminal?.({
      generationId,
      request: req,
      status: "completed",
      output: batchEnvelope,
      assetIds: [assetHintA!.id, assetHintB!.id],
      receipt: null
    });

    const outputsA = [...mem.outputs.values()].filter(
      (row) => row.attempt_id === attemptA!.id
    );
    const outputsB = [...mem.outputs.values()].filter(
      (row) => row.attempt_id === attemptB!.id
    );
    expect(outputsA).toHaveLength(1);
    expect(outputsA[0]?.provider_ref).toBe("https://cdn.kling.ai/f90-a.png");
    expect(outputsA[0]?.asset_id).toBe(assetHintA!.id);
    expect(outputsB).toHaveLength(1);
    expect(outputsB[0]?.provider_ref).toBe("https://cdn.kling.ai/f90-b.png");
    expect(outputsB[0]?.asset_id).toBe(assetHintB!.id);
  });

  it("preserves completed sibling attempt when a later batch sibling fails or hits submission_unknown (F89)", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    // Case 1: Job A succeeds, Job B is bound then fails with explicit rejection.
    const generationId = "2".repeat(32);
    const req = klingRequest({
      id: generationId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f89-reject" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f89-A"
      },
      generationId
    );
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f89-B"
      },
      generationId
    );

    await hooks.onGenerationTerminal?.({
      generationId,
      request: req,
      status: "failed",
      output: {
        __nodetool_attempt_results__: [
          {
            providerRequestId: "job-f89-A",
            result: { outputs: [{ url: "https://cdn.kling.ai/f89-a.png" }] }
          }
        ]
      },
      assetIds: [],
      error: "Kling rejected job B: insufficient credits",
      receipt: null
    });

    const [attemptA, attemptB] = [...mem.attempts.values()]
      .filter((row) => row.generation_id === generationId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
    expect(attemptA?.provider_status).toBe("succeeded");
    expect(attemptA?.next_check_at).not.toBeNull();
    expect(attemptB?.provider_status).toBe("failed");
    expect(attemptB?.next_check_at).toBeNull();
    expect(mem.generations.get(generationId)?.status).toBe("recovering");

    // Recovery downloads Attempt A's paid output without touching failed Attempt B.
    clockMs += 10 * 60_000;
    const polledIds: string[] = [];
    const provider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
      createQueue: () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async (binding) => {
          polledIds.push(binding.providerRequestId);
          return {
            provider: binding.provider,
            endpoint: binding.endpoint,
            providerRequestId: binding.providerRequestId,
            state: "succeeded",
            result: {
              outputs: [{ url: "https://cdn.kling.ai/f89-a.png" }]
            }
          };
        },
        cancel: async () => undefined
      })
    });
    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });
    await worker.runOnce();
    expect(polledIds).not.toContain("job-f89-B");
    expect(mem.assets.size).toBe(1);
    // Mixed succeeded A + failed B preserves both A's saved asset AND B's diagnostic (F100).
    expect(mem.generations.get(generationId)?.status).toBe("needs_attention");
    expect(mem.generations.get(generationId)?.output_status).toBe("ready");
    expect(mem.generations.get(generationId)?.error).toContain("insufficient credits");
    expect(mem.generations.get(generationId)?.asset_ids).toHaveLength(1);

    // Case 2: Job A is bound, then Job B hits submission_unknown before binding.
    const gen2Id = "1".repeat(32);
    const req2 = klingRequest({
      id: gen2Id,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f89-sub-unknown" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: gen2Id, request: req2 });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f89-surviving"
      },
      gen2Id
    );
    await hooks.onGenerationTerminal?.({
      generationId: gen2Id,
      request: req2,
      status: "failed",
      output: null,
      assetIds: [],
      error: "submission_unknown: reply lost for second variation",
      receipt: null
    });
    const [survivingAttempt] = [...mem.attempts.values()].filter(
      (row) => row.generation_id === gen2Id
    );
    expect(survivingAttempt?.submission_status).toBe("submitted");
    expect(survivingAttempt?.provider_status).toBe("queued");
    expect(survivingAttempt?.next_check_at).not.toBeNull();
    expect(mem.generations.get(gen2Id)?.status).toBe("recovering");

    // Case 3 (F89 pre-submit sibling allocation): Job A completes, Job B calls
    // onSubmissionStarting before sending its billable RPC, then loses its reply
    // with NO remote ID -> Attempt 1 stays succeeded & recoverable, Attempt 2 is
    // persisted as submission_unknown, and Generation stays needs_attention even
    // after Attempt 1's asset is recovered!
    const gen3Id = "0".repeat(32);
    const req3 = klingRequest({
      id: gen3Id,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f89-pre-submit" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: gen3Id, request: req3 });
    await hooks.onSubmissionStarting?.(gen3Id);
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f89-pre-A"
      },
      gen3Id
    );
    // Second submission in batch pre-allocates sibling Attempt 2 BEFORE RPC leaves process.
    await hooks.onSubmissionStarting?.(gen3Id);
    // Job B loses its submission reply without ever receiving a remote ID.
    await hooks.onGenerationTerminal?.({
      generationId: gen3Id,
      request: req3,
      status: "failed",
      output: {
        __nodetool_attempt_results__: [
          {
            providerRequestId: "job-f89-pre-A",
            result: { outputs: [{ url: "https://cdn.kling.ai/f89-pre-a.png" }] }
          }
        ]
      },
      assetIds: [],
      error: "submission_unknown: reply lost for job B",
      receipt: null
    });

    const [preAttA, preAttB] = [...mem.attempts.values()]
      .filter((row) => row.generation_id === gen3Id)
      .sort((a, b) => a.attempt_number - b.attempt_number);
    expect(preAttA?.provider_request_id).toBe("job-f89-pre-A");
    expect(preAttA?.provider_status).toBe("succeeded");
    expect(preAttA?.next_check_at).not.toBeNull();
    expect(preAttB?.provider_request_id).toBeNull();
    expect(preAttB?.submission_status).toBe("submission_unknown");
    expect(preAttB?.provider_status).toBe("unknown");
    expect(preAttB?.next_check_at).toBeNull();
    expect(mem.generations.get(gen3Id)?.status).toBe("needs_attention");
    expect(mem.generations.get(gen3Id)?.submission_status).toBe(
      "submission_unknown"
    );

    // Recovery finishes Attempt A's paid output while preserving needs_attention for Attempt B.
    clockMs += 10 * 60_000;
    const worker3 = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });
    await worker3.runOnce();
    expect(mem.generations.get(gen3Id)?.asset_ids).toHaveLength(1);
    expect(mem.generations.get(gen3Id)?.status).toBe("needs_attention");
    expect(mem.generations.get(gen3Id)?.submission_status).toBe(
      "submission_unknown"
    );
  });

  it("keeps generation recovering in repairFromStoredOutputs when a sibling attempt is still queued (F92)", async () => {
    const clockMs = Date.now();
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const generationId = "a".repeat(31) + "9";
    const req = klingRequest({
      id: generationId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f92-repair" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId, request: req });
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f92-A"
      },
      generationId
    );
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f92-B"
      },
      generationId
    );

    const [attA, attB] = [...mem.attempts.values()]
      .filter((row) => row.generation_id === generationId)
      .sort((a, b) => a.attempt_number - b.attempt_number);

    // Simulate crash after Attempt A's manifest + ready output row were persisted,
    // while sibling Attempt B is still queued and unpolled!
    const rawA = { outputs: [{ url: "https://cdn.kling.ai/f92-a.png" }] };
    const outA = await store.recordGenerationOutput({
      userId: USER_ID,
      generationId,
      attemptId: attA!.id,
      outputKey: "outputs",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://cdn.kling.ai/f92-a.png",
      rawResult: { url: "https://cdn.kling.ai/f92-a.png" }
    });
    mem.outputs.set(outA.id, {
      ...outA,
      status: "ready",
      asset_id: "asset-f92-A"
    });
    mem.attempts.set(attA!.id, {
      ...attA!,
      submission_status: "submitted",
      provider_status: "succeeded",
      raw_result_ref: JSON.stringify(rawA),
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 5_000).toISOString()
    });
    mem.attempts.set(attB!.id, {
      ...attB!,
      submission_status: "submitted",
      provider_status: "queued",
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 1_000).toISOString()
    });
    const genRow = mem.generations.get(generationId)!;
    mem.generations.set(generationId, {
      ...genRow,
      status: "recovering",
      lease_owner: null,
      lease_expires_at: null
    });

    const polledIds: string[] = [];
    const provider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
      createQueue: () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async (binding) => {
          polledIds.push(binding.providerRequestId);
          return {
            provider: binding.provider,
            endpoint: binding.endpoint,
            providerRequestId: binding.providerRequestId,
            state: "succeeded",
            result: {
              outputs: [{ url: "https://cdn.kling.ai/f92-b.png" }]
            }
          };
        },
        cancel: async () => undefined
      })
    });
    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider,
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });

    // Attempt A repairs locally via repairFromStoredOutputs (without polling job-f92-A),
    // keeps generation recovering, releases lease, and Attempt B polls & completes with BOTH assets!
    await worker.runOnce();

    expect(polledIds).toEqual(["job-f92-B"]);
    const finalGen = mem.generations.get(generationId);
    expect(finalGen?.status).toBe("completed");
    expect(finalGen?.asset_ids).toHaveLength(2);
    expect(finalGen?.asset_ids).toContain("asset-f92-A");
  });

  it("finalizes ProviderQueueTerminalError failed and cancelled immediately without rescheduling unresolved (F95)", async () => {
    const clockMs = Date.now();
    for (const terminalState of ["failed", "cancelled"] as const) {
      const mem = createDurableMemoryStore({ saving: "id" });
      const store = generationStoreOf(mem.port);
      const hooks = createDurableGenerationLifecycleHooks({
        store,
        userId: USER_ID,
        resolveAccountRef: () => "kling:acct-alice"
      });
      const generationId =
        terminalState === "failed" ? "f".repeat(31) + "1" : "f".repeat(31) + "2";
      const req = klingRequest({
        id: generationId,
        capability: "text_to_image",
        origin: { surface: "chat", request_id: `req-f95-${terminalState}` },
        destination: undefined
      });
      await hooks.onGenerationAccepted?.({ generationId, request: req });
      await hooks.onProviderRequestBound?.(
        {
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: `job-f95-${terminalState}`
        },
        generationId
      );
      const [att] = [...mem.attempts.values()];
      mem.attempts.set(att!.id, {
        ...att!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: new Date(clockMs - 1_000).toISOString()
      });
      mem.generations.set(generationId, {
        ...mem.generations.get(generationId)!,
        lease_owner: null,
        lease_expires_at: null
      });

      const provider = createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async (binding) => {
            throw new ProviderQueueTerminalError(
              binding.provider,
              binding.providerRequestId,
              terminalState,
              {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state: terminalState,
                error: `Kling job ${terminalState}`
              }
            );
          },
          cancel: async () => undefined
        })
      });
      const worker = new DurableGenerationRecoveryWorker({
        store,
        provider,
        now: () => new Date(clockMs)
      });
      await worker.runOnce();

      const finalGen = mem.generations.get(generationId);
      const finalAtt = mem.attempts.get(att!.id);
      expect(finalGen?.status).toBe(terminalState);
      expect(finalAtt?.provider_status).toBe(terminalState);
      expect(finalAtt?.next_check_at).toBeNull();
    }
  });

  it("preserves unbound submitting sibling (F89) and unresolved sibling diagnostic (F97) without marking completed", async () => {
    const clockMs = Date.now();
    // (a) Unbound submitting sibling prevents completion during repairFromStoredOutputs (F89).
    const memA = createDurableMemoryStore({ saving: "id" });
    const storeA = generationStoreOf(memA.port);
    const hooksA = createDurableGenerationLifecycleHooks({
      store: storeA,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });
    const genAId = "e".repeat(31) + "1";
    const reqA = klingRequest({
      id: genAId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f89-unbound" },
      destination: undefined
    });
    await hooksA.onGenerationAccepted?.({ generationId: genAId, request: reqA });
    await hooksA.onProviderRequestBound?.(
      { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-a-bound" },
      genAId
    );
    await hooksA.onSubmissionStarting?.(genAId);
    const [attA1, attA2] = [...memA.attempts.values()].sort(
      (a, b) => a.attempt_number - b.attempt_number
    );
    const rawA1 = { outputs: [{ url: "https://cdn.kling.ai/a1.png" }] };
    const outA1 = await storeA.recordGenerationOutput({
      userId: USER_ID,
      generationId: genAId,
      attemptId: attA1!.id,
      outputKey: "outputs",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://cdn.kling.ai/a1.png",
      rawResult: { url: "https://cdn.kling.ai/a1.png" }
    });
    memA.outputs.set(outA1.id, { ...outA1, status: "ready", asset_id: "asset-a1" });
    memA.attempts.set(attA1!.id, {
      ...attA1!,
      submission_status: "submitted",
      provider_status: "succeeded",
      raw_result_ref: JSON.stringify(rawA1),
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 5_000).toISOString()
    });
    // Sibling attA2 stays unbound `submitting` with future next_check_at (crash before bind).
    memA.attempts.set(attA2!.id, {
      ...attA2!,
      submission_status: "submitting",
      provider_status: "unknown",
      provider_request_id: null,
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs + 60_000).toISOString()
    });
    memA.generations.set(genAId, {
      ...memA.generations.get(genAId)!,
      status: "recovering",
      lease_owner: null,
      lease_expires_at: null
    });
    const workerA = new DurableGenerationRecoveryWorker({
      store: storeA,
      provider: createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async () => {
            throw new Error("should not poll");
          },
          cancel: async () => undefined
        })
      }),
      now: () => new Date(clockMs)
    });
    await workerA.runOnce();
    expect(memA.generations.get(genAId)?.status).toBe("recovering");
    expect(memA.generations.get(genAId)?.asset_ids).toEqual(["asset-a1"]);

    // (b) Sibling in provider_status: "unresolved" keeps generation in needs_attention + error (F97).
    const memB = createDurableMemoryStore({ saving: "id" });
    const storeB = generationStoreOf(memB.port);
    const hooksB = createDurableGenerationLifecycleHooks({
      store: storeB,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });
    const genBId = "e".repeat(31) + "2";
    const reqB = klingRequest({
      id: genBId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f97-unresolved" },
      destination: undefined
    });
    await hooksB.onGenerationAccepted?.({ generationId: genBId, request: reqB });
    await hooksB.onProviderRequestBound?.(
      { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-b1" },
      genBId
    );
    await hooksB.onProviderRequestBound?.(
      { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-b2" },
      genBId
    );
    const [attB1, attB2] = [...memB.attempts.values()].sort(
      (a, b) => a.attempt_number - b.attempt_number
    );
    const rawB1 = { outputs: [{ url: "https://cdn.kling.ai/b1.png" }] };
    const outB1 = await storeB.recordGenerationOutput({
      userId: USER_ID,
      generationId: genBId,
      attemptId: attB1!.id,
      outputKey: "outputs",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://cdn.kling.ai/b1.png",
      rawResult: { url: "https://cdn.kling.ai/b1.png" }
    });
    memB.outputs.set(outB1.id, { ...outB1, status: "ready", asset_id: "asset-b1" });
    memB.attempts.set(attB1!.id, {
      ...attB1!,
      submission_status: "submitted",
      provider_status: "succeeded",
      raw_result_ref: JSON.stringify(rawB1),
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 5_000).toISOString()
    });
    memB.attempts.set(attB2!.id, {
      ...attB2!,
      submission_status: "submitted",
      provider_status: "unresolved",
      last_error: "Connected account changed",
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: null
    });
    memB.generations.set(genBId, {
      ...memB.generations.get(genBId)!,
      status: "needs_attention",
      error: "Connected account changed",
      lease_owner: null,
      lease_expires_at: null
    });
    const workerB = new DurableGenerationRecoveryWorker({
      store: storeB,
      provider: createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async () => {
            throw new Error("should not poll");
          },
          cancel: async () => undefined
        })
      }),
      now: () => new Date(clockMs)
    });
    await workerB.runOnce();
    expect(memB.generations.get(genBId)?.status).toBe("needs_attention");
    expect(memB.generations.get(genBId)?.error).toBe("Connected account changed");
    expect(memB.generations.get(genBId)?.asset_ids).toEqual(["asset-b1"]);
  });

  it("merges asset_ids against the freshly claimed post-lease generation row (F96) and requires ID match in refreshExpiredUrl (F98)", async () => {
    const clockMs = Date.now();
    // F96: concurrent sibling commits asset "B" between getGeneration and claimGenerationLease.
    const mem = createDurableMemoryStore({ saving: "id" });
    const baseStore = generationStoreOf(mem.port);
    const genId = "d".repeat(31) + "9";
    const hooks = createDurableGenerationLifecycleHooks({
      store: baseStore,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });
    const req = klingRequest({
      id: genId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f96-merge" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
    await hooks.onProviderRequestBound?.(
      { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-f96" },
      genId
    );
    const [att] = [...mem.attempts.values()];
    const raw = { outputs: [{ url: "https://cdn.kling.ai/f96-a.png" }] };
    const out = await baseStore.recordGenerationOutput({
      userId: USER_ID,
      generationId: genId,
      attemptId: att!.id,
      outputKey: "outputs",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://cdn.kling.ai/f96-a.png",
      rawResult: { url: "https://cdn.kling.ai/f96-a.png" }
    });
    mem.outputs.set(out.id, { ...out, status: "ready", asset_id: "A" });
    mem.attempts.set(att!.id, {
      ...att!,
      submission_status: "submitted",
      provider_status: "succeeded",
      raw_result_ref: JSON.stringify(raw),
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 1_000).toISOString()
    });
    mem.generations.set(genId, {
      ...mem.generations.get(genId)!,
      status: "recovering",
      asset_ids: ["existing"],
      lease_owner: null,
      lease_expires_at: null
    });

    const racingStore = {
      ...baseStore,
      claimGenerationLease: async (
        args: Parameters<typeof baseStore.claimGenerationLease>[0]
      ) => {
        // Simulate sibling committing asset "B" right before this worker claims the lease!
        const current = mem.generations.get(args.id);
        if (current) {
          mem.generations.set(args.id, {
            ...current,
            asset_ids: ["existing", "B"]
          });
        }
        return baseStore.claimGenerationLease(args);
      }
    };
    const worker = new DurableGenerationRecoveryWorker({
      store: racingStore,
      provider: createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async () => {
            throw new Error("should not poll");
          },
          cancel: async () => undefined
        })
      }),
      now: () => new Date(clockMs)
    });
    await worker.runOnce();
    expect(mem.generations.get(genId)?.asset_ids).toEqual(["existing", "B", "A"]);

    // F98: persisted output carrying id "A" MUST NOT match positional index 0 when
    // refreshed outputs omit IDs (reordered [B, A] without IDs -> returns null).
    const refresher = createProviderExpiredUrlRefresher({
      queueFor: async () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async () => ({
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: "job-f98",
          state: "succeeded",
          result: {
            outputs: [
              { kind: "image", url: "https://cdn.kling.ai/refreshed-B.png" },
              { kind: "image", url: "https://cdn.kling.ai/refreshed-A.png" }
            ]
          }
        }),
        cancel: async () => undefined
      })
    });
    const refreshedUrl = await refresher({
      generation: mem.generations.get(genId)!,
      attempt: { ...att!, user_id: USER_ID, provider_request_id: "job-f98" },
      payload: {},
      descriptor: {
        outputKey: "outputs",
        outputIndex: 0,
        outputType: "media",
        providerRef: "https://cdn.kling.ai/expired-A.png",
        rawResult: { id: "A", url: "https://cdn.kling.ai/expired-A.png" },
        storageKey: "k"
      },
      output: out,
      fence: { attemptId: att!.id, workerId: "w", leaseVersion: 1 }
    });
    expect(refreshedUrl).toBeNull();
  });

  it("propagates ProviderQueueTerminalError (failed/cancelled) and AccountMismatchRecoveryError out of HTTP 410 expired-link refresh (F95)", async () => {
    const clockMs = Date.now();
    for (const outcome of ["failed", "cancelled", "account_mismatch"] as const) {
      const mem = createDurableMemoryStore({ saving: "id" });
      const store = generationStoreOf(mem.port);
      const hooks = createDurableGenerationLifecycleHooks({
        store,
        userId: USER_ID,
        resolveAccountRef: () => "kling:acct-alice"
      });
      const genId =
        outcome === "failed"
          ? "c".repeat(31) + "1"
          : outcome === "cancelled"
            ? "c".repeat(31) + "2"
            : "c".repeat(31) + "3";
      const req = klingRequest({
        id: genId,
        capability: "text_to_image",
        origin: { surface: "chat", request_id: `req-f95-410-${outcome}` },
        destination: undefined
      });
      await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
      await hooks.onProviderRequestBound?.(
        {
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: `job-f95-410-${outcome}`
        },
        genId
      );
      await hooks.onGenerationTerminal?.({
        generationId: genId,
        request: req,
        status: "recovering",
        output: { outputs: [{ url: "https://cdn.kling.ai/expired-410.png" }] },
        assetIds: [],
        error: "pre-download crash",
        receipt: null
      });
      const [att] = [...mem.attempts.values()];
      mem.attempts.set(att!.id, {
        ...att!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: new Date(clockMs - 1_000).toISOString()
      });
      mem.generations.set(genId, {
        ...mem.generations.get(genId)!,
        lease_owner: null,
        lease_expires_at: null
      });

      const provider = createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({
          accountRef:
            outcome === "account_mismatch"
              ? "kling:acct-bob"
              : "kling:acct-alice"
        }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async (binding) => {
            throw new ProviderQueueTerminalError(
              binding.provider,
              binding.providerRequestId,
              outcome === "cancelled" ? "cancelled" : "failed",
              {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state: outcome === "cancelled" ? "cancelled" : "failed",
                error: `Kling job ${outcome} on 410 refresh`
              }
            );
          },
          cancel: async () => undefined
        })
      });

      const worker = new DurableGenerationRecoveryWorker({
        store,
        provider,
        finalizeOutput: createRecoveryOutputFinalizer(
          mem.port as unknown as RecoveryAdapterPort,
          {
            fetchMedia: async () => new Response("Expired", { status: 410 }),
            refreshExpiredUrl: createProviderExpiredUrlRefresher(provider)
          }
        ),
        now: () => new Date(clockMs)
      });
      await worker.runOnce();

      const finalGen = mem.generations.get(genId);
      const finalAtt = mem.attempts.get(att!.id);
      if (outcome === "account_mismatch") {
        expect(finalGen?.status).toBe("needs_attention");
        expect(finalAtt?.provider_status).toBe("unresolved");
        expect(finalAtt?.next_check_at).toBeNull();
      } else {
        expect(finalGen?.status).toBe(outcome);
        expect(finalAtt?.provider_status).toBe(outcome);
        expect(finalAtt?.next_check_at).toBeNull();
      }
    }
  });

  it("keeps account-mismatch attempt scheduled under generation-lease contention until needs_attention commits (F97)", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({ saving: "id" });
    const baseStore = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store: baseStore,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });
    const genId = "b".repeat(31) + "7";
    const req = klingRequest({
      id: genId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f97-contention" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
    await hooks.onProviderRequestBound?.(
      { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-f97-c" },
      genId
    );
    const [att] = [...mem.attempts.values()];
    mem.attempts.set(att!.id, {
      ...att!,
      lease_owner: null,
      lease_expires_at: null,
      next_check_at: new Date(clockMs - 1_000).toISOString()
    });
    // Another worker currently holds the generation lease!
    mem.generations.set(genId, {
      ...mem.generations.get(genId)!,
      status: "recovering",
      lease_owner: "other-worker",
      lease_expires_at: new Date(clockMs + 30_000).toISOString()
    });

    const mismatchProvider = createMcpRecoveryQueueProvider({
      resolveAccount: async () => ({ accountRef: "kling:acct-bob" }),
      createQueue: () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async () => {
          throw new Error("must not poll mismatched account");
        },
        cancel: async () => undefined
      })
    });
    const worker = new DurableGenerationRecoveryWorker({
      store: baseStore,
      provider: mismatchProvider,
      now: () => new Date(clockMs)
    });

    // Pass 1: generation lease is contended -> attempt MUST remain due (NOT cleared/unresolved).
    await worker.runOnce();
    const midAtt = mem.attempts.get(att!.id);
    expect(midAtt?.provider_status).not.toBe("unresolved");
    expect(midAtt?.next_check_at).not.toBeNull();
    expect(mem.generations.get(genId)?.status).toBe("recovering");

    // Pass 2: after other worker's lease expires -> generation commits needs_attention & attempt settles!
    clockMs += 60_000;
    await worker.runOnce();
    const finalAtt = mem.attempts.get(att!.id);
    expect(mem.generations.get(genId)?.status).toBe("needs_attention");
    expect(finalAtt?.provider_status).toBe("unresolved");
    expect(finalAtt?.next_check_at).toBeNull();
  });

  it("derives identical aggregate generation state for mixed succeeded + failed/cancelled siblings in BOTH completion orders (F100)", async () => {
    for (const badState of ["failed", "cancelled"] as const) {
      const snapshots: Array<{
        status: string;
        provider_status: string;
        output_status: string;
        error: string | null;
        assetCount: number;
      }> = [];

      for (const order of ["bad-first", "good-first"] as const) {
        const clockMs = Date.now();
        const mem = createDurableMemoryStore({ saving: "id" });
        const store = generationStoreOf(mem.port);
        const hooks = createDurableGenerationLifecycleHooks({
          store,
          userId: USER_ID,
          resolveAccountRef: () => "kling:acct-alice"
        });
        const genId =
          `${badState === "failed" ? "9" : "8"}${order === "bad-first" ? "1" : "2"}`.padEnd(
            32,
            "0"
          );
        const req = klingRequest({
          id: genId,
          capability: "text_to_image",
          origin: { surface: "chat", request_id: `req-f100-${badState}-${order}` },
          destination: undefined
        });
        await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
        await hooks.onProviderRequestBound?.(
          { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-good" },
          genId
        );
        await hooks.onProviderRequestBound?.(
          { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-bad" },
          genId
        );
        const [attGood, attBad] = [...mem.attempts.values()].sort(
          (a, b) => a.attempt_number - b.attempt_number
        );
        const firstCheck = new Date(clockMs - 5_000).toISOString();
        const secondCheck = new Date(clockMs - 1_000).toISOString();
        mem.attempts.set(attGood!.id, {
          ...attGood!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: order === "good-first" ? firstCheck : secondCheck
        });
        mem.attempts.set(attBad!.id, {
          ...attBad!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: order === "bad-first" ? firstCheck : secondCheck
        });
        mem.generations.set(genId, {
          ...mem.generations.get(genId)!,
          status: "recovering",
          lease_owner: null,
          lease_expires_at: null
        });

        const provider = createMcpRecoveryQueueProvider({
          resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
          createQueue: () => ({
            bind: async (sub) => ({ ...sub, bound: true }),
            wait: async (binding) => {
              if (binding.providerRequestId === "job-bad") {
                throw new ProviderQueueTerminalError(
                  binding.provider,
                  binding.providerRequestId,
                  badState,
                  {
                    provider: binding.provider,
                    endpoint: binding.endpoint,
                    providerRequestId: binding.providerRequestId,
                    state: badState,
                    error: `sibling ${badState} detail`
                  }
                );
              }
              return {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state: "succeeded",
                result: {
                  outputs: [{ url: "https://cdn.kling.ai/good-sibling.png" }]
                }
              };
            },
            cancel: async () => undefined
          })
        });
        const worker = new DurableGenerationRecoveryWorker({
          store,
          provider,
          finalizeOutput: createRecoveryOutputFinalizer(
            mem.port as unknown as RecoveryAdapterPort,
            {
              fetchMedia: async () =>
                new Response(new Uint8Array([137, 80, 78, 71]), {
                  status: 200,
                  headers: { "content-type": "image/png" }
                })
            }
          ),
          now: () => new Date(clockMs)
        });
        await worker.runOnce();

        const finalGen = mem.generations.get(genId)!;
        snapshots.push({
          status: finalGen.status,
          provider_status: finalGen.provider_status,
          output_status: finalGen.output_status,
          error: finalGen.error,
          assetCount: finalGen.asset_ids?.length ?? 0
        });
      }

      // Both completion orders MUST produce the exact same aggregate projection!
      expect(snapshots[0]).toEqual(snapshots[1]);
      expect(snapshots[0]).toMatchObject({
        status: "needs_attention",
        provider_status: "succeeded",
        output_status: "ready",
        assetCount: 1
      });
      expect(snapshots[0]!.error).toContain(`sibling ${badState} detail`);
    }
  });

  it("preserves committed attachment_status='attached' identically in both completion orders with destination attachment enabled (F100)", async () => {
    for (const badState of ["failed", "cancelled"] as const) {
      const snapshots: Array<{
        status: string;
        provider_status: string;
        output_status: string;
        attachment_status: string;
        error: string | null;
        assetCount: number;
      }> = [];

      for (const order of ["bad-first", "good-first"] as const) {
        const clockMs = Date.now();
        const mem = createDurableMemoryStore({ saving: "id" });
        const attachments = new Map<
          string,
          {
            id: string;
            generation_id: string;
            output_id: string;
            target_type: string;
            target_id: string;
            document_id: string | null;
            status: string;
            selected: boolean;
            error: string | null;
            created_at: string;
            updated_at: string;
          }
        >();
        const baseStore = generationStoreOf(mem.port);
        const store = {
          ...baseStore,
          trackGenerationAttachment: async (args: {
            generationId: string;
            outputId: string;
            targetType: string;
            targetId: string;
            documentId?: string | null;
            selected?: boolean;
          }) => {
            const key = `${args.generationId}:${args.outputId}:${args.targetType}:${args.targetId}`;
            const existing = attachments.get(key);
            if (existing) return existing as never;
            const now = new Date(clockMs).toISOString();
            const row = {
              id: key,
              generation_id: args.generationId,
              output_id: args.outputId,
              target_type: args.targetType,
              target_id: args.targetId,
              document_id: args.documentId ?? null,
              status: "pending",
              selected: args.selected ?? true,
              error: null,
              created_at: now,
              updated_at: now
            };
            attachments.set(key, row);
            return row as never;
          },
          transitionGenerationAttachment: async (args: {
            id: string;
            change: { status: string; selected?: boolean; error?: string | null };
          }) => {
            const row = attachments.get(args.id);
            if (!row) return { ok: false as const, error: "not_found" as const };
            const updated = {
              ...row,
              status: args.change.status,
              selected: args.change.selected ?? row.selected,
              error: args.change.error ?? null,
              updated_at: new Date(clockMs).toISOString()
            };
            attachments.set(args.id, updated);
            return { ok: true as const, row: updated as never };
          }
        };
        const hooks = createDurableGenerationLifecycleHooks({
          store,
          userId: USER_ID,
          resolveAccountRef: () => "kling:acct-alice"
        });
        const genId =
          `${badState === "failed" ? "7" : "6"}${order === "bad-first" ? "1" : "2"}`.padEnd(
            32,
            "0"
          );
        const req = klingRequest({
          id: genId,
          capability: "text_to_image",
          origin: { surface: "chat", request_id: `req-f100-att-${badState}-${order}` },
          destination: {
            document_id: "board-1",
            target_type: "storyboard_keyframe",
            target_id: "shot-1",
            selected: true
          }
        });
        await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
        await hooks.onProviderRequestBound?.(
          { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-good" },
          genId
        );
        await hooks.onProviderRequestBound?.(
          { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-bad" },
          genId
        );
        hooks.dispose();
        const [attGood, attBad] = [...mem.attempts.values()].sort(
          (a, b) => a.attempt_number - b.attempt_number
        );
        const firstCheck = new Date(clockMs - 5_000).toISOString();
        const secondCheck = new Date(clockMs - 1_000).toISOString();
        mem.attempts.set(attGood!.id, {
          ...attGood!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: order === "good-first" ? firstCheck : secondCheck
        });
        mem.attempts.set(attBad!.id, {
          ...attBad!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: order === "bad-first" ? firstCheck : secondCheck
        });
        mem.generations.set(genId, {
          ...mem.generations.get(genId)!,
          status: "recovering",
          lease_owner: null,
          lease_expires_at: null
        });

        const provider = createMcpRecoveryQueueProvider({
          resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
          createQueue: () => ({
            bind: async (sub) => ({ ...sub, bound: true }),
            wait: async (binding) => {
              if (binding.providerRequestId === "job-bad") {
                throw new ProviderQueueTerminalError(
                  binding.provider,
                  binding.providerRequestId,
                  badState,
                  {
                    provider: binding.provider,
                    endpoint: binding.endpoint,
                    providerRequestId: binding.providerRequestId,
                    state: badState,
                    error: `attached sibling ${badState} detail`
                  }
                );
              }
              return {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state: "succeeded",
                result: {
                  outputs: [{ url: "https://cdn.kling.ai/good-attached.png" }]
                }
              };
            },
            cancel: async () => undefined
          })
        });
        const worker = new DurableGenerationRecoveryWorker({
          store,
          provider,
          finalizeOutput: createRecoveryOutputFinalizer(
            mem.port as unknown as RecoveryAdapterPort,
            {
              fetchMedia: async () =>
                new Response(new Uint8Array([137, 80, 78, 71]), {
                  status: 200,
                  headers: { "content-type": "image/png" }
                })
            }
          ),
          attachOutput: async () => ({
            status: "attached",
            selected: true,
            error: null
          }),
          now: () => new Date(clockMs)
        });
        await worker.runOnce();

        const finalGen = mem.generations.get(genId)!;
        snapshots.push({
          status: finalGen.status,
          provider_status: finalGen.provider_status,
          output_status: finalGen.output_status,
          attachment_status: finalGen.attachment_status,
          error: finalGen.error,
          assetCount: finalGen.asset_ids?.length ?? 0
        });
      }

      expect(snapshots[0]).toEqual(snapshots[1]);
      expect(snapshots[0]).toMatchObject({
        status: "needs_attention",
        provider_status: "succeeded",
        output_status: "ready",
        attachment_status: "attached",
        assetCount: 1
      });
    }
  });

  it("aggregates unsuccessful failed + cancelled siblings deterministically to failed in both orders (F102) and rejects duplicate original IDs in refreshExpiredUrl (F101)", async () => {
    const snapshots: Array<{
      status: string;
      provider_status: string;
      output_status: string;
      error: string | null;
    }> = [];

    for (const order of ["failed-first", "cancelled-first"] as const) {
      const clockMs = Date.now();
      const mem = createDurableMemoryStore({ saving: "id" });
      const store = generationStoreOf(mem.port);
      const hooks = createDurableGenerationLifecycleHooks({
        store,
        userId: USER_ID,
        resolveAccountRef: () => "kling:acct-alice"
      });
      const genId =
        `5${order === "failed-first" ? "1" : "2"}`.padEnd(32, "0");
      const req = klingRequest({
        id: genId,
        capability: "text_to_image",
        origin: { surface: "chat", request_id: `req-f102-${order}` },
        destination: undefined
      });
      await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
      await hooks.onProviderRequestBound?.(
        { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-failed" },
        genId
      );
      await hooks.onProviderRequestBound?.(
        { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-cancelled" },
        genId
      );
      hooks.dispose();
      const [attFail, attCancel] = [...mem.attempts.values()].sort(
        (a, b) => a.attempt_number - b.attempt_number
      );
      const firstCheck = new Date(clockMs - 5_000).toISOString();
      const secondCheck = new Date(clockMs - 1_000).toISOString();
      mem.attempts.set(attFail!.id, {
        ...attFail!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: order === "failed-first" ? firstCheck : secondCheck
      });
      mem.attempts.set(attCancel!.id, {
        ...attCancel!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: order === "cancelled-first" ? firstCheck : secondCheck
      });
      mem.generations.set(genId, {
        ...mem.generations.get(genId)!,
        status: "recovering",
        lease_owner: null,
        lease_expires_at: null
      });

      const provider = createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async (binding) => {
            const state =
              binding.providerRequestId === "job-failed" ? "failed" : "cancelled";
            throw new ProviderQueueTerminalError(
              binding.provider,
              binding.providerRequestId,
              state,
              {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state,
                error:
                  state === "failed"
                    ? "provider failure diagnostic"
                    : "user cancelled job"
              }
            );
          },
          cancel: async () => undefined
        })
      });
      const worker = new DurableGenerationRecoveryWorker({
        store,
        provider,
        now: () => new Date(clockMs)
      });
      await worker.runOnce();

      const finalGen = mem.generations.get(genId)!;
      snapshots.push({
        status: finalGen.status,
        provider_status: finalGen.provider_status,
        output_status: finalGen.output_status,
        error: finalGen.error
      });
    }

    expect(snapshots[0]).toEqual(snapshots[1]);
    expect(snapshots[0]).toMatchObject({
      status: "failed",
      provider_status: "failed",
      output_status: "unavailable"
    });
    expect(snapshots[0]!.error).toContain("provider failure diagnostic");

    // F101 durable edge check: duplicate original outputs claiming the same id "A"
    // must be rejected (return null) rather than mapping both slots onto one refreshed URL.
    const refresher = createProviderExpiredUrlRefresher({
      queueFor: async () => ({
        bind: async (sub) => ({ ...sub, bound: true }),
        wait: async () => ({
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: "job-f101-dup",
          state: "succeeded",
          result: {
            outputs: [{ id: "A", kind: "image", url: "https://cdn.kling.ai/fresh-A.png" }]
          }
        }),
        cancel: async () => undefined
      })
    });
    const dupOriginalManifest = {
      outputs: [
        { id: "A", kind: "image", url: "https://cdn.kling.ai/old-A1.png" },
        { id: "A", kind: "image", url: "https://cdn.kling.ai/old-A2.png" }
      ]
    };
    const refreshed = await refresher({
      generation: { id: "g".repeat(32), user_id: USER_ID, provider: "kling_mcp" } as never,
      attempt: {
        id: "att-f101",
        generation_id: "g".repeat(32),
        user_id: USER_ID,
        provider: "kling_mcp",
        provider_request_id: "job-f101-dup",
        raw_result_ref: JSON.stringify(dupOriginalManifest)
      } as never,
      payload: dupOriginalManifest,
      descriptor: {
        outputKey: "outputs",
        outputIndex: 0,
        outputType: "media",
        providerRef: "https://cdn.kling.ai/old-A1.png",
        rawResult: { id: "A", url: "https://cdn.kling.ai/old-A1.png" },
        storageKey: "k"
      },
      output: { id: "out-f101" } as never,
      fence: { attemptId: "att-f101", workerId: "w", leaseVersion: 1 }
    });
    expect(refreshed).toBeNull();
  });

  it("selects identical generation error diagnostic across two failed siblings regardless of completion order (F105)", async () => {
    const errors: Array<string | null> = [];
    for (const order of ["att1-first", "att2-first"] as const) {
      const clockMs = Date.now();
      const mem = createDurableMemoryStore({ saving: "id" });
      const store = generationStoreOf(mem.port);
      const hooks = createDurableGenerationLifecycleHooks({
        store,
        userId: USER_ID,
        resolveAccountRef: () => "kling:acct-alice"
      });
      const genId =
        `4${order === "att1-first" ? "1" : "2"}`.padEnd(32, "0");
      const req = klingRequest({
        id: genId,
        capability: "text_to_image",
        origin: { surface: "chat", request_id: `req-f105-${order}` },
        destination: undefined
      });
      await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
      await hooks.onProviderRequestBound?.(
        { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-fail-1" },
        genId
      );
      await hooks.onProviderRequestBound?.(
        { provider: "kling_mcp", endpoint: "text_to_image", providerRequestId: "job-fail-2" },
        genId
      );
      hooks.dispose();
      const [att1, att2] = [...mem.attempts.values()].sort(
        (a, b) => a.attempt_number - b.attempt_number
      );
      const firstCheck = new Date(clockMs - 5_000).toISOString();
      const secondCheck = new Date(clockMs - 1_000).toISOString();
      mem.attempts.set(att1!.id, {
        ...att1!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: order === "att1-first" ? firstCheck : secondCheck
      });
      mem.attempts.set(att2!.id, {
        ...att2!,
        lease_owner: null,
        lease_expires_at: null,
        next_check_at: order === "att2-first" ? firstCheck : secondCheck
      });
      mem.generations.set(genId, {
        ...mem.generations.get(genId)!,
        status: "recovering",
        lease_owner: null,
        lease_expires_at: null
      });

      const provider = createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async (binding) => {
            throw new ProviderQueueTerminalError(
              binding.provider,
              binding.providerRequestId,
              "failed",
              {
                provider: binding.provider,
                endpoint: binding.endpoint,
                providerRequestId: binding.providerRequestId,
                state: "failed",
                error:
                  binding.providerRequestId === "job-fail-1"
                    ? "attempt-1-diagnostic"
                    : "attempt-2-diagnostic"
              }
            );
          },
          cancel: async () => undefined
        })
      });
      const worker = new DurableGenerationRecoveryWorker({
        store,
        provider,
        now: () => new Date(clockMs)
      });
      await worker.runOnce();
      errors.push(mem.generations.get(genId)?.error ?? null);
    }

    expect(errors[0]).toBe(errors[1]);
    expect(errors[0]).toContain("attempt-1-diagnostic");
  });

  it("does not treat a preallocated sibling rejected before binding as pending during recovery (F106)", async () => {
    let clockMs = Date.now();
    const mem = createDurableMemoryStore({ saving: "id" });
    const store = generationStoreOf(mem.port);
    const hooks = createDurableGenerationLifecycleHooks({
      store,
      userId: USER_ID,
      resolveAccountRef: () => "kling:acct-alice"
    });

    const genId = "2".repeat(31) + "6";
    const req = klingRequest({
      id: genId,
      capability: "text_to_image",
      origin: { surface: "chat", request_id: "req-f106-prealloc-reject" },
      destination: undefined
    });
    await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
    await hooks.onSubmissionStarting?.(genId);
    await hooks.onProviderRequestBound?.(
      {
        provider: "kling_mcp",
        endpoint: "text_to_image",
        providerRequestId: "job-f106-A"
      },
      genId
    );
    // Preallocate sibling B before its billable RPC, then B is explicitly
    // rejected BEFORE receiving a remote ID (`provider_request_id: null`).
    await hooks.onSubmissionStarting?.(genId);
    await hooks.onGenerationTerminal?.({
      generationId: genId,
      request: req,
      status: "failed",
      output: {
        __nodetool_attempt_results__: [
          {
            providerRequestId: "job-f106-A",
            result: { outputs: [{ url: "https://cdn.kling.ai/f106-a.png" }] }
          }
        ]
      },
      assetIds: [],
      error: "Kling rejected variation B before binding: content policy",
      receipt: null
    });

    const [attA, attB] = [...mem.attempts.values()]
      .filter((row) => row.generation_id === genId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
    expect(attA?.provider_status).toBe("succeeded");
    expect(attB?.provider_request_id).toBeNull();
    expect(attB?.submission_status).toBe("accepted");
    expect(attB?.provider_status).toBe("failed");
    expect(attB?.next_check_at).toBeNull();

    // Recovery finishes downloading Attempt A and MUST settle immediately to
    // `needs_attention` (NEVER stuck in `recovering` waiting on failed Attempt B!).
    clockMs += 10 * 60_000;
    const worker = new DurableGenerationRecoveryWorker({
      store,
      provider: createMcpRecoveryQueueProvider({
        resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
        createQueue: () => ({
          bind: async (sub) => ({ ...sub, bound: true }),
          wait: async () => {
            throw new Error("must not poll already-succeeded Attempt A");
          },
          cancel: async () => undefined
        })
      }),
      finalizeOutput: createRecoveryOutputFinalizer(
        mem.port as unknown as RecoveryAdapterPort,
        {
          fetchMedia: async () =>
            new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" }
            })
        }
      ),
      now: () => new Date(clockMs)
    });
    await worker.runOnce();

    const finalGen = mem.generations.get(genId);
    expect(finalGen?.status).toBe("needs_attention");
    expect(finalGen?.output_status).toBe("ready");
    expect(finalGen?.asset_ids).toHaveLength(1);
    expect(finalGen?.error).toContain("content policy");
    expect(finalGen?.next_check_at).toBeNull();
  });

  it("settles real KlingMcpProvider queue adapter responses with success:false and failed/cancelled terminally without rescheduling (F110)", async () => {
    const serverInfo: ExternalMcpServerInfo = {
      id: "kling_ai",
      name: "Kling AI",
      transport: "http",
      url: "https://kling.ai/mcp",
      authType: "oauth",
      connected: true,
      connectionId: "conn-kling-f110",
      signInAt: "2026-12-30T10:00:00.000Z",
      rowVersion: 1,
      accountRef: "kling:acct-alice",
      accountLabel: "alice@kling.ai",
      generationEnabled: true,
      backgroundEnabled: true,
      reconnectRequired: false
    };
    const klingTools = [
      { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
      {
        name: "query_tasks",
        inputSchema: {
          type: "object",
          properties: { generationId: { type: "string" } },
          required: ["generationId"]
        },
        readOnly: true
      }
    ];

    try {
      for (const terminalState of ["failed", "cancelled"] as const) {
        clearMcpGenerationCatalogCache();
        let queryCalls = 0;
        const mcpAccess: ExternalMcpAccess = {
          servers: async () => [serverInfo],
          tools: async () => klingTools,
          call: async (_serverId, toolName) => {
            if (toolName === "query_tasks") {
              queryCalls += 1;
              return {
                text: JSON.stringify({
                  status: terminalState,
                  success: false,
                  message: `Kling reported ${terminalState}`
                }),
                isError: false,
                images: [],
                links: []
              };
            }
            throw new Error(`Unexpected tool ${toolName}`);
          }
        };
        setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

        const clockMs = Date.now();
        const mem = createDurableMemoryStore({ saving: "id" });
        const store = generationStoreOf(mem.port);
        const hooks = createDurableGenerationLifecycleHooks({
          store,
          userId: USER_ID,
          resolveAccountRef: () => "kling:acct-alice"
        });
        const genId =
          terminalState === "failed" ? "1".repeat(31) + "a" : "1".repeat(31) + "b";
        const req = klingRequest({
          id: genId,
          capability: "text_to_image",
          origin: { surface: "chat", request_id: `req-f110-${terminalState}` },
          destination: undefined
        });
        await hooks.onGenerationAccepted?.({ generationId: genId, request: req });
        await hooks.onProviderRequestBound?.(
          {
            provider: "kling_mcp",
            endpoint: "text_to_image",
            providerRequestId: `job-f110-${terminalState}`,
            statusLocator: JSON.stringify({
              outputKind: "image",
              accountRef: "kling:acct-alice",
              connectionId: "conn-kling-f110",
              signInAt: "2026-12-30T10:00:00.000Z"
            })
          },
          genId
        );
        hooks.dispose();

        const [att] = [...mem.attempts.values()];
        mem.attempts.set(att!.id, {
          ...att!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: new Date(clockMs - 1_000).toISOString()
        });
        mem.generations.set(genId, {
          ...mem.generations.get(genId)!,
          lease_owner: null,
          lease_expires_at: null
        });

        // Use real KlingMcpProvider.createQueueAdapter() (real parseJsonReply +
        // real KLING_SERVICE_PROFILE.poll) inside createGenerationRecoveryWorker!
        const realKlingProvider = createMcpRecoveryQueueProvider({
          resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
          createQueue: () => {
            const provider = new KlingMcpProvider({ _userId: USER_ID });
            const adapter = provider.createQueueAdapter();
            return {
              bind: (sub) =>
                runWithBoundMcpServer(serverInfo, () => adapter.bind(sub)),
              wait: (binding, opts) =>
                runWithBoundMcpServer(serverInfo, () =>
                  adapter.wait(binding, opts)
                ),
              cancel: (binding, opts) =>
                runWithBoundMcpServer(serverInfo, () =>
                  adapter.cancel(binding, opts)
                )
            };
          }
        });
        const worker = createGenerationRecoveryWorker(mem.port, {
          provider: realKlingProvider,
          now: () => new Date(clockMs)
        });
        await worker.runOnce();

        expect(queryCalls).toBe(1);
        const finalGen = mem.generations.get(genId);
        const finalAtt = mem.attempts.get(att!.id);
        expect(finalGen?.status).toBe(terminalState);
        expect(finalGen?.provider_status).toBe(terminalState);
        expect(finalGen?.output_status).toBe("unavailable");
        expect(finalAtt?.provider_status).toBe(terminalState);
        expect(finalAtt?.next_check_at).toBeNull();
      }
    } finally {
      setExternalMcpResolver(null);
      clearMcpGenerationCatalogCache();
    }
  });

  it("keeps real KlingMcpProvider durable recovery recovering on non-terminal ok:false query_tasks replies and completes on a later pass (F111)", async () => {
    const serverInfo: ExternalMcpServerInfo = {
      id: "kling_ai",
      name: "Kling AI",
      transport: "http",
      url: "https://kling.ai/mcp",
      authType: "oauth",
      connected: true,
      connectionId: "conn-kling-f111",
      signInAt: "2026-12-30T10:00:00.000Z",
      rowVersion: 1,
      accountRef: "kling:acct-alice",
      accountLabel: "alice@kling.ai",
      generationEnabled: true,
      backgroundEnabled: true,
      reconnectRequired: false
    };
    const klingTools = [
      { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
      {
        name: "query_tasks",
        inputSchema: {
          type: "object",
          properties: { generationId: { type: "string" } },
          required: ["generationId"]
        },
        readOnly: true
      }
    ];
    const transientCases = [
      {
        label: "running",
        genId: "1".repeat(31) + "c",
        payload: { ok: false, data: { status: "running" } }
      },
      {
        label: "temporarily-unavailable",
        genId: "1".repeat(31) + "d",
        payload: { ok: false, message: "temporarily unavailable" }
      }
    ] as const;

    try {
      for (const tc of transientCases) {
        clearMcpGenerationCatalogCache();
        let transientPhase = true;
        let queryCalls = 0;
        let submitCalls = 0;
        let downloadCalls = 0;
        const expectedUrl = `https://cdn.kling.ai/f111-${tc.label}.png`;
        const mcpAccess: ExternalMcpAccess = {
          servers: async () => [serverInfo],
          tools: async () => klingTools,
          call: async (_serverId, toolName) => {
            if (toolName === "query_tasks") {
              queryCalls += 1;
              if (transientPhase) {
                return {
                  text: JSON.stringify(tc.payload),
                  isError: false,
                  images: [],
                  links: []
                };
              }
              return {
                text: JSON.stringify({
                  status: "completed",
                  images: [{ id: `var-f111-${tc.label}`, url: expectedUrl }]
                }),
                isError: false,
                images: [],
                links: []
              };
            }
            submitCalls += 1;
            throw new Error(`Unexpected tool ${toolName}`);
          }
        };
        setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

        let clockMs = Date.now();
        const mem = createDurableMemoryStore({
          saving: "id",
          now: () => new Date(clockMs)
        });
        const store = generationStoreOf(mem.port);
        const hooks = createDurableGenerationLifecycleHooks({
          store,
          userId: USER_ID,
          resolveAccountRef: () => "kling:acct-alice"
        });
        const req = klingRequest({
          id: tc.genId,
          capability: "text_to_image",
          origin: { surface: "chat", request_id: `req-f111-${tc.label}` },
          destination: undefined
        });
        await hooks.onGenerationAccepted?.({ generationId: tc.genId, request: req });
        await hooks.onProviderRequestBound?.(
          {
            provider: "kling_mcp",
            endpoint: "text_to_image",
            providerRequestId: `job-f111-${tc.label}`,
            statusLocator: JSON.stringify({
              outputKind: "image",
              accountRef: "kling:acct-alice",
              connectionId: "conn-kling-f111",
              signInAt: "2026-12-30T10:00:00.000Z"
            })
          },
          tc.genId
        );
        hooks.dispose();

        const [att] = [...mem.attempts.values()];
        mem.attempts.set(att!.id, {
          ...att!,
          lease_owner: null,
          lease_expires_at: null,
          next_check_at: new Date(clockMs - 1_000).toISOString()
        });
        mem.generations.set(tc.genId, {
          ...mem.generations.get(tc.genId)!,
          status: "recovering",
          lease_owner: null,
          lease_expires_at: null
        });

        const realKlingProvider = createMcpRecoveryQueueProvider({
          resolveAccount: async () => ({ accountRef: "kling:acct-alice" }),
          createQueue: () => {
            const provider = new KlingMcpProvider({
              _userId: USER_ID,
              pollIntervalMs: 1,
              pollTransientBackoffMs: 1,
              pollMaxTransientFailures: 1
            });
            const adapter = provider.createQueueAdapter();
            return {
              bind: (sub) =>
                runWithBoundMcpServer(serverInfo, () => adapter.bind(sub)),
              wait: (binding, opts) =>
                runWithBoundMcpServer(serverInfo, () =>
                  adapter.wait(binding, opts)
                ),
              cancel: (binding, opts) =>
                runWithBoundMcpServer(serverInfo, () =>
                  adapter.cancel(binding, opts)
                )
            };
          }
        });
        const worker = createGenerationRecoveryWorker(mem.port, {
          provider: realKlingProvider,
          finalizeOutput: createRecoveryOutputFinalizer(
            mem.port as unknown as RecoveryAdapterPort,
            {
              fetchMedia: async (url) => {
                downloadCalls += 1;
                expect(url).toBe(expectedUrl);
                return new Response(new Uint8Array([137, 80, 78, 71]), {
                  status: 200,
                  headers: { "content-type": "image/png" }
                });
              }
            }
          ),
          now: () => new Date(clockMs)
        });

        // Pass 1: transient non-terminal ok:false reply must keep recovering, not fail.
        await worker.runOnce();

        expect(submitCalls).toBe(0);
        expect(queryCalls).toBeGreaterThanOrEqual(1);
        expect(downloadCalls).toBe(0);
        const genAfterTransient = mem.generations.get(tc.genId);
        const attAfterTransient = mem.attempts.get(att!.id);
        expect(genAfterTransient?.status).toBe("recovering");
        expect(genAfterTransient?.status).not.toBe("failed");
        expect(attAfterTransient?.provider_status).not.toBe("failed");
        expect(attAfterTransient?.provider_status).not.toBe("cancelled");
        expect(attAfterTransient?.next_check_at).not.toBeNull();

        // Pass 2: subsequent poll succeeds and saves the asset with zero extra submits.
        transientPhase = false;
        clockMs += 10 * 60_000;
        await worker.runOnce();

        expect(submitCalls).toBe(0);
        expect(downloadCalls).toBe(1);
        const finalGen = mem.generations.get(tc.genId);
        const finalAtt = mem.attempts.get(att!.id);
        expect(finalGen?.status).toBe("completed");
        expect(finalGen?.provider_status).toBe("succeeded");
        expect(finalGen?.output_status).toBe("ready");
        expect(finalGen?.asset_ids).toHaveLength(1);
        expect(mem.assets.size).toBe(1);
        expect(finalAtt?.provider_status).toBe("succeeded");
        expect(finalAtt?.next_check_at).toBeNull();
      }
    } finally {
      setExternalMcpResolver(null);
      clearMcpGenerationCatalogCache();
    }
  });
});
