/**
 * Thumbnails a client draws: the server cannot render a 3D model, so the first
 * browser that shows one stores the picture through `assets.storeThumbnail`.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { Asset, initTestDb } from "@nodetool-ai/models";
import {
  assetObjectKey,
  FileStorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";

const mocks = vi.hoisted(() => ({ adapter: null as StorageAdapter | null }));

vi.mock("@nodetool-ai/asset-services/storage", async (orig) => ({
  ...(await orig<typeof import("@nodetool-ai/asset-services/storage")>()),
  getAssetAdapter: () => mocks.adapter
}));

import {
  refreshAssetThumbnail,
  storeAssetThumbnail,
  thumbnailKey
} from "@nodetool-ai/asset-services/thumbnail";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { resetThumbnailRepairState } from "../src/lib/thumbnail-repair.js";

const createCaller = createCallerFactory(appRouter);
const USER = "user-1";

const callerFor = (userId: string) =>
  createCaller({
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);

const picture = async (size = 1024): Promise<string> =>
  (
    await sharp({
      create: { width: size, height: size, channels: 3, background: "#336699" }
    })
      .webp()
      .toBuffer()
  ).toString("base64");

describe("assets.storeThumbnail", () => {
  let dir: string;
  let adapter: FileStorageAdapter;

  beforeEach(async () => {
    initTestDb();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "drawn-thumb-"));
    adapter = new FileStorageAdapter(dir);
    mocks.adapter = adapter;
  });

  afterEach(async () => {
    resetThumbnailRepairState();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const model = (contentType = "model/gltf-binary"): Promise<Asset> =>
    Asset.create<Asset>({
      user_id: USER,
      name: "Jet.glb",
      content_type: contentType,
      parent_id: USER
    });

  const stored = (asset: Asset): Promise<Uint8Array | null> =>
    adapter.retrieve(
      adapter.uriForKey(assetObjectKey(USER, thumbnailKey(asset.id)))
    );

  it("stores the picture as a JPEG of thumbnail size and lists its URL", async () => {
    const asset = await model();
    const caller = callerFor(USER);
    const before = await caller.assets.get({ id: asset.id });
    // No URL before a picture exists: every client would show a broken image.
    expect(before.thumb_url).toBeNull();

    const { thumb_url } = await caller.assets.storeThumbnail({
      id: asset.id,
      updated_at: before.updated_at as string,
      image: await picture()
    });

    const bytes = await stored(asset);
    const info = await sharp(bytes as Uint8Array).metadata();
    expect([info.format, info.width, info.height]).toEqual(["jpeg", 512, 512]);
    expect(thumb_url).toContain(thumbnailKey(asset.id));
    // The picture is not a change to the asset, and the next listing has it.
    const after = await caller.assets.get({ id: asset.id });
    expect(after).toEqual({ ...before, thumb_url });
  });

  it("refuses a picture of an earlier version of the model", async () => {
    const asset = await model();
    await expect(
      callerFor(USER).assets.storeThumbnail({
        id: asset.id,
        updated_at: "2020-01-01T00:00:00.000Z",
        image: await picture()
      })
    ).rejects.toThrow(/modified since/);
    expect(await stored(asset)).toBeNull();
  });

  it("refuses another user, another type, and bytes that are not a picture", async () => {
    const asset = await model();
    const image = await model("image/png");
    const input = { updated_at: asset.updated_at, image: await picture(8) };

    await expect(
      callerFor("someone-else").assets.storeThumbnail({ ...input, id: asset.id })
    ).rejects.toThrow(/not found/i);
    await expect(
      callerFor(USER).assets.storeThumbnail({
        ...input,
        id: image.id,
        updated_at: image.updated_at
      })
    ).rejects.toThrow(/server makes/);
    await expect(
      callerFor(USER).assets.storeThumbnail({
        ...input,
        id: asset.id,
        image: Buffer.from("not a picture").toString("base64")
      })
    ).rejects.toThrow(/not a picture/);
    expect(await stored(asset)).toBeNull();
  });

  it.each([
    [
      "saved",
      (asset: Asset) =>
        storeAssetThumbnail(USER, asset.id, asset.content_type, {
          bytes: new Uint8Array([1])
        })
    ],
    [
      "changed in its folder",
      (asset: Asset) =>
        refreshAssetThumbnail(USER, asset.id, asset.content_type, null)
    ]
  ])("drops the picture when the model is %s", async (_name, change) => {
    const asset = await model();
    await callerFor(USER).assets.storeThumbnail({
      id: asset.id,
      updated_at: asset.updated_at,
      image: await picture(64)
    });
    expect(await stored(asset)).not.toBeNull();

    await change(asset);
    expect(await stored(asset)).toBeNull();
    const { thumb_url } = await callerFor(USER).assets.get({ id: asset.id });
    expect(thumb_url).toBeNull();
  });
});
