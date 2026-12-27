import { afterEach, describe, expect, it, vi } from "vitest";

import type { MusicGenerationRequest, Prediction as PredictionMessage } from "@nodetool-ai/protocol";
import {
  BaseProvider,
  FalProvider,
  generationRegistry,
  registerCostReconciler,
  type EncodedAudioResult,
  type GenerationAttachmentRecord,
  type GenerationRecord,
  type MusicModel,
  type ProviderCapability,
  type StreamingAudioChunk,
  type TextToMusicParams,
  type TextToSpeechParams,
  type UpscaleImageParams
} from "@nodetool-ai/runtime";

import {
  cancelGeneration,
  createFalRecoveryQueueProvider,
  createGenerationRecoveryWorker,
  createGenerationRun,
  createTrackerState,
  DirectGenerationService,
  DurableGenerationRecoveryWorker,
  encodeFloatWav,
  generateMusicBytes,
  generateSpeechBytes,
  generationStoreOf,
  linkGenerationAssets,
  readFloatWav,
  trackPredictionMessage,
  type DirectGenerationHost
} from "../src/index.js";
import { createDurableMemoryStore } from "./durable-memory-store.js";
import { createMemoryPort } from "./handlers/memory-port.js";

const USER = "u1";

// Minimal valid MP3 frame bytes (MPEG1 Layer3 sync header + padding).
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
// Minimal 1x1 PNG bytes.
const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  218, 99, 100, 248, 207, 0, 0, 0, 3, 1, 1, 0, 24, 221, 141, 180, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130
]);

/**
 * Extend `createDurableMemoryStore` with ledger writes, attachments, and
 * `readAssetBytes` so end-to-end handler, tracker, and recovery tests run on
 * one in-memory store port.
 */
