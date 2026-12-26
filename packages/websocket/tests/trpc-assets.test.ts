import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";

// Mock @nodetool-ai/models — router orchestrates Asset static + instance methods.
vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    executeRawQuery: vi.fn(async () => ({ rows: [] })),
    TextDocumentVersion: {
      ...actual.TextDocumentVersion,
      deleteForAsset: vi.fn(async () => undefined)
    },
    Asset: {
      ...actual.Asset,
      find: vi.fn(),
      paginate: vi.fn(),
      searchAssetsGlobal: vi.fn(),
      getChildren: vi.fn(),
      validateParent: vi.fn().mockResolvedValue(null),
      // Statics are non-enumerable, so the spread above does not carry them.
      systemEntityRefusal: actual.Asset.systemEntityRefusal
    }
  };
});

// Mock @nodetool-ai/config — `buildAssetUrl` is used by toAssetResponse.
vi.mock("@nodetool-ai/config", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/config")>();
  return {
    ...actual,
    buildAssetUrl: vi.fn((filename: string) => `/api/storage/${filename}`)
  };
});

// Keep router orchestration at the storage boundary, including safe-root writes.
vi.mock("@nodetool-ai/asset-services/thumbnail", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/asset-services/thumbnail")>();
  return {
    ...actual,
    storeAssetThumbnail: vi.fn().mockResolvedValue(undefined)
  };
});

vi.mock("@nodetool-ai/search-services", () => ({
  searchAssets: vi.fn()
}));

import { Asset, Project } from "@nodetool-ai/models";
import { searchAssets } from "@nodetool-ai/search-services";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { storeAssetThumbnail } from "@nodetool-ai/asset-services/thumbnail";

const createCaller = createCallerFactory(appRouter);

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: "user-1",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never, storage: {} } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

