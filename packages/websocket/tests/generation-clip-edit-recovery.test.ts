/**
 * The case of docs/plans/native-apps/sidecar.md section 3.4 against the
 * Drizzle store port: a fal video edit with a `timeline_clip` destination,
 * on a fake fal queue on a loopback port.
 *
 * The live process stops after it binds the provider request. Recovery then
 * finishes the paid request, saves its video and puts the take on the clip.
 * Each stop and retry must leave exactly one POST and one asset. A web editor
 * edit that finished live keeps one take after recovery runs.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Asset,
  ModelObserver,
  Prediction,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import {
  FalProvider,
  ProcessingContext,
  type GenerationLifecycleHooks,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import {
  captureMediaEditSourceContext,
  composeGenerativeTakePatch,
  createMediaEditRequest,
  ensureBaselineTake,
  makeClip,
  makeTrack,
  mediaEditGenerateMediaData
} from "@nodetool-ai/timeline";
import {
  DirectGenerationService,
  createFalGenerationLifecycleHooks,
  createFalRecoveryQueueProvider,
  createGenerationRecoveryWorker,
  generationStoreOf,
  parseGenerateMediaData
} from "@nodetool-ai/generation-services";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const USER = "user-1";
const ENDPOINT = "fal-ai/wan-vace-14b/video-to-video";
const REQUEST_ID = "fal-request-1";
const MEDIA = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 1, 2, 3, 4]);

/** A fal queue on a loopback port, and a count of what it was asked. */
interface FakeFalQueue {
  readonly origin: string;
  readonly posts: string[];
  mediaReads: number;
  close(): Promise<void>;
}

async function startFakeFalQueue(): Promise<FakeFalQueue> {
  const queue = { posts: [] as string[], mediaReads: 0 };
  let origin = "";
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://loopback").pathname;
    const json = (body: unknown): void => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/media/edit.mp4") {
      queue.mediaReads += 1;
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(Buffer.from(MEDIA));
      return;
    }
    if (req.method === "POST") {
      queue.posts.push(`${path}${new URL(req.url ?? "/", origin).search}`);
      const base = `${origin}${path}/requests/${REQUEST_ID}`;
      json({
        request_id: REQUEST_ID,
        status_url: `${base}/status`,
        response_url: base,
        cancel_url: `${base}/cancel`
      });
      return;
    }
    if (path.endsWith(`/requests/${REQUEST_ID}/status`)) {
      json({ status: "COMPLETED" });
      return;
    }
    if (path.endsWith(`/requests/${REQUEST_ID}`)) {
      json({ video: { url: `${origin}/media/edit.mp4` } });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(queue, {
    origin,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      })
  });
}

/** Send the calls to queue.fal.run to the fake queue. */
function loopbackFetch(
  queue: FakeFalQueue,
  stopAfterBind = false
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (stopAfterBind && url.includes("/requests/")) {
      throw new Error("The live process stopped after the bind");
    }
    return fetch(url.replace("https://queue.fal.run", queue.origin), init);
  }) as typeof fetch;
}

/** The port, with one call that stops the process once after it runs. */
function stopOnceAfter<K extends keyof ProcessingContextModelInterfaces>(
  port: ProcessingContextModelInterfaces,
  method: K
): ProcessingContextModelInterfaces {
  const real = port[method] as unknown as (...args: unknown[]) => Promise<unknown>;
  let stopped = false;
  return {
    ...port,
    [method]: async (...args: unknown[]) => {
      const result = await real(...args);
      if (!stopped) {
        stopped = true;
        throw new Error(`The process stopped after ${String(method)}`);
      }
      return result;
    }
  };
}

let folders: ProjectFolderFixture;
let queue: FakeFalQueue;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER]);
  queue = await startFakeFalQueue();
  // The recovery download goes through the checked fetch. The fake media
  // host is on a loopback address, which the operator switch allows.
  vi.stubEnv("NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH", "1");
  // The source video upload is not part of the case.
  vi.spyOn(
    FalProvider.prototype as unknown as { upload: () => Promise<string> },
    "upload"
  ).mockResolvedValue("https://fal.media/source.mp4");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  ModelObserver.clear();
  await queue.close();
  await folders.cleanup();
});

/** A sequence with one video clip, and the media edit request for it. */
async function clipEdit() {
  const { project } = await projectWithFolder(USER, "Film");
  const clip = makeClip({
    id: "clip-1",
    trackId: "track-1",
    name: "source",
    startMs: 1200,
    durationMs: 2000,
    inPointMs: 500,
    outPointMs: 2500,
    currentAssetId: "original-asset",
    mediaType: "video",
    sourceType: "imported",
    status: "generated"
  });
  const sequence = await TimelineSequence.create({
    user_id: USER,
    project_id: project.id,
    name: "edit",
    fps: 30,
    width: 160,
    height: 90,
    duration_ms: 3200,
    document: JSON.stringify({
      tracks: [makeTrack({ id: "track-1", type: "video" })],
      clips: [clip],
      markers: []
    })
  });
  const source = captureMediaEditSourceContext(
    sequence.id,
    ensureBaselineTake(clip)
  );
  if (!source.ok) throw new Error(source.error);
  const edit = createMediaEditRequest({
    sourceContext: source.context,
    instruction: "night",
    provider: "fal_ai",
    model: ENDPOINT
  });
  return { project, sequence, clip, source: source.context, edit };
}

