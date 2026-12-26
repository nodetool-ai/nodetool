/**
 * Concurrent compare-and-swap (CAS) and rollback tests for `assets.update`.
 *
 * Verifies that two concurrent `assets.update` calls carrying the same
 * `expected_updated_at` on a folder-backed (or legacy) asset serialize under
 * the project folder lock so exactly one succeeds and the second fails with
 * CONFLICT, keeping the winner's bytes on disk and in the database. Also
 * verifies that a DB save failure rolls back file changes cleanly and that
 * thumbnail generation runs after the project folder lock is released.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { TRPCError } from "@trpc/server";
import {
  Asset,
  ModelObserver,
  Workspace as WorkspaceRow,
  initTestDb
} from "@nodetool-ai/models";
import {
  FileStorageAdapter,
  InMemoryStorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";
import type { Workspace } from "@nodetool-ai/runtime";

const mocks = vi.hoisted(() => ({
  adapter: null as StorageAdapter | null,
  onThumbnail: null as
    | ((userId: string, assetId: string, contentType: string) => Promise<void>)
    | null
}));

vi.mock("@nodetool-ai/asset-services/storage", async (orig) => {
  const actual =
    await orig<typeof import("@nodetool-ai/asset-services/storage")>();
  return { ...actual, getAssetAdapter: () => mocks.adapter };
});

vi.mock("@nodetool-ai/asset-services/thumbnail", async (orig) => {
  const actual =
    await orig<typeof import("@nodetool-ai/asset-services/thumbnail")>();
  return {
    ...actual,
    storeAssetThumbnail: async (
      userId: string,
      assetId: string,
      contentType: string,
      source: Parameters<typeof actual.storeAssetThumbnail>[3]
    ) => {
      if (mocks.onThumbnail) {
        await mocks.onThumbnail(userId, assetId, contentType);
      }
      return actual.storeAssetThumbnail(userId, assetId, contentType, source);
    }
  };
});

import {
  setWorkspaceCloudStorage,
  workspaceFromRow
} from "@nodetool-ai/execution/service";
import {
  saveProjectAsset,
  withProjectFolderLock
} from "@nodetool-ai/asset-services/project-asset";
import { ProjectAssetStorageAdapter } from "@nodetool-ai/asset-services/project-asset-storage";
import { partialContentHash } from "@nodetool-ai/asset-services/project-asset-file";
import { lookupExternalAssetPath } from "@nodetool-ai/asset-services/external-asset-lookup";
import { getAssetStorageKey } from "@nodetool-ai/asset-services/asset-paths";
import {
  cancelProjectReconciles,
  flushProjectReconciles
} from "@nodetool-ai/project-services/project-index";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const createCaller = createCallerFactory(appRouter);
const USER = "1";
const encoder = new TextEncoder();

const PNG_1x1 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);

function makeCtx(userId = USER): Context {
  return {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;
}

function folderOf(row: WorkspaceRow): Workspace {
  const workspace = workspaceFromRow(row);
  if (!workspace) {
    throw new Error("no workspace for row");
  }
  return workspace;
}

/**
 * Synchronize the first two `Asset.find` calls for `assetId` so two concurrent
 * `assets.update` calls both complete their initial pre-lock load before either
 * enters the project folder lock.
 */
function barrierFirstTwoLoads(assetId: string): void {
  const originalFind = Asset.find.bind(Asset);
  let seen = 0;
  let releaseBoth!: () => void;
  const bothLoaded = new Promise<void>((resolve) => {
    releaseBoth = resolve;
  });

  vi.spyOn(Asset, "find").mockImplementation(async (userId, id) => {
    const found = await originalFind(userId, id);
    if (id === assetId && seen < 2) {
      seen += 1;
      if (seen === 2) {
        releaseBoth();
      } else {
        await bothLoaded;
      }
    }
    return found;
  });
}

let folders: ProjectFolderFixture;
let tmpDir: string;
let storageRoot: string;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER]);
  tmpDir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "trpc-assets-cas-"))
  );
  storageRoot = path.join(tmpDir, "storage");
  vi.stubEnv("NODETOOL_ENV", "development");
  vi.stubEnv("NODETOOL_STORAGE_BACKEND", "file");
  mocks.onThumbnail = null;
});

