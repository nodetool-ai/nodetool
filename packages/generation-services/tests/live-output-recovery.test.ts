/**
 * A live fal generation that stops after it saves its output asset and
 * before its terminal write. Recovery then finishes the generation from the
 * provider's queue. The live save and the recovery save must name the same
 * asset, so each case ends with one asset per output:
 * - A store that takes the caller's id (Drizzle) finds the live asset by the
 *   stable id of its output.
 * - A store that stages imports (the daemon) has the staged import of the
 *   live save on the output row, and recovery publishes that handle again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FalProvider,
  ProcessingContext,
  type GenerationLifecycleHooks,
  type GenerationRequest
} from "@nodetool-ai/runtime";

import {
  createFalGenerationLifecycleHooks,
  createFalRecoveryQueueProvider,
  createGenerationRecoveryWorker,
  generationStoreOf,
  stableGenerationOutputAssetId
} from "../src/index.js";
import {
  createDurableMemoryStore,
  type AssetSaving,
  type DurableMemoryStore
} from "./durable-memory-store.js";

const USER = "u1";
const ENDPOINT = "fal-ai/flux/dev";
const REQUEST_ID = "fal-request-1";
const GENERATION_ID = "a".repeat(32);
// A valid 1x1 PNG, so the seam sniffs an image.
const PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  218, 99, 100, 248, 207, 0, 0, 0, 3, 1, 1, 0, 24, 221, 141, 180, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130
]);

/** The fal queue and media host, answered in process. */
interface FakeFal {
  readonly fetch: typeof fetch;
  posts: number;
  mediaReads: number;
  /** Runs before each media read. A throw fails that read. */
  beforeMedia?: (url: string) => Promise<void>;
}