/**
 * Run the edit as the timeline media edit capability does, in a process that
 * stops after the bind: the status poll fails and no terminal write follows.
 */
async function runLiveUntilBind(
  port: ProcessingContextModelInterfaces,
  setup: Awaited<ReturnType<typeof clipEdit>>
): Promise<{ generationId: string; live: GenerationLifecycleHooks }> {
  const live = createFalGenerationLifecycleHooks({
    store: generationStoreOf(port),
    userId: USER,
    projectId: setup.project.id,
    publicUrl: null
  });
  const context = new ProcessingContext({
    jobId: "job-live",
    userId: USER,
    projectId: setup.project.id,
    // The process stops before its terminal write.
    generationLifecycle: { ...live, onGenerationTerminal: async () => {} }
  });
  context.setModelInterfaces(port);
  context.registerProvider(
    "fal_ai",
    new FalProvider(
      { FAL_API_KEY: "test-key" },
      { fetchFn: loopbackFetch(queue, true) }
    )
  );
  const generationId = "a".repeat(32);
  await expect(
    context.runGeneration({
      id: generationId,
      provider: "fal_ai",
      model: ENDPOINT,
      capability: "video_to_video",
      params: {
        video: new Uint8Array([9, 9, 9]),
        prompt: "night",
        duration_seconds: setup.source.timelineDurationMs / 1000,
        media_edit: setup.edit,
        source_context: setup.source
      },
      origin: { surface: "capability" },
      persist: { name: "video-edit-clip-1", mime: "video/mp4", stream: true },
      destination: {
        document_id: setup.sequence.id,
        target_type: "timeline_clip",
        target_id: setup.clip.id,
        selected: false
      }
    })
  ).rejects.toThrow(/stopped after the bind/u);
  return { generationId, live };
}

function recoveryWorker(
  port: ProcessingContextModelInterfaces,
  clock: { now: number }
) {
  return createGenerationRecoveryWorker(port, {
    provider: createFalRecoveryQueueProvider(
      { getSecret: async () => "test-key" },
      { fetchFn: loopbackFetch(queue) }
    ),
    now: () => new Date(clock.now)
  });
}

async function generationAssets(generationId: string): Promise<Asset[]> {
  const all = await Asset.allForMigration(USER);
  return all.filter(
    (asset) => asset.content_type === "video/mp4" && asset.id !== "original-asset"
  );
}

