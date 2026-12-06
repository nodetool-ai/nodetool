/**
 * assets.resolve answers the original, proxy and thumbnail of each asset in
 * one batch. Local paths come from the storage.localPaths code and only on a
 * local server with file storage. One bad id fails alone.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStorageAdapter } from "@nodetool-ai/storage";

const state = vi.hoisted(() => ({
  adapter: null as unknown as FileStorageAdapter,
  localServer: true,
  proxyKey: null as string | null
}));

vi.mock("../src/lib/video-proxy.js", async (orig) => {
  const actual = await orig<typeof import("../src/lib/video-proxy.js")>();
  return {
    ...actual,
    videoProxyState: async (asset: Parameters<typeof actual.videoProxyState>[0]) =>
      state.proxyKey === null
        ? actual.videoProxyState(asset)
        : { status: "ready" as const, key: state.proxyKey, version: "v1" }
  };
});

vi.mock("@nodetool-ai/asset-services/storage", () => ({
  getAssetAdapter: () => state.adapter
}));

vi.mock("../src/lib/external-assets.js", () => ({
  externalAssetsAvailable: () => state.localServer
}));

import { Asset, ModelObserver, initTestDb } from "@nodetool-ai/models";
import { RESOLVE_MAX_ASSET_IDS } from "@nodetool-ai/protocol/api-schemas/assets.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const OWN = "0123456789abcdef0123456789abcdef";
const FOREIGN = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FOLDER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const MISSING = "cccccccccccccccccccccccccccccccc";

const createCaller = createCallerFactory(appRouter);

function caller(userId = "user-1") {
  const ctx: Context = {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  };
  return createCaller(ctx);
}

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "assets-resolve-")));
  await mkdir(join(root, "user-1"), { recursive: true });
  await mkdir(join(root, "user-2"), { recursive: true });
  await writeFile(join(root, "user-1", `${OWN}.png`), "own-bytes");
  await writeFile(join(root, "user-2", `${FOREIGN}.png`), "foreign");
  state.adapter = new FileStorageAdapter(root, { externalPathLookup: null });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  initTestDb();
  ModelObserver.clear();
  state.localServer = true;
  state.proxyKey = null;
  await Asset.create({ id: OWN, user_id: "user-1", name: "own.png", content_type: "image/png", size: 4 });
  await Asset.create({ id: FOREIGN, user_id: "user-2", name: "f.png", content_type: "image/png", size: 7 });
  await Asset.create({ id: FOLDER, user_id: "user-1", name: "Folder", content_type: "folder" });
});

describe("assets.resolve", () => {
  it("answers the files of each asset and an error for each bad id alone", async () => {
    const { assets } = await caller().assets.resolve({
      asset_ids: [MISSING, OWN, FOREIGN, FOLDER]
    });

    expect(assets.map((a) => [a.asset_id, a.error?.code ?? null])).toEqual([
      [MISSING, "NOT_FOUND"],
      [OWN, null],
      [FOREIGN, "NOT_FOUND"],
      [FOLDER, "INVALID_INPUT"]
    ]);
    const own = assets[1]!;
    const row = await Asset.find("user-1", OWN);
    expect(own.original).toMatchObject({
      content_type: "image/png",
      size: "own-bytes".length,
      updated_at: row!.updated_at,
      path: join(root, "user-1", `${OWN}.png`)
    });
    expect(own.original?.url).toContain(OWN);
    expect(typeof own.original?.modified_at).toBe("number");
    // No thumbnail file was made, so it has a URL but no local file.
    expect(own.thumbnail).toMatchObject({ content_type: "image/jpeg", path: null, size: null });
    expect(own.thumbnail?.url).toContain(`${OWN}_thumb.jpg`);
    // Only a video has a proxy.
    expect(own.proxy).toBeNull();
  });

  it("names no local path where storage.localPaths answers none", async () => {
    state.localServer = false;
    const { assets } = await caller().assets.resolve({ asset_ids: [OWN] });
    expect(assets[0]?.original).toMatchObject({ path: null, modified_at: null, size: 4 });
    expect(assets[0]?.original?.url).toContain(OWN);
  });

  it("refuses more ids than the batch limit", async () => {
    const ids = Array.from({ length: RESOLVE_MAX_ASSET_IDS + 1 }, () => OWN);
    await expect(caller().assets.resolve({ asset_ids: ids })).rejects.toThrow();
  });

  it("answers an ambiguous short id as an error for that id alone", async () => {
    const first = "dddddddddddd" + "0".repeat(20);
    const second = "dddddddddddd" + "1".repeat(20);
    await Asset.create({ id: first, user_id: "user-1", name: "a.png", content_type: "image/png" });
    await Asset.create({ id: second, user_id: "user-1", name: "b.png", content_type: "image/png" });
    const { assets } = await caller().assets.resolve({ asset_ids: ["dddddddddddd", OWN] });
    expect(assets.map((a) => [a.asset_id, a.error?.code ?? null])).toEqual([
      ["dddddddddddd", "INVALID_INPUT"],
      [OWN, null]
    ]);
  });

  it("answers an asset whose original is offline with OFFLINE for that id alone", async () => {
    const linked = "1111111111111111111111111111111a";
    const missingInProject = "1111111111111111111111111111111b";
    await Asset.create({
      id: linked,
      user_id: "user-1",
      name: "gone.png",
      content_type: "image/png",
      external_path: join(tmpdir(), "nodetool-missing-" + linked, "gone.png")
    });
    await Asset.create({
      id: missingInProject,
      user_id: "user-1",
      name: "moved.png",
      content_type: "image/png",
      workspace_path: "media/moved.png",
      metadata: { workspace_offline: true }
    });
    const { assets } = await caller().assets.resolve({
      asset_ids: [linked, missingInProject, OWN]
    });
    expect(assets.map((a) => [a.asset_id, a.error?.code ?? null, a.original])).toEqual([
      [linked, "OFFLINE", null],
      [missingInProject, "OFFLINE", null],
      [OWN, null, expect.anything()]
    ]);
  });

  it("names the content type of a WebM proxy", async () => {
    const video = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    await Asset.create({ id: video, user_id: "user-1", name: "v.mp4", content_type: "video/mp4" });
    state.proxyKey = `user-1/${video}_proxy.webm`;
    const { assets } = await caller().assets.resolve({ asset_ids: [video] });
    expect(assets[0]?.proxy?.content_type).toBe("video/webm");
  });
});