function createFullDurableStore() {
  const base = createDurableMemoryStore({ saving: "id" });
  const attachments = new Map<string, GenerationAttachmentRecord>();
  let attSeq = 0;
  const port: DirectGenerationHost["store"] = {
    ...base.port,
    readAssetBytes: async ({ userId, id }) => {
      const asset = base.assets.get(id);
      if (!asset || asset.userId !== userId) return null;
      return { asset: asset.info, bytes: asset.bytes };
    },
    createGenerationRecord: async ({ userId, row }) => {
      const id = row.id ?? `${++attSeq}`.padStart(32, "0");
      if (base.generations.has(id)) return { ok: false, error: "conflict" };
      const created: GenerationRecord = {
        id,
        user_id: userId,
        provider: row.provider,
        model: row.model,
        node_id: row.node_id ?? "",
        capability: row.capability ?? null,
        workflow_id: row.workflow_id ?? null,
        project_id: row.project_id ?? null,
        document_id: row.document_id ?? null,
        surface: row.surface ?? null,
        thread_id: row.thread_id ?? null,
        tool_call_id: row.tool_call_id ?? null,
        request_id: row.request_id ?? null,
        job_id: row.job_id ?? null,
        metadata: row.metadata ?? null,
        parameters: row.parameters ?? null,
        status: row.status,
        error: row.error ?? null,
        asset_ids: row.asset_ids ?? null,
        provider_request_id: row.provider_request_id ?? null,
        idempotency_key: null,
        input_fingerprint: null,
        lifecycle_owner: "legacy",
        submission_status: "not_submitted",
        provider_status: "unknown",
        output_status: "pending",
        attachment_status: "none",
        accepted_at: null,
        lease_owner: null,
        lease_expires_at: null,
        lease_version: 0,
        next_check_at: null,
        cancel_requested_at: null,
        created_at: new Date().toISOString(),
        completed_at: row.completed_at ?? null,
        node_type: row.node_type,
        cost: row.cost ?? null,
        currency: row.currency ?? null,
        billing_unit: row.billing_unit ?? null,
        quantity: row.quantity ?? null,
        unit_price: row.unit_price ?? null,
        started_at: row.started_at ?? null,
        reconcile_attempts: 0,
        reconciled_at: null
      };
      base.generations.set(id, created);
      return { ok: true, row: { ...created } };
    },
    updateGenerationRecord: async ({ userId, id, set, expect: exp }) => {
      const existing = base.generations.get(id);
      if (!existing || existing.user_id !== userId) {
        return { ok: false, error: "not_found" };
      }
      if (exp) {
        for (const [k, v] of Object.entries(exp)) {
          const cur = (existing as unknown as Record<string, unknown>)[k];
          if ((cur ?? (k === "reconcile_attempts" ? 0 : undefined)) !== v) {
            return { ok: false, error: "conflict" };
          }
        }
      }
      const updated = { ...existing, ...set } as GenerationRecord;
      base.generations.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    trackGenerationAttachment: async (args) => {
      const existing = [...attachments.values()].find(
        (row) =>
          row.generation_id === args.generationId &&
          row.output_id === args.outputId &&
          row.target_type === args.targetType &&
          row.target_id === args.targetId
      );
      if (existing) return { ...existing };
      const now = new Date().toISOString();
      const created: GenerationAttachmentRecord = {
        id: `att-${++attSeq}`,
        generation_id: args.generationId,
        output_id: args.outputId,
        target_type: args.targetType,
        target_id: args.targetId,
        status: "pending",
        selected: args.selected === true,
        error: null,
        created_at: now,
        updated_at: now
      };
      attachments.set(created.id, created);
      return { ...created };
    },
    transitionGenerationAttachment: async ({ userId, id, change, fence }) => {
      const row = attachments.get(id);
      if (!row || base.generations.get(row.generation_id)?.user_id !== userId) {
        return { ok: false, error: "not_found" };
      }
      const attempt = base.attempts.get(fence.attemptId);
      if (
        !attempt ||
        attempt.lease_owner !== fence.workerId ||
        attempt.lease_version !== fence.leaseVersion
      ) {
        return { ok: false, error: "conflict" };
      }
      const updated: GenerationAttachmentRecord = {
        ...row,
        status: change.status,
        selected: change.selected ?? row.selected,
        error: change.error !== undefined ? change.error : row.error,
        updated_at: new Date().toISOString()
      };
      attachments.set(id, updated);
      return { ok: true, row: { ...updated } };
    }
  };
  return { ...base, port, attachments };
}

function fakeFalAudio(requestId = "fal-audio-req-1") {
  let posts = 0;
  let mediaReads = 0;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" }
    });
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://fal.media/")) {
      mediaReads += 1;
      return new Response(MP3_BYTES.slice(), {
        headers: { "content-type": "audio/mpeg" }
      });
    }
    if (init?.method === "POST") {
      posts += 1;
      const base = `https://queue.fal.run/fal-ai/audio/requests/${requestId}`;
      return json({
        request_id: requestId,
        status_url: `${base}/status`,
        response_url: base,
        cancel_url: `${base}/cancel`
      });
    }
    if (url.endsWith(`/requests/${requestId}/status`)) {
      return json({ status: "COMPLETED" });
    }
    if (url.endsWith(`/requests/${requestId}`)) {
      return json({
        audio: {
          url: "https://fal.media/files/out.mp3",
          content_type: "audio/mpeg"
        }
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return {
    fetchFn,
    get posts() {
      return posts;
    },
    get mediaReads() {
      return mediaReads;
    }
  };
}

function directHost(
  store: DirectGenerationHost["store"],
  provider: BaseProvider,
  overrides: Partial<DirectGenerationHost> = {}
): DirectGenerationHost {
  return {
    store,
    requireUserId: () => USER,
    resolveProvider: async () => provider,
    registerAbort: () => () => {},
    logError: () => {},
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  generationRegistry.reset();
});

describe("Bug 1: durable FAL audio and music completion", () => {
  it.each(["audio", "music"] as const)(
    "completes durable FAL %s through the seam without leaving recovering or spawning recovery duplicates",
    async (mode) => {
      const fal = fakeFalAudio(`fal-${mode}-req-1`);
      vi.stubGlobal("fetch", fal.fetchFn);
      const memory = createFullDurableStore();
      const provider = new FalProvider(
        { FAL_API_KEY: "test-key" },
        { fetchFn: fal.fetchFn }
      );
      const service = new DirectGenerationService(directHost(memory.port, provider));

      const result = await service.runDirectMediaGeneration({
        mode,
        provider: "fal_ai",
        model: mode === "music" ? "fal-ai/stable-audio" : "fal-ai/kokoro/american-english",
        prompt: "Calm acoustic guitar",
        requestId: `req-durable-${mode}`
      });

      expect(result.asset_ids).toHaveLength(1);
      const [assetId] = result.asset_ids;
      expect(memory.assets.size).toBe(1);
      const [generation] = [...memory.generations.values()];
      expect(generation).toMatchObject({
        lifecycle_owner: "durable",
        status: "completed",
        output_status: "ready",
        asset_ids: [assetId],
        next_check_at: null
      });
      const [output] = [...memory.outputs.values()];
      expect(output).toMatchObject({
        status: "ready",
        asset_id: assetId
      });

      // Running recovery afterwards must not re-download or spawn a second asset.
      await createGenerationRecoveryWorker(memory.port, {
        provider: createFalRecoveryQueueProvider(
          { getSecret: async () => "test-key" },
          { fetchFn: fal.fetchFn }
        ),
        now: () => new Date(Date.now() + 10 * 60_000)
      }).runOnce();

      expect(memory.assets.size).toBe(1);
      expect(fal.posts).toBe(1);
      expect(fal.mediaReads).toBe(1);
    }
  );

  it("does not attach durable FAL lifecycle hooks when persist is null", async () => {
    const fal = fakeFalAudio("fal-non-persist-req");
    vi.stubGlobal("fetch", fal.fetchFn);
    const memory = createFullDurableStore();
    const provider = new FalProvider(
      { FAL_API_KEY: "test-key" },
      { fetchFn: fal.fetchFn }
    );
    const run = createGenerationRun({
      store: memory.port,
      durable: true,
      userId: USER,
      providerId: "fal_ai",
      modelId: "fal-ai/stable-audio",
      provider,
      origin: { surface: "rpc", request_id: "req-non-persist" },
      assetNamePrefix: "music"
    });

    const generated = await run.generate(
      "text_to_music",
      { prompt: "ambient pad" },
      null,
      async (abort) => {
        const audio = await provider.textToMusic({
          model: { id: "fal-ai/stable-audio", name: "fal-ai/stable-audio", provider: "fal_ai" },
          prompt: "ambient pad",
          signal: abort
        });
        return run.storeAsset(audio.data, audio.mimeType, "mp3");
      }
    );
    await linkGenerationAssets(
      generationStoreOf(memory.port),
      USER,
      [generated.id],
      [generated.output]
    );

    const generation = memory.generations.get(generated.id);
    expect(generation).toMatchObject({
      lifecycle_owner: "legacy",
      status: "completed",
      asset_ids: [generated.output]
    });
    expect(memory.attempts.size).toBe(0);
    expect(memory.assets.size).toBe(1);
  });

  it("disables durable FAL hooks for structured music-mode runs", async () => {
    const observedDurable: Array<boolean | undefined> = [];
    const memory = createMemoryPort();
    const frames = 480_000;
    const floatWav = encodeFloatWav(new Float32Array(frames * 2), 48_000, 2);
    const music: MusicGenerationRequest = {
      task: "text2music",
      bpm: 120,
      beats_per_bar: 4,
      beat_unit: 4,
      candidates: 1,
      request_frames: frames,
      segments: [{ start_frame: 0, end_frame: frames }]
    };
    class StructuredFalMusicProvider extends BaseProvider {
      constructor() {
        super("fal_ai");
      }
      protected override declaredCapabilities(): readonly ProviderCapability[] {
        return ["text_to_music"];
      }
      override async getAvailableMusicModels(): Promise<MusicModel[]> {
        return [
          {
            id: "fal-ai/music-model",
            name: "fal-ai/music-model",
            provider: "fal_ai",
            supportedTasks: ["text_to_music"]
          }
        ];
      }
      override async textToMusic(): Promise<EncodedAudioResult> {
        return { data: floatWav, mimeType: "audio/wav" };
      }
    }
    const service = new DirectGenerationService(
      directHost(memory.port, new StructuredFalMusicProvider(), {
        durable: true,
        createRun: (options) => {
          observedDurable.push(options.durable);
          return createGenerationRun(options);
        }
      })
    );

    // Expect either success (if decoder exists) or decoder refusal, but never durable: true.
    try {
      const result = await service.runDirectMediaGeneration({
        mode: "music",
        provider: "fal_ai",
        model: "fal-ai/music-model",
        prompt: "Piano loop",
        requestId: "req-structured-music",
        music
      });
      expect(result.asset_ids).toHaveLength(1);
      const [take] = result.asset_ids;
      const stored = memory.assets.get(take ?? "")?.bytes;
      expect(stored && readFloatWav(stored, 48_000, 2)?.length).toBe(frames * 2);
    } catch (error) {
      expect((error as { code?: string }).code).toBe("NOT_IMPLEMENTED");
    }
    expect(observedDurable).toEqual([false]);
  });
});

describe("Bug 2: durable generation cost and reconciliation outside mini-apps", () => {
  it("records catalog estimate and reconciles billing on durable rows outside app runs", async () => {
    const memory = createFullDurableStore();
    const store = generationStoreOf(memory.port);
    const generationId = "b".repeat(32);
    await store.acceptGeneration({
      userId: USER,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        idempotency_key: generationId,
        input_fingerprint: "fp-cost",
        capability: "text_to_image"
      }
    });
    const claimed = await store.claimGenerationLease({
      userId: USER,
      id: generationId,
      workerId: "w1",
      now: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:02:00.000Z"
    });
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    await store.bindGenerationRequest({
      userId: USER,
      id: generationId,
      workerId: "w1",
      leaseVersion: claimed.row.lease_version,
      providerRequestId: "fal-cost-req-1"
    });
    await store.transitionGeneration({
      userId: USER,
      id: generationId,
      workerId: "w1",
      leaseVersion: claimed.row.lease_version,
      set: {
        status: "completed",
        submission_status: "submitted",
        provider_status: "succeeded",
        output_status: "ready",
        asset_ids: ["asset-1"],
        completed_at: "2026-01-01T00:00:05.000Z"
      }
    });

    let reconciledResolve!: () => void;
    const reconciledDone = new Promise<void>((resolve) => {
      reconciledResolve = resolve;
    });
    registerCostReconciler("fal_ai", async ({ requestId, secrets }) => {
      try {
        expect(requestId).toBe("fal-cost-req-1");
        expect(secrets).toEqual({ FAL_API_KEY: "test-fal-key" });
        return { cost: 0.042, currency: "USD" };
      } finally {
        queueMicrotask(reconciledResolve);
      }
    });

    const msg: PredictionMessage = {
      type: "prediction",
      id: generationId,
      user_id: USER,
      node_id: "n1",
      workflow_id: null,
      provider: "fal_ai",
      model: "fal-ai/flux/dev",
      capability: "text_to_image",
      status: "completed",
      params: { prompt: "a fox" },
      data: null,
      error: null,
      duration: 5000,
      asset_ids: ["asset-1"],
      receipt: { provider_request_id: "fal-cost-req-1" }
    };

    await trackPredictionMessage(
      msg,
      {
        store,
        userId: USER,
        workflowId: null,
        resolveSecret: async () => "test-fal-key"
      },
      createTrackerState()
    );

    // Wait for the detached reconcileRow call to finish.
    await reconciledDone;
    await new Promise((resolve) => setTimeout(resolve, 10));

    const updated = memory.generations.get(generationId);
    expect(updated).toMatchObject({
      lifecycle_owner: "durable",
      status: "completed",
      output_status: "ready",
      asset_ids: ["asset-1"],
      duration: 5,
      cost: 0.042,
      currency: "USD",
      metadata: expect.objectContaining({
        price_source: "provider-billing"
      })
    });
    expect(updated?.reconciled_at).toEqual(expect.any(String));
  });

  it("records provider-stated cost on durable rows outside app runs without clobbering lifecycle columns", async () => {
    const memory = createFullDurableStore();
    const store = generationStoreOf(memory.port);
    const generationId = "c".repeat(32);
    await store.acceptGeneration({
      userId: USER,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        idempotency_key: generationId,
        input_fingerprint: "fp-stated",
        capability: "text_to_image"
      }
    });
    const claimed = await store.claimGenerationLease({
      userId: USER,
      id: generationId,
      workerId: "w1",
      now: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:02:00.000Z"
    });
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    await store.transitionGeneration({
      userId: USER,
      id: generationId,
      workerId: "w1",
      leaseVersion: claimed.row.lease_version,
      set: {
        status: "completed",
        submission_status: "submitted",
        provider_status: "succeeded",
        output_status: "ready",
        asset_ids: ["asset-2"],
        completed_at: "2026-01-01T00:00:03.000Z"
      }
    });

    await trackPredictionMessage(
      {
        type: "prediction",
        id: generationId,
        user_id: USER,
        node_id: "n1",
        workflow_id: null,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        capability: "text_to_image",
        status: "completed",
        params: { prompt: "a bear" },
        data: null,
        error: null,
        duration: 3000,
        asset_ids: ["asset-2"],
        receipt: {
          provider_request_id: "fal-stated-req",
          cost: {
            amount: 0.15,
            currency: "USD",
            billing_unit: "image",
            quantity: 1,
            unit_price: 0.15
          }
        }
      },
      { store, userId: USER, workflowId: null },
      createTrackerState()
    );

    const row = memory.generations.get(generationId);
    expect(row).toMatchObject({
      status: "completed",
      output_status: "ready",
      asset_ids: ["asset-2"],
      provider_request_id: "fal-stated-req",
      cost: 0.15,
      currency: "USD",
      billing_unit: "image",
      quantity: 1,
      unit_price: 0.15,
      metadata: expect.objectContaining({ price_source: "provider" })
    });
    expect(row?.reconciled_at).toEqual(expect.any(String));
  });
});