function makeAsset(opts: {
  id?: string;
  user_id?: string;
  parent_id?: string | null;
  name?: string;
  content_type?: string;
  size?: number | null;
  metadata?: Record<string, unknown> | null;
  workflow_id?: string | null;
  node_id?: string | null;
  job_id?: string | null;
  project_id?: string;
  created_at?: string;
  updated_at?: string;
  duration?: number | null;
}) {
  return {
    id: opts.id ?? "a1",
    user_id: opts.user_id ?? "user-1",
    parent_id: opts.parent_id ?? "user-1",
    name: opts.name ?? "asset.png",
    content_type: opts.content_type ?? "image/png",
    size: opts.size ?? 1024,
    metadata: opts.metadata ?? null,
    workflow_id: opts.workflow_id ?? null,
    node_id: opts.node_id ?? null,
    job_id: opts.job_id ?? null,
    project_id: opts.project_id,
    created_at: opts.created_at ?? "2026-04-17T00:00:00Z",
    updated_at: opts.updated_at ?? "2026-04-17T00:00:00Z",
    duration: opts.duration ?? null,
    get hasThumbnail() {
      return (
        (opts.content_type ?? "image/png").startsWith("image/") ||
        (opts.content_type ?? "image/png").startsWith("video/")
      );
    },
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

describe("assets router", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── list ────────────────────────────────────────────────────────
  describe("list", () => {
    it("defaults to home folder when no filters are given", async () => {
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([[], ""]);

      const caller = createCaller(makeCtx());
      await caller.assets.list({});
      expect(Asset.paginate).toHaveBeenCalledWith("user-1", {
        parentId: "user-1",
        contentType: undefined,
        workflowId: undefined,
        nodeId: undefined,
        jobId: undefined,
        limit: 10000
      });
    });

    it("does not apply the home-folder default when parent_id is provided", async () => {
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([[], ""]);

      const caller = createCaller(makeCtx());
      await caller.assets.list({ parent_id: "folder-1" });
      expect(Asset.paginate).toHaveBeenCalledWith("user-1", {
        parentId: "folder-1",
        contentType: undefined,
        workflowId: undefined,
        nodeId: undefined,
        jobId: undefined,
        limit: 10000
      });
    });

    it("forwards the loose project scope to asset pagination", async () => {
      // A project lists by directory (tests/project-directories.test.ts).
      // Loose assets keep their folder rows.
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([[], ""]);

      const caller = createCaller(makeCtx());
      await caller.assets.list({ project_id: "default" });

      expect(Asset.paginate).toHaveBeenCalledWith("user-1", {
        parentId: undefined,
        projectId: "default",
        contentType: undefined,
        workflowId: undefined,
        nodeId: undefined,
        jobId: undefined,
        timelineId: undefined,
        limit: 10000
      });
    });

    it("skips the home-folder default when a non-parent filter is active", async () => {
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([[], ""]);

      const caller = createCaller(makeCtx());
      await caller.assets.list({ content_type: "image/png" });
      expect(Asset.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ parentId: undefined, contentType: "image/png" })
      );
    });

    it("filters by timeline_id without forcing the home folder", async () => {
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([[], ""]);

      const caller = createCaller(makeCtx());
      await caller.assets.list({ timeline_id: "seq-1" });
      expect(Asset.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ parentId: undefined, timelineId: "seq-1" })
      );
    });

    it("maps assets through toAssetResponse with get_url + thumb_url", async () => {
      const a = makeAsset({
        id: "img-1",
        content_type: "image/png",
        updated_at: "2026-04-17T00:00:00Z"
      });
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [a],
        "next-cursor"
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.list({ parent_id: "folder" });
      expect(result.assets).toHaveLength(1);
      expect(result.assets[0]?.get_url).toMatch(/^\/api\/storage\//);
      expect(result.assets[0]?.thumb_url).toMatch(/^\/api\/storage\//);
      expect(result.next).toBe("next-cursor");
    });

    it("SVG assets have a get_url and no raster thumb_url", async () => {
      const svg = makeAsset({
        id: "svg-1",
        name: "logo.svg",
        content_type: "image/svg+xml"
      });
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [svg],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.list({ parent_id: "folder" });
      expect(result.assets[0]?.get_url).toMatch(/^\/api\/storage\//);
      expect(result.assets[0]?.get_url).toMatch(/\.svg/);
      expect(result.assets[0]?.thumb_url).toBeNull();
    });

    it("folder assets have null get_url", async () => {
      const folder = makeAsset({
        id: "f1",
        content_type: "folder",
        name: "My Folder"
      });
      (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [folder],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.list({ parent_id: "p1" });
      expect(result.assets[0]?.get_url).toBeNull();
      expect(result.assets[0]?.thumb_url).toBeNull();
      expect(result.next).toBeNull();
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.assets.list({})).rejects.toMatchObject({
        code: "UNAUTHORIZED"
      });
    });
  });

  // ── get ─────────────────────────────────────────────────────────
  describe("get", () => {
    it("returns the asset when the user owns it", async () => {
      const a = makeAsset({ id: "a1", updated_at: "2026-05-01T10:00:00Z" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(a);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.get({ id: "a1" });
      expect(result.id).toBe("a1");
      // The 3D editor compares it to notice a write from elsewhere.
      expect(result.updated_at).toBe("2026-05-01T10:00:00Z");
    });

    it("returns the synthetic 'Home' folder when id === userId", async () => {
      const caller = createCaller(makeCtx());
      const result = await caller.assets.get({ id: "user-1" });
      expect(result).toMatchObject({
        id: "user-1",
        user_id: "user-1",
        parent_id: "",
        name: "Home",
        content_type: "folder"
      });
      expect(Asset.find).not.toHaveBeenCalled();
    });

    it("throws NOT_FOUND when the asset does not exist", async () => {
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.get({ id: "missing" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  // ── update ──────────────────────────────────────────────────────
  describe("update", () => {
    it("updates basic fields (name, parent_id, metadata)", async () => {
      const a = makeAsset({ id: "a1", name: "old", parent_id: "p1" });
      const p2 = makeAsset({
        id: "p2",
        content_type: "folder",
        parent_id: "user-1"
      });
      (Asset.find as ReturnType<typeof vi.fn>).mockImplementation(
        (_userId: string, id: string) =>
          Promise.resolve(id === "p2" ? p2 : a)
      );

      const caller = createCaller(makeCtx());
      const result = await caller.assets.update({
        id: "a1",
        name: "new",
        parent_id: "p2",
        metadata: { k: "v" }
      });
      expect(a.name).toBe("new");
      expect(a.parent_id).toBe("p2");
      expect(a.metadata).toEqual({ k: "v" });
      expect(a.save).toHaveBeenCalled();
      expect(result.name).toBe("new");
    });

    it("writes base64 data to storage when provided", async () => {
      const a = makeAsset({ id: "a1" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(a);
      const store = vi
        .spyOn(getAssetAdapter(), "store")
        .mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      await caller.assets.update({
        id: "a1",
        data: Buffer.from("hello").toString("base64"),
        data_encoding: "base64"
      });
      const bytes = new Uint8Array(Buffer.from("hello"));
      // The bytes and the row are written under the project folder lock,
      // and the thumbnail is made from the same bytes after it.
      expect(store).toHaveBeenCalledTimes(1);
      expect(store).toHaveBeenCalledWith("user-1/a1.png", bytes, "image/png");
      expect(storeAssetThumbnail).toHaveBeenCalledTimes(1);
      expect(storeAssetThumbnail).toHaveBeenCalledWith(
        "user-1", "a1", "image/png", { bytes }
      );
      const storeOrder = store.mock.invocationCallOrder[0];
      const saveOrder = a.save.mock.invocationCallOrder[0];
      const thumbnailOrder = vi.mocked(storeAssetThumbnail).mock
        .invocationCallOrder[0];
      expect(storeOrder).toBeLessThan(saveOrder);
      expect(saveOrder).toBeLessThan(thumbnailOrder);
      expect(a.size).toBe(5);
    });

    it("advances updated_at when new bytes are written", async () => {
      const a = makeAsset({ id: "a1", updated_at: "2026-04-17T00:00:00.000Z" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(a);
      vi.spyOn(getAssetAdapter(), "store").mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.update({
        id: "a1",
        data: "# Notes\n",
        expected_updated_at: "2026-04-17T00:00:00.000Z"
      });
      expect(Date.parse(a.updated_at)).toBeGreaterThan(
        Date.parse("2026-04-17T00:00:00.000Z")
      );
      expect(result.updated_at).toBe(a.updated_at);
    });

    it("refuses a write whose expected_updated_at is stale", async () => {
      const a = makeAsset({ id: "a1", updated_at: "2026-04-18T00:00:00.000Z" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(a);
      const store = vi
        .spyOn(getAssetAdapter(), "store")
        .mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.update({
          id: "a1",
          data: "# Notes\n",
          expected_updated_at: "2026-04-17T00:00:00.000Z"
        })
      ).rejects.toThrow(/modified since last read/);
      expect(store).not.toHaveBeenCalled();
      expect(a.save).not.toHaveBeenCalled();
    });

    it("throws NOT_FOUND when the asset does not exist", async () => {
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.update({ id: "missing", name: "x" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  // ── delete ──────────────────────────────────────────────────────
  describe("delete", () => {
    it("deletes a non-folder asset and returns its id", async () => {
      const a = makeAsset({ id: "a1", content_type: "image/png" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(a);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.delete({ id: "a1" });
      expect(a.delete).toHaveBeenCalled();
      expect(result.deleted_asset_ids).toEqual(["a1"]);
    });

    it("recursively deletes folders and returns all ids", async () => {
      const folder = makeAsset({ id: "folder", content_type: "folder" });
      const child1 = makeAsset({ id: "c1", content_type: "image/png" });
      const child2Folder = makeAsset({ id: "c2", content_type: "folder" });
      const grandchild = makeAsset({ id: "gc", content_type: "image/png" });

      // Find returns the correct asset for each lookup. Each file's row is
      // read again before it is deleted.
      const rows = new Map(
        [folder, child1, child2Folder, grandchild].map((row) => [row.id, row])
      );
      (Asset.find as ReturnType<typeof vi.fn>).mockImplementation(
        (_userId: string, id: string) => Promise.resolve(rows.get(id) ?? null)
      );
      // getChildren returns the right batch for each parent.
      (Asset.getChildren as ReturnType<typeof vi.fn>).mockImplementation(
        (_userId: string, parentId: string) => {
          if (parentId === "folder") return Promise.resolve([child1, child2Folder]);
          if (parentId === "c2") return Promise.resolve([grandchild]);
          return Promise.resolve([]);
        }
      );

      const caller = createCaller(makeCtx());
      const result = await caller.assets.delete({ id: "folder" });
      expect(result.deleted_asset_ids).toEqual(["c1", "gc", "c2", "folder"]);
      expect(child1.delete).toHaveBeenCalled();
      expect(grandchild.delete).toHaveBeenCalled();
      expect(child2Folder.delete).toHaveBeenCalled();
      expect(folder.delete).toHaveBeenCalled();
    });

    it("throws NOT_FOUND when the asset does not exist", async () => {
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.delete({ id: "missing" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  // ── recursive ───────────────────────────────────────────────────
  // The walk reads every row in scope with one `Asset.paginate` and builds
  // the tree from `parent_id` in memory.
  const scopeRows = (rows: unknown[]) =>
    (Asset.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([rows, ""]);

  describe("recursive", () => {
    it("returns a flat list of all descendants", async () => {
      const child1 = makeAsset({ id: "c1", parent_id: "root", content_type: "image/png" });
      const folder = makeAsset({ id: "f1", parent_id: "root", content_type: "folder" });
      const grandchild = makeAsset({ id: "gc", parent_id: "f1", content_type: "image/png" });
      const elsewhere = makeAsset({ id: "x", parent_id: "other", content_type: "image/png" });
      scopeRows([child1, folder, grandchild, elsewhere]);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.recursive({ id: "root" });
      expect(result.assets.map((a) => a.id)).toEqual(["c1", "f1", "gc"]);
      expect(Asset.paginate).toHaveBeenCalledTimes(1);
      expect(Asset.getChildren).not.toHaveBeenCalled();
    });

    it("walks only descendants from the requested loose scope", async () => {
      const childA = makeAsset({ id: "a", parent_id: "root", project_id: "default" });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeAsset({ id: "root", content_type: "folder", project_id: "default" })
      );
      scopeRows([childA]);

      const caller = createCaller(makeCtx());
      const result = await caller.assets.recursive({
        id: "root",
        project_id: "default"
      });

      expect(result.assets.map((a) => a.id)).toEqual(["a"]);
      expect(Asset.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ projectId: "default" })
      );
    });

    it("does not descend into a folder of another project", async () => {
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeAsset({ id: "root", content_type: "folder", project_id: "default" })
      );
      scopeRows([
        makeAsset({ id: "f", parent_id: "root", content_type: "folder", project_id: "p9" }),
        makeAsset({ id: "inside", parent_id: "f", project_id: "default" })
      ]);
      const caller = createCaller(makeCtx());
      const result = await caller.assets.recursive({ id: "root", project_id: "default" });
      expect(result.assets.map((a) => a.id)).toEqual(["f"]);
    });
  });

  describe("recursive pages", () => {
    const tree = () => {
      const folder = makeAsset({
        id: "f1",
        parent_id: "root",
        content_type: "folder",
        created_at: "2026-01-01T00:00:00Z"
      });
      const files = [1, 2, 3, 4, 5].map((n) =>
        makeAsset({
          id: `a${n}`,
          parent_id: n >= 4 ? "f1" : "root",
          created_at: `2026-01-0${n}T00:00:00Z`
        })
      );
      scopeRows([files[0], folder, files[1], files[2], files[3], files[4]]);
    };

    it("walks the tree in pages, newest files first, folders on page one", async () => {
      tree();
      const caller = createCaller(makeCtx());
      const first = await caller.assets.recursive({ id: "root", page_size: 2 });
      expect(first.assets.map((a) => a.id)).toEqual(["f1", "a5", "a4"]);
      expect(first.next).toEqual(expect.any(String));

      const second = await caller.assets.recursive({
        id: "root",
        page_size: 2,
        cursor: first.next!
      });
      expect(second.assets.map((a) => a.id)).toEqual(["a3", "a2"]);

      const last = await caller.assets.recursive({
        id: "root",
        page_size: 2,
        cursor: second.next!
      });
      expect(last.assets.map((a) => a.id)).toEqual(["a1"]);
      expect(last.next).toBeNull();
    });

    it("returns the whole tree with no next when page_size is omitted", async () => {
      tree();
      const caller = createCaller(makeCtx());
      const result = await caller.assets.recursive({ id: "root" });
      expect(result.assets).toHaveLength(6);
      expect(result.next).toBeUndefined();
    });

    it("refuses a cursor it did not issue", async () => {
      tree();
      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.recursive({ id: "root", page_size: 2, cursor: "nope" })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("walks every Asset.paginate page and does not truncate past 10,000 root assets", async () => {
      const total = 10_001;
      const firstBatch = Array.from({ length: 10_000 }, (_, i) =>
        makeAsset({
          id: `asset-${String(i).padStart(5, "0")}`,
          parent_id: "root",
          created_at: `2026-01-01T00:00:00.${String(i % 1000).padStart(3, "0")}Z`
        })
      );
      const secondBatch = [
        makeAsset({
          id: "asset-10000",
          parent_id: "root",
          created_at: "2025-12-31T23:59:59.000Z"
        })
      ];
      (Asset.paginate as ReturnType<typeof vi.fn>).mockImplementation(
        async (_userId: string, opts?: { startKey?: string }) => {
          if (!opts?.startKey) return [firstBatch, "cursor-page-2"];
          if (opts.startKey === "cursor-page-2") return [secondBatch, ""];
          return [[], ""];
        }
      );

      const caller = createCaller(makeCtx());
      const collected: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await caller.assets.recursive({
          id: "root",
          page_size: 5_000,
          cursor
        });
        collected.push(...page.assets.map((asset) => asset.id));
        if (!page.next) break;
        cursor = page.next;
      }

      expect(collected).toHaveLength(total);
      expect(new Set(collected).size).toBe(total);
      expect(collected).toContain("asset-10000");
    });
  });

  describe("listFolderAssets pagination", () => {
    it("walks all Asset.paginate pages for folders and nested subfolders", async () => {
      const rootFolder = makeAsset({ id: "dir-root", content_type: "folder" });
      const subFolder = makeAsset({
        id: "dir-sub",
        parent_id: "dir-root",
        content_type: "folder"
      });
      const f1 = makeAsset({ id: "f1", name: "charlie.png", parent_id: "dir-root" });
      const f2 = makeAsset({ id: "f2", name: "alpha.png", parent_id: "dir-root" });
      const f3 = makeAsset({ id: "f3", name: "bravo.png", parent_id: "dir-sub" });
      const f4 = makeAsset({ id: "f4", name: "delta.png", parent_id: "dir-sub" });

      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(rootFolder);
      (Asset.paginate as ReturnType<typeof vi.fn>).mockImplementation(
        async (_userId: string, opts?: { parentId?: string; startKey?: string }) => {
          if (opts?.parentId === "dir-root") {
            if (!opts.startKey) return [[f1], "root-p2"];
            if (opts.startKey === "root-p2") return [[f2, subFolder], ""];
          }
          if (opts?.parentId === "dir-sub") {
            if (!opts.startKey) return [[f3], "sub-p2"];
            if (opts.startKey === "sub-p2") return [[f4], ""];
          }
          return [[], ""];
        }
      );

      const ifaces = serverModelInterfaces();
      const listed = await ifaces.listFolderAssets!({
        userId: "user-1",
        folderId: "dir-root"
      });
      expect(listed).toEqual([
        { id: "f2", content_type: "image/png", name: "alpha.png" },
        { id: "f3", content_type: "image/png", name: "bravo.png" },
        { id: "f1", content_type: "image/png", name: "charlie.png" },
        { id: "f4", content_type: "image/png", name: "delta.png" }
      ]);
    });
  });

  // ── search ──────────────────────────────────────────────────────
  describe("search", () => {
    const searchMock = () => searchAssets as ReturnType<typeof vi.fn>;
    const found = (
      assets: ReturnType<typeof makeAsset>[],
      extra: { total?: number; nextCursor?: string | null; paths?: Record<string, string> } = {}
    ) => ({
      assets,
      folderPaths: new Map(Object.entries(extra.paths ?? {})),
      hits: new Map(),
      nextCursor: extra.nextCursor ?? null,
      total: extra.total ?? assets.length
    });

    it("searches the library index and returns folder paths and the full total", async () => {
      const a1 = makeAsset({ id: "a1", name: "Vacation.png" });
      const a3 = makeAsset({ id: "a3", name: "HOLIDAY vacation.jpg" });
      searchMock().mockResolvedValue(
        found([a1, a3], { total: 7, nextCursor: "2", paths: { a1: "Home / Trips" } })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.assets.search({ query: "vacation" });

      expect(searchAssets).toHaveBeenCalledWith("user-1", "vacation", { limit: 200 });
      expect(result.assets.map((a) => [a.id, a.folder_path])).toEqual([
        ["a1", "Home / Trips"],
        ["a3", null]
      ]);
      // The total counts every match, not the page.
      expect(result.total_count).toBe(7);
      expect(result.next_cursor).toBe("2");
      expect(result.is_global_search).toBe(true);
    });

    it("forwards content_type, page_size, cursor, project, workflow and kind", async () => {
      searchMock().mockResolvedValue(found([]));

      const caller = createCaller(makeCtx());
      const result = await caller.assets.search({
        query: "cat",
        content_type: "image",
        page_size: 24,
        cursor: "24",
        project_id: "project-a",
        workflow_id: "wf-1",
        kind: "entity"
      });

      expect(searchAssets).toHaveBeenCalledWith("user-1", "cat", {
        contentType: "image",
        limit: 24,
        cursor: "24",
        projectId: "project-a",
        workflowId: "wf-1",
        kinds: ["entity"]
      });
      expect(result.is_global_search).toBe(false);
    });

    it("rejects an invalid kind at the tRPC input boundary", async () => {
      const caller = createCaller(makeCtx());
      await expect(
        caller.assets.search({
          query: "",
          kind: "not-a-valid-kind" as never
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(searchAssets).not.toHaveBeenCalled();
    });

    it("claims loose rows for Personal before a search scoped to Personal", async () => {
      searchMock().mockResolvedValue(found([]));
      const order: string[] = [];
      const migrate = vi
        .spyOn(Project, "preparePersonal")
        .mockImplementation(async () => {
          order.push("migrate");
          return {} as Awaited<ReturnType<typeof Project.preparePersonal>>;
        });
      searchMock().mockImplementation(async () => {
        order.push("search");
        return found([]);
      });

      const caller = createCaller(makeCtx());
      await caller.assets.search({ query: "", project_id: "personal:user-1" });
      expect(order).toEqual(["migrate", "search"]);

      migrate.mockClear();
      await caller.assets.search({ query: "", project_id: "project-a" });
      expect(migrate).not.toHaveBeenCalled();
      migrate.mockRestore();
    });

    it("forwards the filters and returns what matched", async () => {
      const a1 = makeAsset({ id: "a1", name: "render.png" });
      searchMock().mockResolvedValue({
        ...found([a1]),
        hits: new Map([["a1", { matches: [{ field: "prompt", snippet: "a red fox", locator: null }] }]])
      });

      const caller = createCaller(makeCtx());
      const result = await caller.assets.search({
        query: "fox",
        favorite: true,
        tags: ["hero"],
        model: "flux-dev",
        created_after: "2026-01-01",
        created_before: "2026-02-01"
      });

      expect(searchAssets).toHaveBeenCalledWith("user-1", "fox", {
        limit: 200,
        filter: {
          favorite: true,
          tags: ["hero"],
          model: "flux-dev",
          createdAfter: "2026-01-01",
          createdBefore: "2026-02-01"
        }
      });
      expect(result.assets[0]!.match).toEqual({ field: "prompt", snippet: "a red fox", locator: null });
    });
  });

  // ── update: tags ────────────────────────────────────────────────
  describe("update tags", () => {
    it("normalizes tags into metadata.tags and keeps other metadata", async () => {
      const asset = makeAsset({ id: "a1", metadata: { prompt: "a fox" } });
      (Asset.find as ReturnType<typeof vi.fn>).mockResolvedValue(asset);

      const caller = createCaller(makeCtx());
      await caller.assets.update({ id: "a1", tags: [" Hero ", "hero", "Night", ""] });

      expect(asset.metadata).toEqual({ prompt: "a fox", tags: ["hero", "night"] });
      expect(asset.save).toHaveBeenCalled();
    });
  });
});
