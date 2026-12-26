/**
 * Phase 5 local-only helper isolation & backend-routing unit tests (D5, D6):
 * - `local-sqlite-lock.ts` never touches disk on `:memory:` SQLite, Postgres,
 *   or daemon mode.
 * - `project-asset-lookup.ts` is cloud-safe (zero `node:fs` imports).
 * - `moveDocumentWithAssets` routes through `resolveAssetBackend(userId).moveToProject`
 *   without relying on the global `setAssetFileMover` hook.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Asset,
  Storyboard,
  initTestDb,
  setAssetFileMover
} from "@nodetool-ai/models";
import {
  clearAssetBackendResolver,
  setAssetBackendResolver,
  type AssetBackend
} from "../src/backend/index.js";
import {
  isLocalSqliteLockEnabled,
  setLocalSqliteLockDirectory,
  withLocalSqliteFolderLock,
  withLocalSqliteNamedLock
} from "../src/local-sqlite-lock.js";
import { moveDocumentWithAssets } from "../src/move-document-with-assets.js";

describe("local-sqlite-lock boundary isolation (D5)", () => {
  beforeEach(() => {
    initTestDb();
    setLocalSqliteLockDirectory(undefined);
    clearAssetBackendResolver();
  });

  afterEach(() => {
    setLocalSqliteLockDirectory(undefined);
    clearAssetBackendResolver();
  });

  it("stays disabled and touches no disk on :memory: SQLite", async () => {
    expect(isLocalSqliteLockEnabled("1")).toBe(false);
    const ran = await withLocalSqliteFolderLock("1", "proj-1", async () => "ok");
    expect(ran).toBe("ok");
    const named = await withLocalSqliteNamedLock("named-1", async () => 42, "1");
    expect(named).toBe(42);
  });

  it("stays disabled in daemon mode for the daemon owner even without an explicit null override", async () => {
    const fakeDaemon = { kind: "daemon" } as unknown as AssetBackend;
    const fakeWorkspace = { kind: "workspace" } as unknown as AssetBackend;
    setAssetBackendResolver((uid) => (uid === "1" ? fakeDaemon : fakeWorkspace));

    expect(isLocalSqliteLockEnabled("1")).toBe(false);
    const ran = await withLocalSqliteFolderLock("1", "proj-1", async () => "daemon-ok");
    expect(ran).toBe("daemon-ok");
  });

  it("honors explicit null override for in-process locking only", () => {
    setLocalSqliteLockDirectory(null);
    expect(isLocalSqliteLockEnabled("1")).toBe(false);
  });
});

describe("project-asset-lookup cloud-safe separation (D5)", () => {
  it("keeps project-asset-lookup.ts and project-asset-storage.ts free of node:fs and external-asset-lookup imports", async () => {
    const lookupSrc = await readFile(
      fileURLToPath(new URL("../src/project-asset-lookup.ts", import.meta.url)),
      "utf8"
    );
    const storageSrc = await readFile(
      fileURLToPath(new URL("../src/project-asset-storage.ts", import.meta.url)),
      "utf8"
    );
    expect(lookupSrc).not.toMatch(/from\s+["'](?:node:fs|\.?\/external-asset-lookup)/);
    expect(storageSrc).not.toMatch(/from\s+["']\.?\/external-asset-lookup/);
  });
});

describe("moveDocumentWithAssets routes through AssetBackend.moveToProject", () => {
  beforeEach(() => {
    initTestDb();
    clearAssetBackendResolver();
  });

  afterEach(() => {
    clearAssetBackendResolver();
  });

  it("delegates asset moves to resolveAssetBackend(userId).moveToProject even when setAssetFileMover is null", async () => {
    const userId = "owner";
    const fromProject = "proj-from";
    const toProject = "proj-to";

    const asset = await Asset.create<Asset>({
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      user_id: userId,
      project_id: fromProject,
      parent_id: userId,
      name: "clip.png",
      content_type: "image/png",
      workspace_path: "Generated/clip.png"
    });
    await Storyboard.create<Storyboard>({
      id: "board-1",
      user_id: userId,
      project_id: fromProject,
      name: "Board",
      document: JSON.stringify({
        shots: [{ keyframe: { uri: `asset://${asset.id}.png`, asset_id: asset.id } }]
      })
    });

    const moveToProject = vi.fn(async ({ assetId, projectId }: { userId: string; assetId: string; projectId: string }) => {
      const row = await Asset.find(userId, assetId);
      if (!row) throw new Error("missing");
      row.project_id = projectId;
      await row.save();
      return row;
    });
    const fakeBackend = {
      kind: "daemon",
      getMany: async ({ userId: u, ids }: { userId: string; ids: readonly string[] }) =>
        Asset.findMany(u, [...ids]),
      moveToProject
    } as unknown as AssetBackend;

    setAssetFileMover(null);
    setAssetBackendResolver(() => fakeBackend);

    const res = await moveDocumentWithAssets(userId, "storyboard", "board-1", toProject);
    expect(res.moved).toBe(true);
    expect(res.movedAssetIds).toEqual([asset.id]);
    expect(moveToProject).toHaveBeenCalledWith({
      userId,
      assetId: asset.id,
      projectId: toProject
    });
  });
});