describe("Bug 3: recovery-worker pending attachment deadlock and unavailable output loop", () => {
  it("completes ready stored outputs even when attachment is still pending, then settles attachment on the next pass", async () => {
    const memory = createFullDurableStore();
    const store = generationStoreOf(memory.port);
    const generationId = "d".repeat(32);
    const accepted = await store.acceptGeneration({
      userId: USER,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        idempotency_key: generationId,
        input_fingerprint: "fp-deadlock",
        capability: "text_to_image",
        document_id: "timeline-1",
        metadata: {
          attachments: [
            {
              target_type: "timeline_clip",
              target_id: "clip-1",
              selected: false
            }
          ]
        }
      }
    });
    const baseMs = Date.now();
    const t0 = new Date(baseMs).toISOString();
    const t0Expire = new Date(baseMs + 10_000).toISOString();
    const tDue = new Date(baseMs + 30_000).toISOString();
    const tPass1 = new Date(baseMs + 120_000);
    const tPass1Next = new Date(baseMs + 180_000).toISOString();
    const tPass2 = new Date(baseMs + 300_000);

    const claimedAttempt = await store.claimAttemptLease({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      now: t0,
      expiresAt: t0Expire
    });
    const claimedGen = await store.claimGenerationLease({
      userId: USER,
      id: generationId,
      workerId: "w0",
      now: t0,
      expiresAt: t0Expire
    });
    expect(claimedAttempt.ok && claimedGen.ok).toBe(true);
    if (!claimedAttempt.ok || !claimedGen.ok) return;

    const manifest = { images: [{ url: "https://fal.media/ready.png" }] };
    await store.transitionAttempt({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      leaseVersion: claimedAttempt.row.lease_version,
      set: {
        submission_status: "submitted",
        provider_status: "succeeded",
        provider_request_id: "fal-deadlock-req",
        raw_result_ref: JSON.stringify(manifest),
        next_check_at: tDue
      }
    });
    const output = await store.recordGenerationOutput({
      userId: USER,
      generationId,
      attemptId: accepted.attempt.id,
      outputKey: "images",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://fal.media/ready.png",
      rawResult: { url: "https://fal.media/ready.png" }
    });
    await store.confirmGenerationOutput({
      userId: USER,
      id: output.id,
      assetId: "asset-ready-1",
      fence: {
        attemptId: accepted.attempt.id,
        workerId: "w0",
        leaseVersion: claimedAttempt.row.lease_version
      }
    });
    await store.transitionGeneration({
      userId: USER,
      id: generationId,
      workerId: "w0",
      leaseVersion: claimedGen.row.lease_version,
      set: {
        status: "recovering",
        submission_status: "submitted",
        provider_status: "succeeded",
        output_status: "retrying",
        attachment_status: "pending",
        next_check_at: tDue
      }
    });

    const queueFor = vi.fn(() => {
      throw new Error("should not call provider when all outputs are already ready");
    });
    let clientAttached = false;
    const attachOutput = vi.fn(async () =>
      clientAttached
        ? { status: "attached" as const, selected: false, error: null }
        : null
    );

    const pass1 = await new DurableGenerationRecoveryWorker({
      store,
      provider: { queueFor },
      attachOutput,
      leaseMs: 60_000,
      now: () => tPass1
    }).runOnce();

    expect(pass1.completed).toBe(1);
    expect(queueFor).not.toHaveBeenCalled();
    expect(memory.generations.get(generationId)).toMatchObject({
      status: "completed",
      output_status: "ready",
      attachment_status: "pending",
      asset_ids: ["asset-ready-1"],
      next_check_at: tPass1Next
    });
    expect(memory.attempts.get(accepted.attempt.id)?.next_check_at).toBe(
      tPass1Next
    );

    // Once the client sees completed + asset_ids and attaches, the next pass settles it.
    clientAttached = true;
    await new DurableGenerationRecoveryWorker({
      store,
      provider: { queueFor },
      attachOutput,
      leaseMs: 60_000,
      now: () => tPass2
    }).runOnce();

    expect(queueFor).not.toHaveBeenCalled();
    expect(memory.generations.get(generationId)).toMatchObject({
      status: "completed",
      attachment_status: "attached"
    });
    expect(memory.attempts.get(accepted.attempt.id)?.next_check_at).toBeNull();
  });

  it("stops polling an attempt whose output is permanently unavailable even with an attachment intent", async () => {
    const memory = createFullDurableStore();
    const store = generationStoreOf(memory.port);
    const generationId = "e".repeat(32);
    const accepted = await store.acceptGeneration({
      userId: USER,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        idempotency_key: generationId,
        input_fingerprint: "fp-unavail",
        capability: "text_to_image",
        document_id: "board-1",
        metadata: {
          attachments: [
            {
              target_type: "storyboard_keyframe",
              target_id: "shot-1",
              selected: true
            }
          ]
        }
      }
    });
    const baseMs = Date.now();
    const claimedAttempt = await store.claimAttemptLease({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      now: new Date(baseMs).toISOString(),
      expiresAt: new Date(baseMs + 10_000).toISOString()
    });
    expect(claimedAttempt.ok).toBe(true);
    if (!claimedAttempt.ok) return;
    await store.bindAttemptRequest({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      leaseVersion: claimedAttempt.row.lease_version,
      providerRequestId: "fal-unavail-req"
    });

    const finalizeOutput = vi.fn(async ({ descriptor }) => ({
      status: "unavailable" as const,
      error: "Provider returned no media URL",
      raw_result: descriptor.rawResult
    }));
    const attachOutput = vi.fn(async () => ({
      status: "attached" as const,
      selected: true,
      error: null
    }));
    const queue = {
      submit: vi.fn(),
      bind: vi.fn().mockResolvedValue({ bound: true }),
      wait: vi.fn().mockResolvedValue({
        state: "succeeded",
        result: { images: [{ url: "https://fal.media/missing.png" }] }
      }),
      cancel: vi.fn()
    };

    const pass1 = await new DurableGenerationRecoveryWorker({
      store,
      provider: { queueFor: async () => queue },
      finalizeOutput,
      attachOutput,
      leaseMs: 60_000,
      now: () => new Date(baseMs + 120_000)
    }).runOnce();

    expect(pass1.failed).toBe(1);
    expect(finalizeOutput).toHaveBeenCalledTimes(1);
    expect(attachOutput).not.toHaveBeenCalled();
    expect(memory.generations.get(generationId)).toMatchObject({
      output_status: "unavailable",
      attachment_status: "pending",
      next_check_at: null
    });
    expect(memory.attempts.get(accepted.attempt.id)).toMatchObject({
      provider_status: "succeeded",
      next_check_at: null
    });

    // A later pass finds no due attempt and never re-invokes finalizeOutput or queue.
    const pass2 = await new DurableGenerationRecoveryWorker({
      store,
      provider: { queueFor: async () => queue },
      finalizeOutput,
      attachOutput,
      leaseMs: 60_000,
      now: () => new Date(baseMs + 600_000)
    }).runOnce();

    expect(pass2.polledAttempts).toBe(0);
    expect(finalizeOutput).toHaveBeenCalledTimes(1);
    expect(queue.wait).toHaveBeenCalledTimes(1);
  });

  it("does not re-finalize an existing unavailable output row during stored-output retry", async () => {
    const memory = createFullDurableStore();
    const store = generationStoreOf(memory.port);
    const generationId = "f".repeat(32);
    const accepted = await store.acceptGeneration({
      userId: USER,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        idempotency_key: generationId,
        input_fingerprint: "fp-unavail-stored",
        capability: "text_to_image",
        document_id: "board-1",
        metadata: {
          attachments: [
            {
              target_type: "storyboard_keyframe",
              target_id: "shot-2",
              selected: true
            }
          ]
        }
      }
    });
    const baseMs = Date.now();
    const claimedAttempt = await store.claimAttemptLease({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      now: new Date(baseMs).toISOString(),
      expiresAt: new Date(baseMs + 10_000).toISOString()
    });
    expect(claimedAttempt.ok).toBe(true);
    if (!claimedAttempt.ok) return;

    const manifest = { images: [{ url: "https://fal.media/expired.png" }] };
    await store.transitionAttempt({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "w0",
      leaseVersion: claimedAttempt.row.lease_version,
      set: {
        submission_status: "submitted",
        provider_status: "succeeded",
        provider_request_id: "fal-unavail-stored-req",
        raw_result_ref: JSON.stringify(manifest),
        next_check_at: new Date(baseMs + 30_000).toISOString()
      }
    });
    const output = await store.recordGenerationOutput({
      userId: USER,
      generationId,
      attemptId: accepted.attempt.id,
      outputKey: "images",
      outputIndex: 0,
      outputType: "media",
      providerRef: "https://fal.media/expired.png",
      rawResult: { url: "https://fal.media/expired.png" }
    });
    await store.saveGenerationOutput({
      userId: USER,
      id: output.id,
      state: {
        status: "unavailable",
        error: "Provider media expired",
        raw_result: { url: "https://fal.media/expired.png" }
      },
      fence: {
        attemptId: accepted.attempt.id,
        workerId: "w0",
        leaseVersion: claimedAttempt.row.lease_version
      }
    });

    const finalizeOutput = vi.fn();
    const queueFor = vi.fn();
    const pass = await new DurableGenerationRecoveryWorker({
      store,
      provider: { queueFor },
      finalizeOutput,
      attachOutput: vi.fn(),
      leaseMs: 60_000,
      now: () => new Date(baseMs + 120_000)
    }).runOnce();

    expect(pass.failed).toBe(1);
    expect(finalizeOutput).not.toHaveBeenCalled();
    expect(queueFor).not.toHaveBeenCalled();
    expect(memory.generations.get(generationId)).toMatchObject({
      output_status: "unavailable",
      next_check_at: null
    });
    expect(memory.attempts.get(accepted.attempt.id)?.next_check_at).toBeNull();
  });
});