function fakeFal(images: number): FakeFal {
  const urls = Array.from(
    { length: images },
    (_, index) => `https://fal.media/files/out-${index}.png`
  );
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" }
    });
  const fal: FakeFal = {
    posts: 0,
    mediaReads: 0,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://fal.media/")) {
        await fal.beforeMedia?.(url);
        fal.mediaReads += 1;
        return new Response(PNG.slice(), {
          headers: { "content-type": "image/png" }
        });
      }
      if (init?.method === "POST") {
        fal.posts += 1;
        const base = `https://queue.fal.run/fal-ai/flux/requests/${REQUEST_ID}`;
        return json({
          request_id: REQUEST_ID,
          status_url: `${base}/status`,
          response_url: base,
          cancel_url: `${base}/cancel`
        });
      }
      if (url.endsWith(`/requests/${REQUEST_ID}/status`)) {
        return json({ status: "COMPLETED" });
      }
      if (url.endsWith(`/requests/${REQUEST_ID}`)) {
        return json({
          images: urls.map((imageUrl) => ({
            url: imageUrl,
            content_type: "image/png"
          }))
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch
  };
  return fal;
}

/**
 * A live process. With `stopBeforeTerminal`, its terminal write never runs:
 * the process stops before it.
 */
function liveContext(
  memory: DurableMemoryStore,
  fal: FakeFal,
  stopBeforeTerminal = true
): { context: ProcessingContext; live: GenerationLifecycleHooks } {
  const live = createFalGenerationLifecycleHooks({
    store: generationStoreOf(memory.port),
    userId: USER,
    projectId: "p1",
    publicUrl: null
  });
  const context = new ProcessingContext({
    jobId: "job-live",
    userId: USER,
    projectId: "p1",
    generationLifecycle: stopBeforeTerminal
      ? { ...live, onGenerationTerminal: async () => {} }
      : live
  });
  context.setModelInterfaces(memory.port);
  context.registerProvider(
    "fal_ai",
    new FalProvider({ FAL_API_KEY: "test-key" }, { fetchFn: fal.fetch })
  );
  return { context, live };
}

function imageRequest(persist: GenerationRequest["persist"]): GenerationRequest {
  return {
    id: GENERATION_ID,
    provider: "fal_ai",
    model: ENDPOINT,
    capability: "text_to_image",
    params: { prompt: "a fox in snow" },
    persist
  };
}

/** One recovery pass, after the live lease has expired. */
async function recover(memory: DurableMemoryStore, fal: FakeFal): Promise<void> {
  await createGenerationRecoveryWorker(memory.port, {
    provider: createFalRecoveryQueueProvider(
      { getSecret: async () => "test-key" },
      { fetchFn: fal.fetch }
    ),
    now: () => new Date(Date.now() + 10 * 60_000)
  }).runOnce();
}

/**
 * The stopped process wakes up and tries its terminal write. Recovery holds
 * the lease, so the write is refused. Its heartbeat stops too.
 */
async function lateTerminal(live: GenerationLifecycleHooks): Promise<void> {
  await expect(
    live.onGenerationTerminal?.({
      generationId: GENERATION_ID,
      request: imageRequest(undefined),
      status: "failed",
      error: "late",
      receipt: null,
      assetIds: []
    })
  ).rejects.toThrow();
}

function attemptId(memory: DurableMemoryStore): string {
  const attempt = [...memory.attempts.values()].find(
    (row) => row.generation_id === GENERATION_ID
  );
  if (!attempt) throw new Error("The generation has no attempt");
  return attempt.id;
}

function setup(saving: AssetSaving, images = 1) {
  const fal = fakeFal(images);
  // The live download goes through the checked fetch, which calls the
  // global fetch. The queue calls take the provider's fetch.
  vi.stubGlobal("fetch", fal.fetch);
  const memory = createDurableMemoryStore({ saving });
  return { fal, memory, ...liveContext(memory, fal) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a live fal output saved before a stop", () => {
  it("is found by its stable id on a store that takes the caller's id", async () => {
    const { fal, memory, context, live } = setup("id");

    const result = await context.runGeneration(imageRequest({ stream: true }));
    const liveAssetId = result.assets[0]?.asset_id;
    expect(memory.assets.size).toBe(1);

    await recover(memory, fal);

    expect(memory.assets.size).toBe(1);
    expect(liveAssetId).toBe(
      stableGenerationOutputAssetId(GENERATION_ID, attemptId(memory), "images", 0)
    );
    const generation = memory.generations.get(GENERATION_ID);
    expect(generation?.status).toBe("completed");
    expect(generation?.asset_ids).toEqual([liveAssetId]);
    expect([...memory.assets.keys()]).toEqual([liveAssetId]);
    // Recovery found the asset and did not download the result again.
    expect(fal.mediaReads).toBe(1);
    expect(fal.posts).toBe(1);
    await lateTerminal(live);
    expect(memory.generations.get(GENERATION_ID)?.status).toBe("completed");
  });

  it("keeps its stable id when the seam saves the bytes it read into memory", async () => {
    const { fal, memory, context, live } = setup("id");

    const result = await context.runGeneration(imageRequest({}));
    const liveAssetId = result.assets[0]?.asset_id;
    expect(memory.assets.size).toBe(1);

    await recover(memory, fal);

    expect(memory.assets.size).toBe(1);
    expect(liveAssetId).toBe(
      stableGenerationOutputAssetId(GENERATION_ID, attemptId(memory), "images", 0)
    );
    expect(memory.generations.get(GENERATION_ID)?.asset_ids).toEqual([liveAssetId]);
    expect([...memory.assets.keys()]).toEqual([liveAssetId]);
    expect(fal.mediaReads).toBe(1);
    await lateTerminal(live);
  });

  it("records its staged import on a staging store, and recovery publishes that one", async () => {
    const { fal, memory, context, live } = setup("staging");

    const result = await context.runGeneration(imageRequest({ stream: true }));
    const liveAssetId = result.assets[0]?.asset_id;
    const rowsAfterStop = [...memory.outputs.values()].map((row) => ({ ...row }));
    expect(memory.assets.size).toBe(1);

    await recover(memory, fal);

    expect(memory.assets.size).toBe(1);
    expect(rowsAfterStop).toHaveLength(1);
    const [row] = rowsAfterStop;
    expect(row).toMatchObject({
      output_key: "images",
      output_index: 0,
      status: "saving",
      pending_import: { assetId: liveAssetId }
    });
    const generation = memory.generations.get(GENERATION_ID);
    expect(generation?.status).toBe("completed");
    expect(generation?.asset_ids).toEqual([liveAssetId]);
    expect([...memory.assets.keys()]).toEqual([liveAssetId]);
    expect(memory.outputs.get(row.id)).toMatchObject({
      status: "ready",
      asset_id: liveAssetId,
      pending_import: null
    });
    expect(fal.mediaReads).toBe(1);
    await lateTerminal(live);
  });

  it("clears the staged import when the live process completes", async () => {
    const fal = fakeFal(1);
    vi.stubGlobal("fetch", fal.fetch);
    const memory = createDurableMemoryStore({ saving: "staging" });
    const { context } = liveContext(memory, fal, false);

    const result = await context.runGeneration(imageRequest({ stream: true }));

    const liveAssetId = result.assets[0]?.asset_id;
    expect([...memory.assets.keys()]).toEqual([liveAssetId]);
    expect([...memory.outputs.values()]).toEqual([
      expect.objectContaining({
        status: "ready",
        asset_id: liveAssetId,
        pending_import: null
      })
    ]);
    expect(memory.generations.get(GENERATION_ID)).toMatchObject({
      status: "completed",
      asset_ids: [liveAssetId]
    });
  });

  it("leaves every output of the result to recovery when the process stops between two saves", async () => {
    const fal = fakeFal(2);
    vi.stubGlobal("fetch", fal.fetch);
    let firstPublished: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      firstPublished = resolve;
    });
    const memory = createDurableMemoryStore({
      saving: "staging",
      onPublished: () => firstPublished()
    });
    const { context, live } = liveContext(memory, fal);
    let liveStopped = false;
    fal.beforeMedia = async (url) => {
      if (!url.endsWith("out-1.png")) return;
      if (!liveStopped) {
        liveStopped = true;
        await published;
      }
      throw new Error("The process stopped before the second download");
    };

    await expect(
      context.runGenerationWith(imageRequest({ stream: true }), (provider, signal) => {
        if (!provider) throw new Error("No provider");
        return provider.textToImages(
          {
            prompt: "two foxes",
            model: { id: ENDPOINT, name: ENDPOINT, provider: "fal_ai" },
            signal
          },
          2
        );
      })
    ).rejects.toThrow(/stopped before the second download/u);
    fal.beforeMedia = undefined;
    const [liveAssetId] = [...memory.assets.keys()];
    expect(memory.assets.size).toBe(1);

    await recover(memory, fal);

    expect(memory.assets.size).toBe(2);
    const generation = memory.generations.get(GENERATION_ID);
    expect(generation?.status).toBe("completed");
    expect(generation?.asset_ids).toHaveLength(2);
    expect(generation?.asset_ids?.[0]).toBe(liveAssetId);
    expect(fal.mediaReads).toBe(2);
    await lateTerminal(live);
  });
});