afterEach(async () => {
  await flushProjectReconciles();
  cancelProjectReconciles();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  ModelObserver.clear();
  setWorkspaceCloudStorage(null);
  mocks.adapter = null;
  mocks.onThumbnail = null;
  await folders.cleanup();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe.each(["local", "cloud"] as const)(
  "assets.update optimistic concurrency and rollback (%s)",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("NODETOOL_WORKSPACE_STORAGE", mode);
      if (mode === "local") {
        mocks.adapter = new FileStorageAdapter(storageRoot, {
          externalPathLookup: lookupExternalAssetPath
        });
        setWorkspaceCloudStorage(null);
      } else {
        const bucket = new InMemoryStorageAdapter();
        const adapter = new ProjectAssetStorageAdapter(bucket);
        mocks.adapter = adapter;
        setWorkspaceCloudStorage(adapter);
      }
    });

    it("serializes two concurrent folder-backed updates with the same expected_updated_at so one succeeds and the second fails with CONFLICT", async () => {
      const { project, folder } = await projectWithFolder(USER, "Canvas");
      const initial = await saveProjectAsset({
        projectId: project.id,
        userId: USER,
        name: "board.canvas.json",
        contentType: "application/json",
        bytes: encoder.encode('{"version":0,"title":"initial"}')
      });
      const expectedUpdatedAt = initial.updated_at;
      const payloadA = '{"version":1,"title":"writer-a"}';
      const payloadB = '{"version":2,"title":"writer-b"}';

      barrierFirstTwoLoads(initial.id);
      const caller = createCaller(makeCtx());

      const outcomes = await Promise.allSettled([
        caller.assets.update({
          id: initial.id,
          data: payloadA,
          expected_updated_at: expectedUpdatedAt
        }),
        caller.assets.update({
          id: initial.id,
          data: payloadB,
          expected_updated_at: expectedUpdatedAt
        })
      ]);

      const fulfilled = outcomes.filter(
        (o): o is PromiseFulfilledResult<Awaited<ReturnType<typeof caller.assets.update>>> =>
          o.status === "fulfilled"
      );
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === "rejected"
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const conflictError = rejected[0]?.reason;
      expect(conflictError).toBeInstanceOf(TRPCError);
      if (conflictError instanceof TRPCError) {
        expect(conflictError.code).toBe("CONFLICT");
        expect(conflictError.message).toMatch(/modified since last read/i);
      }

      const winnerResponse = fulfilled[0]!.value;
      const persistedRow = await Asset.find(USER, initial.id);
      expect(persistedRow).not.toBeNull();
      expect(persistedRow!.updated_at).toBe(winnerResponse.updated_at);
      expect(persistedRow!.updated_at).not.toBe(expectedUpdatedAt);

      const winnerBytes = await folderOf(folder).read(
        persistedRow!.workspace_path!
      );
      expect(winnerBytes).not.toBeNull();
      const winnerText = new TextDecoder().decode(winnerBytes!);
      expect([payloadA, payloadB]).toContain(winnerText);
      expect(persistedRow!.size).toBe(winnerBytes!.byteLength);
      expect(persistedRow!.metadata?.["workspace_hash"]).toBe(
        partialContentHash(winnerBytes!)
      );
    });

    it("rolls back in-place file bytes when the DB save fails on a folder-backed asset", async () => {
      const { project, folder } = await projectWithFolder(USER, "Canvas");
      const originalText = '{"version":0,"keep":"original"}';
      const originalBytes = encoder.encode(originalText);
      const initial = await saveProjectAsset({
        projectId: project.id,
        userId: USER,
        name: "board.canvas.json",
        contentType: "application/json",
        bytes: originalBytes
      });

      const originalSave = Asset.prototype.save;
      vi.spyOn(Asset.prototype, "save").mockImplementationOnce(async () => {
        throw new Error("simulated db failure");
      });

      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.update({
          id: initial.id,
          data: '{"version":1,"keep":"should-rollback"}',
          expected_updated_at: initial.updated_at
        })
      ).rejects.toThrow("simulated db failure");

      Asset.prototype.save = originalSave;

      const diskBytes = await folderOf(folder).read(initial.workspace_path!);
      expect(diskBytes).not.toBeNull();
      expect(new TextDecoder().decode(diskBytes!)).toBe(originalText);

      const row = await Asset.find(USER, initial.id);
      expect(row?.updated_at).toBe(initial.updated_at);
      expect(row?.size).toBe(originalBytes.byteLength);
      expect(row?.metadata?.["workspace_hash"]).toBe(
        partialContentHash(originalBytes)
      );
    });

    it("rolls back a newly claimed file when changing content_type fails to save in DB", async () => {
      const { project, folder } = await projectWithFolder(USER, "Canvas");
      const initial = await saveProjectAsset({
        projectId: project.id,
        userId: USER,
        name: "art",
        contentType: "image/png",
        bytes: PNG_1x1
      });
      const initialPath = initial.workspace_path!;

      vi.spyOn(Asset.prototype, "save").mockImplementationOnce(async () => {
        throw new Error("simulated extension change db failure");
      });

      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.update({
          id: initial.id,
          content_type: "image/jpeg",
          data: Buffer.from(PNG_1x1).toString("base64"),
          data_encoding: "base64",
          expected_updated_at: initial.updated_at
        })
      ).rejects.toThrow("simulated extension change db failure");

      const files = (await folderOf(folder).list("", { recursive: true }))
        .filter((entry) => !entry.isDirectory)
        .map((entry) => entry.path);
      expect(files).toEqual([initialPath]);
      expect(await folderOf(folder).read(initialPath)).toEqual(PNG_1x1);

      const row = await Asset.find(USER, initial.id);
      expect(row?.workspace_path).toBe(initialPath);
      expect(row?.content_type).toBe("image/png");
    });

    it("generates thumbnails after releasing the project folder lock", async () => {
      const { project } = await projectWithFolder(USER, "Canvas");
      const initial = await saveProjectAsset({
        projectId: project.id,
        userId: USER,
        name: "thumb-check",
        contentType: "image/png",
        bytes: PNG_1x1
      });

      let acquiredLockInsideThumbnail = false;
      mocks.onThumbnail = async (userId) => {
        // If `storeAssetThumbnail` ran while the folder lock was still held,
        // acquiring the same folder lock here would deadlock.
        await withProjectFolderLock(userId, project.id, async () => {
          acquiredLockInsideThumbnail = true;
        });
      };

      const caller = createCaller(makeCtx());
      await caller.assets.update({
        id: initial.id,
        data: Buffer.from(PNG_1x1).toString("base64"),
        data_encoding: "base64",
        expected_updated_at: initial.updated_at
      });

      expect(acquiredLockInsideThumbnail).toBe(true);
    });

    it("serializes two concurrent legacy (non-folder) updates with the same expected_updated_at", async () => {
      const { project } = await projectWithFolder(USER, "Legacy");
      const legacy = await Asset.create<Asset>({
        user_id: USER,
        project_id: project.id,
        parent_id: null,
        name: "legacy.json",
        content_type: "application/json",
        size: 2
      });
      await mocks.adapter!.store(
        getAssetStorageKey(USER, legacy.id, "application/json"),
        encoder.encode("{}"),
        "application/json"
      );
      const expectedUpdatedAt = legacy.updated_at;
      const payloadA = '{"writer":"a"}';
      const payloadB = '{"writer":"b"}';

      barrierFirstTwoLoads(legacy.id);
      const caller = createCaller(makeCtx());

      const outcomes = await Promise.allSettled([
        caller.assets.update({
          id: legacy.id,
          data: payloadA,
          expected_updated_at: expectedUpdatedAt
        }),
        caller.assets.update({
          id: legacy.id,
          data: payloadB,
          expected_updated_at: expectedUpdatedAt
        })
      ]);

      const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
      const rejected = outcomes.filter((o) => o.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const legacyConflict = (rejected[0] as PromiseRejectedResult | undefined)
        ?.reason;
      expect(legacyConflict).toBeInstanceOf(TRPCError);
      if (legacyConflict instanceof TRPCError) {
        expect(legacyConflict.code).toBe("CONFLICT");
      }

      const persisted = await Asset.find(USER, legacy.id);
      expect(persisted?.updated_at).not.toBe(expectedUpdatedAt);
      const storedKey = getAssetStorageKey(USER, legacy.id, "application/json");
      const storedBytes = await mocks.adapter!.retrieve(
        mocks.adapter!.uriForKey(storedKey)
      );
      expect(storedBytes).not.toBeNull();
      const storedText = new TextDecoder().decode(storedBytes!);
      expect([payloadA, payloadB]).toContain(storedText);
      expect(persisted?.size).toBe(storedBytes!.byteLength);
    });
  }
);