describe("a fal clip edit on the Drizzle port", () => {
  it("recovers a stop after the bind and a stop after the document save with one POST and one asset", async () => {
    const setup = await clipEdit();
    const port = serverModelInterfaces();
    const { generationId, live } = await runLiveUntilBind(port, setup);

    expect(queue.posts).toHaveLength(1);
    // A host with no public URL builds no webhook.
    expect(queue.posts[0]).not.toContain("fal_webhook");
    const bound = await Prediction.find(generationId);
    expect(bound?.provider_request_id ?? null).toBe(REQUEST_ID);

    // The first recovery stops after it saves the timeline document.
    const clock = { now: Date.now() + 10 * 60_000 };
    await recoveryWorker(
      stopOnceAfter(port, "saveTimelineDocument"),
      clock
    ).runOnce();
    const afterStop = (await TimelineSequence.findById(setup.sequence.id))!
      .toDocument()
      .clips[0];
    expect(
      afterStop.versions?.filter((take) => take.id === generationId)
    ).toHaveLength(1);

    clock.now += 10 * 60_000;
    await recoveryWorker(port, clock).runOnce();

    const recovered = await Prediction.find(generationId);
    expect(recovered?.status).toBe("completed");
    expect(recovered?.attachment_status).toBe("attached");
    expect(recovered?.asset_ids).toHaveLength(1);
    const assets = await generationAssets(generationId);
    expect(assets.map((asset) => asset.id)).toEqual(recovered?.asset_ids);
    expect(assets[0].workspace_path).toBeTruthy();
    const clip = (await TimelineSequence.findById(setup.sequence.id))!
      .toDocument()
      .clips[0];
    const takes = clip.versions?.filter((take) => take.id === generationId);
    expect(takes).toHaveLength(1);
    expect(takes?.[0]).toMatchObject({
      assetId: assets[0].id,
      source: "video_to_video"
    });
    expect(queue.posts).toHaveLength(1);
    expect(queue.mediaReads).toBe(1);

    // The stopped live process cannot overwrite the recovered rows.
    await expect(
      live.onGenerationTerminal?.({
        generationId,
        request: {
          provider: "fal_ai",
          model: ENDPOINT,
          capability: "video_to_video"
        },
        status: "failed",
        error: "late",
        receipt: null,
        assetIds: []
      })
    ).rejects.toThrow();
    expect((await Prediction.find(generationId))?.status).toBe("completed");
  });

  it("makes no second asset when it replays an output after the asset write", async () => {
    const setup = await clipEdit();
    const port = serverModelInterfaces();
    const { generationId } = await runLiveUntilBind(port, setup);

    // The first recovery stops after it writes the asset and before it
    // confirms the output row.
    const clock = { now: Date.now() + 10 * 60_000 };
    await recoveryWorker(
      stopOnceAfter(port, "createAssetFromStream"),
      clock
    ).runOnce();
    expect(await generationAssets(generationId)).toHaveLength(1);
    expect((await Prediction.find(generationId))?.status).not.toBe("completed");

    clock.now += 10 * 60_000;
    await recoveryWorker(port, clock).runOnce();

    const recovered = await Prediction.find(generationId);
    expect(recovered?.status).toBe("completed");
    const assets = await generationAssets(generationId);
    expect(assets).toHaveLength(1);
    expect(recovered?.asset_ids).toEqual([assets[0].id]);
    // The replay found the stored asset and did not download again.
    expect(queue.mediaReads).toBe(1);
    expect(queue.posts).toHaveLength(1);
  });

  it("keeps one take when the web editor lands its edit before recovery runs", async () => {
    const setup = await clipEdit();
    // An endpoint the fal catalog lists for video_to_video, as the editor's
    // model picker offers.
    const edit = createMediaEditRequest({
      sourceContext: setup.source,
      instruction: "night",
      provider: "fal_ai",
      model: "fal-ai/ltx-2-19b/video-to-video"
    });
    // The web editor records the source take before it submits the edit.
    const submitted = (await TimelineSequence.findById(setup.sequence.id))!;
    await TimelineSequence.updateDocumentIfUnchanged(
      setup.sequence.id,
      submitted.updated_at,
      { ...submitted.toDocument(), clips: [ensureBaselineTake(setup.clip)] }
    );
    const source = {
      id: "original-asset",
      content_type: "video/mp4",
      name: "source",
      metadata: null
    };
    const server = serverModelInterfaces();
    const port: ProcessingContextModelInterfaces = {
      ...server,
      getAssetInfo: async (args) =>
        args.assetId === source.id
          ? source
          : ((await server.getAssetInfo?.(args)) ?? null),
      readAssetBytes: async (args) =>
        args.id === source.id
          ? { asset: source, bytes: MEDIA }
          : ((await server.readAssetBytes?.(args)) ?? null)
    };
    const service = new DirectGenerationService({
      store: port,
      requireUserId: () => USER,
      resolveProvider: async () =>
        new FalProvider({ FAL_API_KEY: "test-key" }, { origin: queue.origin }),
      registerAbort: () => () => {},
      logError: () => {},
      durable: true,
      trimVideoWindow: async (bytes) => bytes
    });

    // The `generate_media` command the web editor sends, under its own
    // request id: a dashed UUID that is not the generation id.
    const requestId = randomUUID();
    const result = await service.runDirectMediaGeneration({
      ...parseGenerateMediaData(mediaEditGenerateMediaData(edit), {
        provider: "fal_ai",
        model: edit.model
      }),
      requestId
    });
    const [assetId] = result.asset_ids;
    const [generation] = await Prediction.byRequestIds(USER, [requestId]);
    expect(generation?.id).not.toBe(requestId);

    // The live reply lands the take as the web editor does, and autosaves it.
    const live = (await TimelineSequence.findById(setup.sequence.id))!;
    const document = live.toDocument();
    const landed = composeGenerativeTakePatch(document.clips[0], "restyle", {
      assetId,
      jobId: requestId,
      createdAt: new Date().toISOString(),
      provider: edit.provider,
      model: edit.model,
      prompt: edit.instruction,
      durationMs: setup.source.timelineDurationMs,
      mediaEdit: edit
    });
    await TimelineSequence.updateDocumentIfUnchanged(
      setup.sequence.id,
      live.updated_at,
      { ...document, clips: [landed] }
    );

    // The live path left the attachment to recovery, which runs a minute on.
    const clock = { now: Date.now() + 10 * 60_000 };
    await recoveryWorker(port, clock).runOnce();

    const clip = (await TimelineSequence.findById(setup.sequence.id))!
      .toDocument()
      .clips[0];
    expect(
      clip.versions?.filter((take) => take.assetId === assetId)
    ).toHaveLength(1);
    expect((await Prediction.find(generation!.id))?.attachment_status).toBe(
      "attached"
    );
    expect(queue.posts).toHaveLength(1);
  });
});