describe("Bug 4: cancelGeneration aborts in-process durable FAL generation", () => {
  it("records durable cancellation intent and aborts the in-process registry handle", async () => {
    const memory = createMemoryPort();
    const generationId = "1".repeat(32);
    memory.addRow(USER, {
      id: generationId,
      request_id: "req-cancel-durable",
      status: "submitted",
      lifecycle_owner: "durable"
    });
    const abort = vi.fn();
    generationRegistry.register(generationId, { userId: USER, abort });

    const outcome = await cancelGeneration(
      {
        getGeneration: memory.port.getGeneration!,
        requestGenerationCancellation: memory.port.requestGenerationCancellation!,
        updateGenerationRecord: memory.port.updateGenerationRecord!
      },
      USER,
      generationId
    );

    expect(outcome).toMatchObject({ status: "cancellation_requested" });
    expect(memory.rows.get(generationId)?.cancel_requested_at).toEqual(expect.any(String));
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("does not abort when durable cancellation is refused for a settled row", async () => {
    const memory = createMemoryPort();
    const generationId = "2".repeat(32);
    memory.addRow(USER, {
      id: generationId,
      request_id: "req-cancel-done",
      status: "completed",
      lifecycle_owner: "durable"
    });
    const abort = vi.fn();
    generationRegistry.register(generationId, { userId: USER, abort });

    const outcome = await cancelGeneration(
      {
        getGeneration: memory.port.getGeneration!,
        requestGenerationCancellation: memory.port.requestGenerationCancellation!,
        updateGenerationRecord: memory.port.updateGenerationRecord!
      },
      USER,
      generationId
    );

    expect(outcome).toEqual({ status: "not_running", durable: true });
    expect(abort).not.toHaveBeenCalled();
  });
});

describe("Bug 5: AbortSignal forwarding in audio, music, and upscale", () => {
  class SignalCapturingProvider extends BaseProvider {
    speechSignal: AbortSignal | undefined;
    musicSignal: AbortSignal | undefined;
    upscaleSignal: AbortSignal | undefined;

    constructor() {
      super("signal-provider");
    }

    protected override declaredCapabilities(): readonly ProviderCapability[] {
      return ["text_to_speech", "text_to_music", "upscale_image"];
    }

    override async textToSpeechEncoded(
      args: TextToSpeechParams
    ): Promise<EncodedAudioResult | null> {
      this.speechSignal = args.signal;
      return { data: MP3_BYTES.slice(), mimeType: "audio/mpeg" };
    }

    override async textToMusic(
      params: TextToMusicParams
    ): Promise<EncodedAudioResult> {
      this.musicSignal = params.signal;
      return { data: MP3_BYTES.slice(), mimeType: "audio/mpeg" };
    }

    override async upscaleImage(
      _image: Uint8Array,
      params: UpscaleImageParams
    ): Promise<Uint8Array> {
      this.upscaleSignal = params.signal;
      return PNG_BYTES.slice();
    }
  }

  it("forwards AbortSignal through DirectGenerationService for audio, music, and upscale", async () => {
    const memory = createMemoryPort();
    memory.addAsset(USER, "src-img", "image/png", PNG_BYTES);
    const provider = new SignalCapturingProvider();
    const service = new DirectGenerationService(directHost(memory.port, provider));

    const speechController = new AbortController();
    await service.runDirectMediaGeneration({
      mode: "audio",
      provider: "signal-provider",
      model: "tts-model",
      prompt: "Hello world",
      signal: speechController.signal
    });
    expect(provider.speechSignal).toBeInstanceOf(AbortSignal);
    expect(provider.speechSignal?.aborted).toBe(false);
    speechController.abort(new Error("stop speech"));
    expect(provider.speechSignal?.aborted).toBe(true);

    const musicController = new AbortController();
    await service.runDirectMediaGeneration({
      mode: "music",
      provider: "signal-provider",
      model: "music-model",
      prompt: "Soft synth",
      signal: musicController.signal
    });
    expect(provider.musicSignal).toBeInstanceOf(AbortSignal);
    expect(provider.musicSignal?.aborted).toBe(false);
    musicController.abort(new Error("stop music"));
    expect(provider.musicSignal?.aborted).toBe(true);

    const upscaleController = new AbortController();
    await service.runDirectMediaGeneration({
      mode: "upscale",
      provider: "signal-provider",
      model: "upscale-model",
      prompt: "",
      sourceAssetId: "src-img",
      scale: 2,
      signal: upscaleController.signal
    });
    expect(provider.upscaleSignal).toBeInstanceOf(AbortSignal);
    expect(provider.upscaleSignal?.aborted).toBe(false);
    upscaleController.abort(new Error("stop upscale"));
    expect(provider.upscaleSignal?.aborted).toBe(true);
  });

  it("forwards signal in generateSpeechBytes (encoded and streaming PCM) and generateMusicBytes", async () => {
    const controller = new AbortController();
    let streamSignal: AbortSignal | undefined;
    class StreamingSpeechProvider extends BaseProvider {
      constructor() {
        super("streaming-speech");
      }
      override async textToSpeechEncoded(
        args: TextToSpeechParams
      ): Promise<EncodedAudioResult | null> {
        streamSignal = args.signal;
        return null;
      }
      override async *textToSpeech(
        args: TextToSpeechParams
      ): AsyncGenerator<StreamingAudioChunk> {
        streamSignal = args.signal;
        yield { samples: new Uint8Array([1, 2, 3, 4]), sampleRate: 24000 };
        controller.abort();
        yield { samples: new Uint8Array([5, 6, 7, 8]), sampleRate: 24000 };
      }
      override async textToMusic(
        params: TextToMusicParams
      ): Promise<EncodedAudioResult> {
        streamSignal = params.signal;
        return { data: MP3_BYTES.slice(), mimeType: "audio/mpeg" };
      }
    }

    const provider = new StreamingSpeechProvider();
    const speech = await generateSpeechBytes(provider, {
      text: "Hello",
      model: "tts-stream",
      signal: controller.signal
    });
    expect(streamSignal).toBe(controller.signal);
    expect(speech).toBeNull();

    const music = await generateMusicBytes(provider, {
      model: { id: "music", name: "music", provider: "streaming-speech" },
      prompt: "Beat",
      signal: controller.signal
    });
    expect(streamSignal).toBe(controller.signal);
    expect(music).toBeNull();
  });
});
