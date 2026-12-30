/**
 * End-to-end durable recovery test for Issue #8414 (F62, F63, F79, F87, F88, D4/T9):
 * Uses the REAL `KlingMcpProvider`, REAL SQLite (`initTestDb()`), REAL
 * `createFalGenerationLifecycleHooks`, REAL `safeFetch` + `fetchExternalMedia`,
 * and the REAL production `createGenerationRecoveryWorker` (ZERO mocked
 * finalizer, ZERO mocked attacher, ZERO mocked expired-link refresher; only
 * `globalThis.fetch` is spied so `https://cdn.kling.ai/*` stays offline) across
 * all restart boundaries + routine OAuth token refresh (`rowVersion` bump, same
 * `signInAt`) + real SQLite Storyboard document mutation:
 * 1. Restart after acceptance (no remote ID) -> production worker marks `submission_unknown` -> `needs_attention` with zero duplicate submissions
 * 2. Restart after submission + mid-poll running + routine OAuth refresh (F87) -> polls, downloads real Asset, mutates real Storyboard shot in SQLite
 * 3. Restart after live `KlingMcpProvider` completion before download + HTTP 410 expired URL -> REAL production `createProviderExpiredUrlRefresher` (F88) re-polls Kling and downloads fresh PNG into real Asset
 * 4. Restart after download & terminalization before destination attachment -> ZERO re-submits, ZERO re-downloads, REAL `attachStoryboardOutput` mutates real Storyboard shot in SQLite
 * 5. Restart after REAL live download & SQLite Asset commit (BEFORE `onGenerationTerminal`, zero manual output/manifest/attempt setup) -> recovery reuses deterministic SQLite Asset with asset count === 1, submission count === 1, asset creation count === 1, zero duplicate downloads, and mutates real Storyboard shot!
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_ASSET_FOLDER = mkdtempSync(join(tmpdir(), "nt-mcp-durable-e2e-"));
process.env.ASSET_FOLDER = TEST_ASSET_FOLDER;

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMasterKey } from "@nodetool-ai/security";
import {
  Asset,
  GenerationAttachment,
  GenerationAttempt,
  Prediction,
  Storyboard,
  clearAllSecretCache,
  initTestDb
} from "@nodetool-ai/models";
import {
  ProcessingContext,
  clearMcpGenerationCatalogCache,
  runWithBoundMcpServer,
  setExternalMcpResolver,
  type ExternalMcpAccess,
  type ExternalMcpServerInfo,
  type ExternalMcpToolInfo
} from "@nodetool-ai/runtime";
import { createFalGenerationLifecycleHooks } from "@nodetool-ai/execution";
import { createGenerationRecoveryWorker } from "../src/generation-recovery.js";
import { getServerAssetBackend } from "../src/lib/asset-backend.js";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";

const USER_ID = "u".repeat(32);
const SIGN_IN_AT = "2026-12-30T10:00:00.000Z";
const PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  218, 99, 100, 248, 207, 0, 0, 0, 3, 1, 1, 0, 24, 221, 141, 180, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130
]);

const KLING_TOOLS: ExternalMcpToolInfo[] = [
  { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
  {
    name: "query_tasks",
    inputSchema: {
      type: "object",
      properties: { generationId: { type: "string" } },
      required: ["generationId"]
    },
    readOnly: true
  },
  {
    name: "text_to_image",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string" },
        arguments: { type: "array" }
      },
      required: ["model", "arguments"]
    },
    readOnly: false
  }
];

function makeServerInfo(rowVersion = 1): ExternalMcpServerInfo {
  return {
    id: "kling_ai",
    name: "Kling AI",
    transport: "http",
    url: "https://kling.ai/mcp",
    authType: "oauth",
    connected: true,
    connectionId: "conn-kling-1",
    signInAt: SIGN_IN_AT,
    rowVersion,
    accountRef: "kling:alice",
    accountLabel: "alice@kling.ai",
    generationEnabled: true,
    backgroundEnabled: true,
    reconnectRequired: false
  };
}

function makeKlingAccess(
  onQuery: (pollNumber: number) => {
    status?: string;
    images?: Array<{ id?: string; url: string }>;
    throwError?: string;
  },
  remoteId: string,
  counters: { submits: number; polls: number },
  getRowVersion: () => number = () => 1
): ExternalMcpAccess {
  return {
    servers: async () => [makeServerInfo(getRowVersion())],
    tools: async () => KLING_TOOLS,
    call: async (_serverId, toolName) => {
      if (toolName === "who_am_i") {
        return {
          text: JSON.stringify({
            userId: "kling:alice",
            email: "alice@kling.ai",
            availableModels: {
              text_to_image: {
                models: [
                  {
                    model: "kling-image-v2",
                    arguments: [{ name: "prompt", required: true }],
                    inputs: []
                  }
                ]
              }
            }
          }),
          isError: false,
          images: [],
          links: []
        };
      }
      if (toolName === "text_to_image") {
        counters.submits += 1;
        return {
          text: JSON.stringify({ generationId: remoteId }),
          isError: false,
          images: [],
          links: []
        };
      }
      if (toolName === "query_tasks") {
        counters.polls += 1;
        const reply = onQuery(counters.polls);
        if (reply.throwError) {
          throw new Error(reply.throwError);
        }
        return {
          text: JSON.stringify({
            status: reply.status ?? "completed",
            ...(reply.images ? { images: reply.images } : {})
          }),
          isError: false,
          images: [],
          links: []
        };
      }
      throw new Error(`Unexpected tool ${toolName}`);
    }
  };
}

async function createRealStoryboard(shotId = "shot-1"): Promise<Storyboard> {
  return Storyboard.create<Storyboard>({
    user_id: USER_ID,
    name: "E2E Durable Board",
    document: JSON.stringify({
      version: 1,
      title: "E2E Durable Board",
      aspect_ratio: "16:9",
      style: "cinematic",
      shots: [
        {
          id: shotId,
          order: 0,
          shot_size: "medium",
          camera_movement: "static",
          action: "A red fox in winter",
          duration: 4,
          status: "draft"
        }
      ]
    })
  });
}

describe("End-to-end real KlingMcpProvider + SQLite + production RecoveryWorker (F62/F63/F79/F87/F88/D4)", () => {
  let mediaRequests: string[] = [];
  let fetchHandler: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;

  afterAll(() => {
    rmSync(TEST_ASSET_FOLDER, { recursive: true, force: true });
  });

  beforeEach(() => {
    initTestDb();
    setMasterKey("dGVzdC1tYXN0ZXIta2V5LWZvci11bml0LXRlc3Rz");
    clearAllSecretCache();
    clearMcpGenerationCatalogCache();
    mediaRequests = [];
    fetchHandler = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (fetchHandler) {
        return fetchHandler(url, init);
      }
      mediaRequests.push(url);
      if (url.endsWith("/expired-7.png")) {
        return new Response("Signed URL expired", { status: 410 });
      }
      return new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" }
      });
    });
  });

  afterEach(() => {
    setExternalMcpResolver(null);
    clearMcpGenerationCatalogCache();
    clearAllSecretCache();
    vi.restoreAllMocks();
  });

  it("1. handles post-acceptance crash (no remote ID) with production worker (ZERO overrides) without duplicate submission", async () => {
    const counters = { submits: 0, polls: 0 };
    const mcpAccess = makeKlingAccess(
      () => ({
        status: "completed",
        images: [{ url: "https://cdn.kling.ai/accepted-11.png" }]
      }),
      "kling-remote-accepted-11",
      counters
    );
    setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

    const generationId = "6".repeat(32);
    const accepted = await Prediction.acceptGenerationWithAttempt({
      id: generationId,
      user_id: USER_ID,
      provider: "kling_mcp",
      model: "kling-image-v2",
      idempotency_key: "kling_mcp:req-after-accept",
      input_fingerprint: "fp-after-accept",
      provider_account_ref: "kling:alice",
      endpoint: "text_to_image"
    });
    await accepted.attempt.update({
      submission_status: "accepted",
      provider_status: "unknown",
      provider_execution_id: JSON.stringify({
        outputKind: "image",
        accountRef: "kling:alice",
        connectionId: "conn-kling-1",
        signInAt: SIGN_IN_AT
      }),
      next_check_at: new Date(Date.now() - 1_000).toISOString()
    });

    // ZERO overrides — 100% production worker configuration.
    let clockMs = Date.now() + 10 * 60_000;
    const worker = createGenerationRecoveryWorker({
      now: () => new Date(clockMs)
    });
    await worker.runOnce();

    expect(counters.submits).toBe(0);
    expect(counters.polls).toBe(0);
    const [midAttempt] = await GenerationAttempt.forGeneration(generationId);
    expect(midAttempt?.submission_status).toBe("submission_unknown");

    clockMs += 25 * 60 * 60_000;
    await worker.runOnce();

    expect(counters.submits).toBe(0);
    expect(counters.polls).toBe(0);
    const finalRow = await Prediction.findForRecovery(generationId);
    expect(finalRow?.status).toBe("needs_attention");
    expect(finalRow?.submission_status).toBe("submission_unknown");
    const [finalAttempt] = await GenerationAttempt.forGeneration(generationId);
    expect(finalAttempt?.submission_status).toBe("submission_unknown");
    expect(finalAttempt?.provider_status).toBe("unresolved");
    expect(finalAttempt?.next_check_at).toBeNull();
  });

  it("2. recovers across post-submission + mid-poll crash + routine OAuth refresh (F87) and mutates real Storyboard shot in SQLite", async () => {
    const board = await createRealStoryboard("shot-1");
    let currentRowVersion = 1;
    const counters = { submits: 0, polls: 0 };
    const mcpAccess = makeKlingAccess(
      (pollNum) => {
        if (pollNum === 1) {
          return { throwError: "Simulated worker crash during first poll" };
        }
        if (pollNum === 2) {
          return { status: "running" };
        }
        return {
          status: "completed",
          images: [{ url: "https://cdn.kling.ai/recovered-42.png" }]
        };
      },
      "kling-remote-img-42",
      counters,
      () => currentRowVersion
    );
    setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

    const generationId = "9".repeat(32);
    const liveHooks = createFalGenerationLifecycleHooks({
      userId: USER_ID,
      callbacks: false
    });
    const ctx = new ProcessingContext({
      jobId: "job-kling-e2e-2",
      userId: USER_ID,
      generationLifecycle: {
        ...liveHooks,
        onGenerationTerminal: async () => undefined
      }
    });
    ctx.setModelInterfaces(serverModelInterfaces());

    const abort = new AbortController();
    const firstRun = ctx.runGeneration({
      id: generationId,
      provider: "kling_mcp",
      model: "kling-image-v2",
      capability: "text_to_image",
      params: { prompt: "a red fox in winter" },
      origin: { surface: "create_panel" },
      destination: {
        document_id: board.id,
        target_type: "storyboard_keyframe",
        target_id: "shot-1",
        selected: true
      },
      persist: {},
      signal: abort.signal
    });

    await vi.waitFor(async () => {
      const att = await GenerationAttempt.forGeneration(generationId);
      expect(att[0]?.provider_request_id).toBe("kling-remote-img-42");
    });
    abort.abort(new Error("Simulated process crash"));
    await firstRun.catch(() => undefined);
    // Simulate process death: stop live lease heartbeat without writing terminal state.
    liveHooks.dispose();

    expect(counters.submits).toBe(1);
    const [attemptAfterCrash] = await GenerationAttempt.forGeneration(generationId);
    expect(attemptAfterCrash?.provider_account_ref).toBe("kling:alice");

    // Simulate routine OAuth token refresh advancing rowVersion (1 -> 2) with SAME signInAt (F87).
    currentRowVersion = 2;

    const worker = createGenerationRecoveryWorker({
      now: () => new Date(Date.now() + 10 * 60_000)
    });
    await worker.runOnce();

    expect(counters.submits).toBe(1);
    expect(counters.polls).toBeGreaterThanOrEqual(3);
    expect(mediaRequests).toEqual(["https://cdn.kling.ai/recovered-42.png"]);

    const finalRow = await Prediction.findForRecovery(generationId);
    expect(finalRow?.status).toBe("completed");
    expect(finalRow?.attachment_status).toBe("attached");
    expect(finalRow?.asset_ids).toHaveLength(1);
    const savedAssetId = finalRow!.asset_ids![0]!;
    expect(await Asset.find(USER_ID, savedAssetId)).not.toBeNull();

    const attachmentRows = await GenerationAttachment.forTarget(
      USER_ID,
      "storyboard_keyframe",
      "shot-1"
    );
    expect(attachmentRows[0]?.status).toBe("attached");

    const updatedBoard = (await Storyboard.findById(board.id))!.toDocument();
    expect(updatedBoard.shots[0]?.keyframe?.asset_id).toBe(savedAssetId);
    expect(updatedBoard.shots[0]?.keyframe_versions?.[0]?.asset_id).toBe(savedAssetId);
    expect(updatedBoard.shots[0]?.status).toBe("keyframe_ready");
  });

  it("3. recovers REAL live KlingMcpProvider completion after pre-download crash AND re-polls on HTTP 410 via production refreshExpiredUrl (F88)", async () => {
    const abort = new AbortController();
    const counters = { submits: 0, polls: 0 };
    const mcpAccess = makeKlingAccess(
      (pollNum) => {
        if (pollNum === 1) {
          return {
            status: "completed",
            images: [{ id: "var-7", url: "https://cdn.kling.ai/expired-7.png" }]
          };
        }
        return {
          status: "completed",
          images: [{ id: "var-7", url: "https://cdn.kling.ai/fresh-after-410.png" }]
        };
      },
      "kling-remote-expired-7",
      counters
    );
    setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

    // Crash the live process right as it starts downloading expired-7.png (after
    // KlingMcpProvider already recorded the normalized live provider result).
    let liveAttempt = true;
    fetchHandler = async (url) => {
      if (liveAttempt) {
        liveAttempt = false;
        abort.abort(new Error("process crashed before download"));
        throw new Error("process crashed before download");
      }
      mediaRequests.push(url);
      if (url.endsWith("/expired-7.png")) {
        return new Response("Signed URL expired", { status: 410 });
      }
      return new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" }
      });
    };

    const generationId = "7".repeat(32);
    const liveHooks = createFalGenerationLifecycleHooks({
      userId: USER_ID,
      callbacks: false
    });
    const ctx = new ProcessingContext({
      jobId: "job-kling-e2e-3-live",
      userId: USER_ID,
      generationLifecycle: liveHooks
    });
    ctx.setModelInterfaces(serverModelInterfaces());

    await ctx
      .runGeneration({
        id: generationId,
        provider: "kling_mcp",
        model: "kling-image-v2",
        capability: "text_to_image",
        params: { prompt: "expired download link from live provider" },
        origin: { surface: "create_panel" },
        persist: {},
        signal: abort.signal
      })
      .catch(() => undefined);

    expect(counters.submits).toBe(1);
    expect(counters.polls).toBe(1);
    const recoveringRow = await Prediction.findForRecovery(generationId);
    expect(recoveringRow?.status).toBe("recovering");

    const worker = createGenerationRecoveryWorker({
      now: () => new Date(Date.now() + 10 * 60_000)
    });
    await worker.runOnce();

    expect(counters.submits).toBe(1);
    expect(counters.polls).toBeGreaterThanOrEqual(2);
    expect(mediaRequests).toEqual([
      "https://cdn.kling.ai/expired-7.png",
      "https://cdn.kling.ai/fresh-after-410.png"
    ]);
    const finalRow = await Prediction.findForRecovery(generationId);
    expect(finalRow?.status).toBe("completed");
    expect(finalRow?.asset_ids).toHaveLength(1);
    expect(await Asset.find(USER_ID, finalRow!.asset_ids![0]!)).not.toBeNull();
  });

  it("4. recovers after download before destination attachment with ZERO re-submits or re-downloads and mutates real Storyboard", async () => {
    const board = await createRealStoryboard("shot-attach-only");
    const preSavedAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      name: "already-downloaded.png",
      content_type: "image/png"
    });
    const counters = { submits: 0, polls: 0 };
    const mcpAccess = makeKlingAccess(
      () => ({
        status: "completed",
        images: [{ url: "https://cdn.kling.ai/should-not-download.png" }]
      }),
      "kling-remote-attach-only",
      counters
    );
    setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

    const generationId = "5".repeat(32);
    const liveHooks = createFalGenerationLifecycleHooks({
      userId: USER_ID,
      callbacks: false
    });
    const req = {
      id: generationId,
      provider: "kling_mcp",
      model: "kling-image-v2",
      capability: "text_to_image" as const,
      params: { prompt: "attach after restart" },
      origin: { surface: "create_panel" },
      destination: {
        document_id: board.id,
        target_type: "storyboard_keyframe" as const,
        target_id: "shot-attach-only",
        selected: true
      }
    };
    await runWithBoundMcpServer(makeServerInfo(1), async () => {
      await liveHooks.onGenerationAccepted?.({ generationId, request: req });
      await liveHooks.onProviderRequestBound?.(
        {
          provider: "kling_mcp",
          endpoint: "text_to_image",
          providerRequestId: "kling-remote-attach-only"
        },
        generationId
      );
      await liveHooks.onGenerationTerminal?.({
        generationId,
        request: req,
        status: "completed",
        output: { outputs: [{ url: "https://cdn.kling.ai/should-not-download.png" }] },
        assetIds: [preSavedAsset.id],
        receipt: null
      });
    });

    expect(
      (await Storyboard.findById(board.id))!.toDocument().shots[0]?.keyframe
    ).toBeUndefined();

    const worker = createGenerationRecoveryWorker({
      now: () => new Date(Date.now() + 10 * 60_000)
    });
    await worker.runOnce();

    expect(counters.submits).toBe(0);
    expect(counters.polls).toBe(0);
    expect(mediaRequests).toEqual([]);

    const updatedBoard = (await Storyboard.findById(board.id))!.toDocument();
    expect(updatedBoard.shots[0]?.keyframe?.asset_id).toBe(preSavedAsset.id);
    expect(updatedBoard.shots[0]?.status).toBe("keyframe_ready");
    const finalRow = await Prediction.findForRecovery(generationId);
    expect(finalRow?.attachment_status).toBe("attached");
  });

  it("5. recovers after REAL live media save & SQLite Asset commit (interrupted before onGenerationTerminal) reusing deterministic asset with ZERO duplicates (D4)", async () => {
    const board = await createRealStoryboard("shot-live-post-download");
    const counters = { submits: 0, polls: 0 };
    const mcpAccess = makeKlingAccess(
      () => ({
        status: "completed",
        images: [{ id: "var-5", url: "https://cdn.kling.ai/post-download-5.png" }]
      }),
      "kling-remote-post-download-5",
      counters
    );
    setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

    const generationId = "4".repeat(32);
    const liveHooks = createFalGenerationLifecycleHooks({
      userId: USER_ID,
      callbacks: false
    });
    const basePort = serverModelInterfaces();
    // Spy on the shared AssetBackend.save boundary BEFORE its idempotent
    // replay check (used by BOTH live persistence and recovery's independent
    // serverModelInterfaces() port), so even an idempotent recovery-side
    // createAssetFromStream call would increment the counter.
    const backendSaveSpy = vi.spyOn(getServerAssetBackend(USER_ID), "save");

    // Simulate process crash right AFTER live persistGenerationBytes commits
    // the real SQLite Asset, BEFORE onGenerationTerminal writes terminal state,
    // releasing the live heartbeat timer cleanly so no live process survives.
    let liveSavedAssetId: string | null = null;
    const ctx = new ProcessingContext({
      jobId: "job-kling-e2e-5-live-save",
      userId: USER_ID,
      generationLifecycle: {
        ...liveHooks,
        onGenerationTerminal: async ({ assetIds }) => {
          liveSavedAssetId = assetIds[0] ?? null;
          liveHooks.dispose();
          throw new Error("Simulated crash right before onGenerationTerminal");
        }
      }
    });
    ctx.setModelInterfaces(basePort);

    try {
      await ctx.runGeneration({
        id: generationId,
        provider: "kling_mcp",
        model: "kling-image-v2",
        capability: "text_to_image",
        params: { prompt: "live asset persisted before crash" },
        origin: { surface: "create_panel" },
        destination: {
          document_id: board.id,
          target_type: "storyboard_keyframe",
          target_id: "shot-live-post-download",
          selected: true
        },
        persist: {}
      });
    } finally {
      liveHooks.dispose();
    }

    // Live run submitted once, downloaded once, invoked backend.save once,
    // and crashed before onGenerationTerminal committed terminal state or Storyboard!
    expect(counters.submits).toBe(1);
    expect(backendSaveSpy).toHaveBeenCalledTimes(1);
    expect(liveSavedAssetId).toBeTruthy();
    expect(mediaRequests).toEqual(["https://cdn.kling.ai/post-download-5.png"]);
    expect((await Prediction.findForRecovery(generationId))?.status).toBe("pending");
    const [attemptBeforeRecovery] = await GenerationAttempt.forGeneration(generationId);
    expect(attemptBeforeRecovery?.provider_status).toBe("queued");
    expect(attemptBeforeRecovery?.raw_result_ref).toBeNull();
    expect(
      (await Storyboard.findById(board.id))!.toDocument().shots[0]?.keyframe
    ).toBeUndefined();

    // Restart production recovery worker (ZERO overrides): re-polls remote job,
    // finds the EXACT existing deterministic SQLite Asset without re-downloading
    // or calling backend.save a second time, completes the generation, and mutates Storyboard!
    const worker = createGenerationRecoveryWorker({
      now: () => new Date(Date.now() + 10 * 60_000)
    });
    await worker.runOnce();

    expect(counters.submits).toBe(1);
    expect(backendSaveSpy).toHaveBeenCalledTimes(1);
    // ZERO recovery media downloads — deterministic Asset lookup short-circuited!
    expect(mediaRequests).toEqual(["https://cdn.kling.ai/post-download-5.png"]);

    const listed = await basePort.listAssets!({ userId: USER_ID });
    expect(listed.rows).toHaveLength(1);
    expect(listed.rows[0]?.id).toBe(liveSavedAssetId);

    const finalRow = await Prediction.findForRecovery(generationId);
    expect(finalRow?.status).toBe("completed");
    expect(finalRow?.attachment_status).toBe("attached");
    expect(finalRow?.asset_ids).toEqual([liveSavedAssetId]);

    const updatedBoard = (await Storyboard.findById(board.id))!.toDocument();
    expect(updatedBoard.shots[0]?.keyframe?.asset_id).toBe(liveSavedAssetId);
    expect(updatedBoard.shots[0]?.status).toBe("keyframe_ready");
  });

  it("6. finalizes live HTTP 410 expired-link renewal returning failed or cancelled as terminal without reviving superseded outputs (F103)", async () => {
    for (const terminalState of ["failed", "cancelled"] as const) {
      const counters = { submits: 0, polls: 0 };
      const mcpAccess = makeKlingAccess(
        (pollNum) =>
          pollNum === 1
            ? {
                status: "completed",
                images: [{ id: "var-103", url: "https://cdn.kling.ai/expired-7.png" }]
              }
            : {
                status: terminalState
              },
        `kling-remote-f103-${terminalState}`,
        counters
      );
      setExternalMcpResolver((uid) => (uid === USER_ID ? mcpAccess : null));

      const generationId =
        terminalState === "failed" ? "3".repeat(31) + "1" : "3".repeat(31) + "2";
      const liveHooks = createFalGenerationLifecycleHooks({
        userId: USER_ID,
        callbacks: false
      });
      const ctx = new ProcessingContext({
        jobId: `job-f103-${terminalState}`,
        userId: USER_ID,
        generationLifecycle: liveHooks
      });
      ctx.setModelInterfaces(serverModelInterfaces());

      await expect(
        ctx.runGeneration({
          id: generationId,
          provider: "kling_mcp",
          model: "kling-image-v2",
          capability: "text_to_image",
          params: { prompt: `live 410 -> ${terminalState}` },
          origin: { surface: "create_panel" },
          persist: {}
        })
      ).rejects.toThrow(new RegExp(terminalState, "i"));

      const finalRow = await Prediction.findForRecovery(generationId);
      const [finalAttempt] = await GenerationAttempt.forGeneration(generationId);
      expect(finalRow?.status).toBe(terminalState);
      expect(finalRow?.provider_status).toBe(terminalState);
      expect(finalRow?.output_status).toBe("unavailable");
      expect(finalRow?.next_check_at).toBeNull();
      expect(finalAttempt?.provider_status).toBe(terminalState);
      expect(finalAttempt?.next_check_at).toBeNull();
    }
  });
});
