/**
 * Unified background thumbnail repair for missing video and audio thumbnails:
 * - Bounded-concurrency, deduplicated queue with per-version failure memory
 * - `assets.ensureThumbnail` tRPC mutation (video poster + audio showwavespic)
 * - Lazy repair triggered on `/api/storage/*_thumb.jpg` 404 misses
 * - Startup backfill sweep on local file storage
 * - Cache-busted local `thumb_url` and `resourceChangeBus` notification on repair
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import sharp from "sharp";
import { Asset, initTestDb, ModelObserver } from "@nodetool-ai/models";
import {
  encodeWav,
  generateMedia,
  sineSamples
} from "@nodetool-ai/runtime/media/testing";
import {
  assetObjectKey,
  FileStorageAdapter,
  InMemoryStorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";

const mocks = vi.hoisted(() => ({
  adapter: null as StorageAdapter | null
}));

vi.mock("@nodetool-ai/asset-services/storage", async (orig) => ({
  ...(await orig<typeof import("@nodetool-ai/asset-services/storage")>()),
  getAssetAdapter: () => mocks.adapter
}));

import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { lookupExternalAssetPath } from "@nodetool-ai/asset-services/external-asset-lookup";
import { createStorageHandler } from "../src/storage-api.js";
import {
  resourceChangeBus,
  startResourceChangeFeeds,
  stopResourceChangeFeeds,
  type ResourceBusSignal
} from "../src/lib/resource-change-bus.js";
import {
  ThumbnailRepairQueue,
  getRepairedThumbnailVersion,
  resetThumbnailRepairState,
  startThumbnailBackfillSweep,
  thumbnailRepairQueue,
  type ThumbnailRepairJob,
  type ThumbnailRepairResult
} from "../src/lib/thumbnail-repair.js";

const createCaller = createCallerFactory(appRouter);
const USER = "user-1";
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function makeCtx(userId = USER): Context {
  return {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;
}

let tmp: string;
let sampleVideo: string;
let sampleAudio: string;

beforeAll(async () => {
  tmp = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "thumb-repair-"))
  );
  sampleVideo = path.join(tmp, "clip.mp4");
  await generateMedia({
    outPath: sampleVideo,
    video: {
      source: "testsrc=size=160x120:rate=10:duration=2",
      options: { preset: "ultrafast" }
    }
  });
  sampleAudio = path.join(tmp, "voice.wav");
  const samples = sineSamples({
    sampleRate: 8000,
    channels: 1,
    durationSec: 2,
    frequency: 440,
    amplitude: 0.9
  });
  samples.fill(0, 0, 8000);
  await fs.writeFile(sampleAudio, encodeWav(samples, 8000, 1));
}, 60_000);

afterAll(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("ThumbnailRepairQueue", () => {
  function deferred() {
    let resolve!: (r: ThumbnailRepairResult) => void;
    const promise = new Promise<ThumbnailRepairResult>((r) => (resolve = r));
    return { promise, resolve };
  }

  it("deduplicates jobs, bounds concurrency, and remembers failed versions", async () => {
    const started: string[] = [];
    let active = 0;
    let maxActive = 0;
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const queue = new ThumbnailRepairQueue(async (job: ThumbnailRepairJob) => {
      started.push(job.assetId);
      active += 1;
      maxActive = Math.max(maxActive, active);
      const gate = deferred();
      gates.set(job.assetId, gate);
      const result = await gate.promise;
      active -= 1;
      return result;
    }, 2);

    expect(queue.enqueue({ assetId: "a", userId: USER, sourceVersion: "v1" })).toBe(true);
    expect(queue.enqueue({ assetId: "a", userId: USER, sourceVersion: "v1" })).toBe(false);
    expect(queue.enqueue({ assetId: "b", userId: USER, sourceVersion: "v1" })).toBe(true);
    expect(queue.enqueue({ assetId: "c", userId: USER, sourceVersion: "v1" })).toBe(true);
    expect(queue.enqueue({ assetId: "c", userId: USER, sourceVersion: "v1" })).toBe(false);

    expect(queue.status("a", "v1")).toBe("running");
    expect(queue.status("b", "v1")).toBe("running");
    expect(queue.status("c", "v1")).toBe("queued");
    expect(started).toEqual(["a", "b"]);
    expect(maxActive).toBe(2);

    gates.get("a")!.resolve({ outcome: "created", sourceVersion: "v1" });
    await vi.waitFor(() => expect(started).toEqual(["a", "b", "c"]));
    gates.get("b")!.resolve({ outcome: "failed", sourceVersion: "v1" });
    gates.get("c")!.resolve({ outcome: "ready", sourceVersion: "v1" });
    await queue.idle();

    expect(maxActive).toBe(2);
    expect(queue.status("b", "v1")).toBe("failed");
    // Same failed version is not re-enqueued (prevents tight loops).
    expect(queue.enqueue({ assetId: "b", userId: USER, sourceVersion: "v1" })).toBe(false);
    // A changed source version is eligible again.
    expect(queue.status("b", "v2")).toBeNull();
    queue.clearFailure("b");
    expect(queue.status("b", "v1")).toBeNull();
  });

  it("drops queued jobs, awaits running ones on cancel, and ignores aborted failure outcomes", async () => {
    const signals: AbortSignal[] = [];
    const ran: string[] = [];
    const gate = deferred();
    const queue = new ThumbnailRepairQueue(async (job, signal) => {
      ran.push(job.assetId);
      signals.push(signal);
      return gate.promise;
    }, 1);

    queue.enqueue({ assetId: "a", userId: USER, sourceVersion: "v1" });
    queue.enqueue({ assetId: "b", userId: USER, sourceVersion: "v1" });
    await queue.cancel("b");

    let cancelResolved = false;
    const cancelPromise = queue.cancel("a").then(() => {
      cancelResolved = true;
    });
    await Promise.resolve();
    expect(signals[0]!.aborted).toBe(true);
    expect(cancelResolved).toBe(false);

    gate.resolve({ outcome: "failed", sourceVersion: "v1" });
    await cancelPromise;
    await queue.idle();

    expect(ran).toEqual(["a"]);
    expect(cancelResolved).toBe(true);
    // An aborted job's failure must not poison future enqueues for that asset.
    expect(queue.status("a", "v1")).toBeNull();
  });
});

describe("background thumbnail repair integration", () => {
  let storageRoot: string;

  beforeEach(async () => {
    initTestDb();
    resetThumbnailRepairState();
    storageRoot = path.join(
      tmp,
      `storage-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    mocks.adapter = new FileStorageAdapter(storageRoot, {
      externalPathLookup: lookupExternalAssetPath
    });
  });

  afterEach(async () => {
    await thumbnailRepairQueue.idle();
    resetThumbnailRepairState();
    ModelObserver.clear();
  });

  async function storeAssetWithoutThumb(
    name: string,
    contentType: string,
    sourcePath: string
  ): Promise<Asset> {
    const asset = await Asset.create<Asset>({
      user_id: USER,
      name,
      content_type: contentType,
      parent_id: USER
    });
    const ext = contentType.split("/")[1] ?? "bin";
    const key = assetObjectKey(USER, `${asset.id}.${ext}`);
    await mocks.adapter!.store(key, await fs.readFile(sourcePath), contentType);
    return asset;
  }

  it("repairs a missing video thumbnail via assets.ensureThumbnail and publishes UPDATED", async () => {
    startResourceChangeFeeds();
    const asset = await storeAssetWithoutThumb("clip.mp4", "video/mp4", sampleVideo);
    const caller = createCaller(makeCtx());
    const before = await caller.assets.get({ id: asset.id });

    const signals: ResourceBusSignal[] = [];
    const unsubscribe = resourceChangeBus.subscribe((s) => signals.push(s));
    try {
      const ensured = await caller.assets.ensureThumbnail({ id: asset.id });
      expect(["queued", "running"]).toContain(ensured.status);
      expect(ensured.thumb_url).toBeNull();

      await thumbnailRepairQueue.idle();

      const thumbBytes = await fs.readFile(
        path.join(storageRoot, USER, `${asset.id}_thumb.jpg`)
      );
      expect([...thumbBytes.subarray(0, 3)]).toEqual(JPEG_MAGIC);

      const ready = await caller.assets.ensureThumbnail({ id: asset.id });
      expect(ready.status).toBe("ready");
      expect(ready.thumb_url).not.toBeNull();
      expect(ready.thumb_url).not.toBe(before.thumb_url);

      expect(signals).toEqual([
        expect.objectContaining({
          resource_type: "asset",
          event: "updated",
          owner_user_id: USER,
          resource: expect.objectContaining({ id: asset.id })
        })
      ]);
    } finally {
      unsubscribe();
      stopResourceChangeFeeds();
    }
  }, 60_000);

  it("repairs a missing audio waveform thumbnail via assets.ensureThumbnail", async () => {
    const asset = await storeAssetWithoutThumb("voice.wav", "audio/wav", sampleAudio);
    const caller = createCaller(makeCtx());

    const ensured = await caller.assets.ensureThumbnail({ id: asset.id });
    expect(["queued", "running"]).toContain(ensured.status);

    await thumbnailRepairQueue.idle();

    const thumbPath = path.join(storageRoot, USER, `${asset.id}_thumb.jpg`);
    const meta = await sharp(await fs.readFile(thumbPath)).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(256);

    const ready = await caller.assets.ensureThumbnail({ id: asset.id });
    expect(ready.status).toBe("ready");
    expect(ready.thumb_url).toContain(`${asset.id}_thumb.jpg?v=`);
  }, 60_000);

  it("triggers lazy background repair on /api/storage/*_thumb.jpg 404 misses without blocking", async () => {
    const asset = await storeAssetWithoutThumb("lazy.mp4", "video/mp4", sampleVideo);
    const handler = createStorageHandler({ storagePath: storageRoot });
    const req = () =>
      new Request(`http://localhost/api/storage/${USER}/${asset.id}_thumb.jpg`, {
        headers: { "x-user-id": USER }
      });

    const miss = await handler(req());
    expect(miss.status).toBe(404);

    await vi.waitFor(async () => {
      await thumbnailRepairQueue.idle();
      const exists = await fs
        .stat(path.join(storageRoot, USER, `${asset.id}_thumb.jpg`))
        .then(() => true, () => false);
      expect(exists).toBe(true);
    }, { timeout: 30_000 });

    const hit = await handler(req());
    expect(hit.status).toBe(200);
    expect(hit.headers.get("Content-Type")).toBe("image/jpeg");
  }, 60_000);

  it("remembers failure for corrupt/missing sources and skips offline external files", async () => {
    const broken = await Asset.create<Asset>({
      user_id: USER,
      name: "broken.mp4",
      content_type: "video/mp4",
      parent_id: USER
    });
    await mocks.adapter!.store(
      assetObjectKey(USER, `${broken.id}.mp4`),
      new TextEncoder().encode("not a valid video"),
      "video/mp4"
    );

    const caller = createCaller(makeCtx());
    const first = await caller.assets.ensureThumbnail({ id: broken.id });
    expect(["queued", "running"]).toContain(first.status);
    await thumbnailRepairQueue.idle();

    const second = await caller.assets.ensureThumbnail({ id: broken.id });
    expect(second.status).toBe("failed");
    expect(second.thumb_url).toBeNull();

    // Offline external file returns "none" without enqueueing.
    const offline = await Asset.create<Asset>({
      user_id: USER,
      name: "gone.mp4",
      content_type: "video/mp4",
      parent_id: USER,
      external_path: path.join(tmp, "does-not-exist.mp4")
    });
    const offlineRes = await caller.assets.ensureThumbnail({ id: offline.id });
    expect(offlineRes.status).toBe("none");
    expect(offlineRes.thumb_url).toBeNull();
  }, 60_000);

  it("rejects non-thumbnailed assets like folders and SVGs", async () => {
    const svg = await Asset.create<Asset>({
      user_id: USER,
      name: "logo.svg",
      content_type: "image/svg+xml",
      parent_id: USER
    });
    const caller = createCaller(makeCtx());
    await expect(
      caller.assets.ensureThumbnail({ id: svg.id })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("works against an object-style non-file storage adapter via assets.ensureThumbnail", async () => {
    const memory = new InMemoryStorageAdapter();
    mocks.adapter = memory;
    const asset = await Asset.create<Asset>({
      user_id: USER,
      name: "remote.wav",
      content_type: "audio/wav",
      parent_id: USER
    });
    await memory.store(
      assetObjectKey(USER, `${asset.id}.wav`),
      await fs.readFile(sampleAudio),
      "audio/wav"
    );

    const caller = createCaller(makeCtx());
    const first = await caller.assets.ensureThumbnail({ id: asset.id });
    expect(["queued", "running"]).toContain(first.status);
    await thumbnailRepairQueue.idle();

    const thumb = await memory.retrieve(
      memory.uriForKey(assetObjectKey(USER, `${asset.id}_thumb.jpg`))
    );
    expect(thumb).not.toBeNull();
    expect([...thumb!.subarray(0, 3)]).toEqual(JPEG_MAGIC);
  }, 60_000);

  it("cancels an in-flight repair on relinkExternal so old source bytes cannot overwrite the new thumbnail", async () => {
    vi.stubEnv("NODETOOL_LOCAL_FILE_ROOTS", tmp);
    vi.stubEnv("NODETOOL_ENV", "development");
    try {
      const relinkedAudio = path.join(tmp, "relinked-voice.wav");
      const relinkedSamples = sineSamples({
        sampleRate: 8000,
        channels: 1,
        durationSec: 1,
        frequency: 880,
        amplitude: 0.9
      });
      await fs.writeFile(relinkedAudio, encodeWav(relinkedSamples, 8000, 1));

      const statA = await fs.stat(sampleAudio);
      const asset = await Asset.create<Asset>({
        user_id: USER,
        name: "voice.wav",
        content_type: "audio/wav",
        parent_id: USER,
        external_path: sampleAudio,
        size: statA.size,
        metadata: {
          external_size: statA.size,
          external_mtime: statA.mtimeMs
        }
      });

      const caller = createCaller(makeCtx());
      const ensured = await caller.assets.ensureThumbnail({ id: asset.id });
      expect(["queued", "running"]).toContain(ensured.status);

      await caller.assets.relinkExternal({ id: asset.id, path: relinkedAudio });
      await thumbnailRepairQueue.idle();

      // The cancelled old repair must not publish a stale repaired version.
      expect(getRepairedThumbnailVersion(asset.id)).toBeNull();
      const thumbPath = path.join(storageRoot, USER, `${asset.id}_thumb.jpg`);
      const thumbBytes = await fs.readFile(thumbPath);
      expect([...thumbBytes.subarray(0, 3)]).toEqual(JPEG_MAGIC);

      // Compare against a clean thumbnail made directly from the relinked file.
      const refAsset = await storeAssetWithoutThumb(
        "ref-relinked.wav",
        "audio/wav",
        relinkedAudio
      );
      await caller.assets.ensureThumbnail({ id: refAsset.id });
      await thumbnailRepairQueue.idle();
      const expectedBytes = await fs.readFile(
        path.join(storageRoot, USER, `${refAsset.id}_thumb.jpg`)
      );
      expect(thumbBytes.equals(expectedBytes)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it("backfills missing video and audio thumbnails on local storage startup sweep", async () => {
    const video = await storeAssetWithoutThumb("sweep.mp4", "video/mp4", sampleVideo);
    const audio = await storeAssetWithoutThumb("sweep.wav", "audio/wav", sampleAudio);

    const stop = startThumbnailBackfillSweep({ delayMs: 10, batchSize: 10 });
    try {
      await vi.waitFor(async () => {
        const videoThumb = await fs
          .stat(path.join(storageRoot, USER, `${video.id}_thumb.jpg`))
          .then(() => true, () => false);
        const audioThumb = await fs
          .stat(path.join(storageRoot, USER, `${audio.id}_thumb.jpg`))
          .then(() => true, () => false);
        expect(videoThumb).toBe(true);
        expect(audioThumb).toBe(true);
      }, { timeout: 30_000 });
    } finally {
      stop();
    }
  }, 60_000);
});
