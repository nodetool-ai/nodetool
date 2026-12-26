import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { shortResourceId } from "@nodetool-ai/protocol";
import { ModelObserver } from "../src/base-model.js";
import { initTestDb } from "../src/db.js";
import { Asset } from "../src/asset.js";

function setup() {
  initTestDb();
}

describe("Asset.find", () => {
  beforeEach(setup);
  afterEach(() => ModelObserver.clear());

  it("returns asset when user matches", async () => {
    const asset = await Asset.create<Asset>({
      user_id: "u1",
      name: "test.jpg",
      content_type: "image/jpeg"
    });

    const found = await Asset.find("u1", asset.id);
    expect(found).not.toBeNull();
    expect(found!.id).toBe(asset.id);
    expect(found!.name).toBe("test.jpg");
  });

  it("returns null when user does not match", async () => {
    const asset = await Asset.create<Asset>({
      user_id: "u1",
      name: "test.jpg",
      content_type: "image/jpeg"
    });

    const found = await Asset.find("u2", asset.id);
    expect(found).toBeNull();
  });

  it("returns null for nonexistent asset id", async () => {
    const found = await Asset.find("u1", "nonexistent-id");
    expect(found).toBeNull();
  });

  it("allows only one writer to replace the same metadata snapshot", async () => {
    const asset = await Asset.create<Asset>({
      user_id: "u1",
      name: "reference.png",
      content_type: "image/png",
      metadata: {}
    });
    const first = await Asset.find("u1", asset.id);
    const second = await Asset.find("u1", asset.id);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    first!.metadata = { nodetool_entity: { name: "First" } };
    second!.metadata = { nodetool_entity: { name: "Second" } };

    await expect(first!.saveIfMetadataMatches({})).resolves.toBe(true);
    await expect(second!.saveIfMetadataMatches({})).resolves.toBe(false);
    await expect(Asset.find("u1", asset.id)).resolves.toMatchObject({
      metadata: { nodetool_entity: { name: "First" } }
    });
  });
});

describe("Asset.paginate – additional filters", () => {
  beforeEach(setup);
  afterEach(() => ModelObserver.clear());

  it("loads every generation member beyond a page with tied timestamps, scoped to user, workflow, node and job", async () => {
    const expected: string[] = [];
    const common = { user_id: "u1", workflow_id: "wf1", node_id: "n1", job_id: "j1", created_at: "2026-01-01T00:00:00.000Z" };
    for (let index = 0; index < 54; index++) {
      const row = await Asset.create<Asset>({ ...common, name: String(index) });
      expected.push(row.id);
    }
    for (const overrides of [{ user_id: "u2" }, { workflow_id: "wf2" }, { node_id: "n2" }, { job_id: "j2" }]) {
      await Asset.create<Asset>({ ...common, ...overrides, name: "excluded" });
    }
    const rows = await Asset.listByJobNode("u1", "wf1", "n1", "j1");
    expect(rows.map((row) => row.id).sort()).toEqual(expected.sort());
  });

  it("filters by workflowId", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "a.txt",
      content_type: "text/plain",
      workflow_id: "wf1"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "b.txt",
      content_type: "text/plain",
      workflow_id: "wf2"
    });

    const [results] = await Asset.paginate("u1", { workflowId: "wf1" });
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("a.txt");
  });

  it("filters identical asset names by project", async () => {
    const projectA = await Asset.create<Asset>({
      user_id: "u1",
      name: "same-name.png",
      content_type: "image/png",
      project_id: "project-a"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "same-name.png",
      content_type: "image/png",
      project_id: "project-b"
    });

    const [results] = await Asset.paginate("u1", {
      projectId: "project-a"
    });
    expect(results.map((asset) => asset.id)).toEqual([projectA.id]);
  });

  it("filters by nodeId", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "a.txt",
      content_type: "text/plain",
      node_id: "n1"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "b.txt",
      content_type: "text/plain",
      node_id: "n2"
    });

    const [results] = await Asset.paginate("u1", { nodeId: "n1" });
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("a.txt");
  });

  it("filters by jobId", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "a.txt",
      content_type: "text/plain",
      job_id: "j1"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "b.txt",
      content_type: "text/plain",
      job_id: "j2"
    });

    const [results] = await Asset.paginate("u1", { jobId: "j1" });
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("a.txt");
  });

  it("supports filtering root assets with parentId=null", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "root.txt",
      content_type: "text/plain",
      parent_id: null
    });
    const folder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Folder",
      content_type: "folder",
      parent_id: "u1"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "nested.txt",
      content_type: "text/plain",
      parent_id: folder.id
    });

    const [results] = await Asset.paginate("u1", { parentId: null });
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("root.txt");
  });

  it("returns a cursor when paginated results exceed the limit", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "a.txt",
      content_type: "text/plain"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "b.txt",
      content_type: "text/plain"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "c.txt",
      content_type: "text/plain"
    });

    const [results, cursor] = await Asset.paginate("u1", { limit: 2 });
    expect(results).toHaveLength(2);
    expect(cursor).toBeTruthy();
  });

  it("returns an empty page and empty cursor when limit is zero", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "a.txt",
      content_type: "text/plain"
    });

    const [results, cursor] = await Asset.paginate("u1", { limit: 0 });
    expect(results).toEqual([]);
    expect(cursor).toBe("");
  });
});

describe("Asset.searchAssetsGlobal", () => {
  beforeEach(setup);
  afterEach(() => ModelObserver.clear());

  it("searches by name substring", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "vacation-photo.jpg",
      content_type: "image/jpeg"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "work-doc.pdf",
      content_type: "application/pdf"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "photo-album.zip",
      content_type: "application/zip"
    });

    const [results, , paths] = await Asset.searchAssetsGlobal("u1", "photo");
    expect(results).toHaveLength(2);
    const names = results.map((a) => a.name).sort();
    expect(names).toEqual(["photo-album.zip", "vacation-photo.jpg"]);
    expect(paths).toHaveLength(2);
  });

  it("filters by contentType", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "photo.jpg",
      content_type: "image/jpeg"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "photo.png",
      content_type: "image/png"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "photo-notes.txt",
      content_type: "text/plain"
    });

    const [results] = await Asset.searchAssetsGlobal("u1", "photo", {
      contentType: "image"
    });
    expect(results).toHaveLength(2);
  });

  it("filters identical search matches by project", async () => {
    const projectA = await Asset.create<Asset>({
      user_id: "u1",
      name: "same-name.png",
      content_type: "image/png",
      project_id: "project-a"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "same-name.png",
      content_type: "image/png",
      project_id: "project-b"
    });

    const [results] = await Asset.searchAssetsGlobal("u1", "same-name", {
      projectId: "project-a"
    });
    expect(results.map((asset) => asset.id)).toEqual([projectA.id]);
  });

  it("returns empty for no matches", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "doc.txt",
      content_type: "text/plain"
    });

    const [results] = await Asset.searchAssetsGlobal("u1", "nonexistent");
    expect(results).toHaveLength(0);
  });

  it("scoped to user", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "shared-file.txt",
      content_type: "text/plain"
    });
    await Asset.create<Asset>({
      user_id: "u2",
      name: "shared-file.txt",
      content_type: "text/plain"
    });

    const [results] = await Asset.searchAssetsGlobal("u1", "shared");
    expect(results).toHaveLength(1);
    expect(results[0].user_id).toBe("u1");
  });

  it("uses the Unknown fallback when a parent folder cannot be resolved", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "orphaned.txt",
      content_type: "text/plain",
      parent_id: "missing-folder"
    });

    const pathInfoSpy = vi
      .spyOn(Asset, "getAssetPathInfo")
      .mockResolvedValue({});
    const [, , paths] = await Asset.searchAssetsGlobal("u1", "orphaned");
    expect(paths).toEqual([
      {
        folder_name: "Unknown",
        folder_path: "Unknown",
        folder_id: "missing-folder"
      }
    ]);
    pathInfoSpy.mockRestore();
  });

  it("uses an empty fallback folder id when the asset has no parent", async () => {
    await Asset.create<Asset>({
      user_id: "u1",
      name: "root-level.txt",
      content_type: "text/plain",
      parent_id: null
    });

    const pathInfoSpy = vi
      .spyOn(Asset, "getAssetPathInfo")
      .mockResolvedValue({});
    const [, , paths] = await Asset.searchAssetsGlobal("u1", "root-level");
    expect(paths).toEqual([
      {
        folder_name: "Unknown",
        folder_path: "Unknown",
        folder_id: ""
      }
    ]);
    pathInfoSpy.mockRestore();
  });

  it("paginates matching assets that share the exact same created_at timestamp", async () => {
    const sharedTs = "2026-04-01T12:00:00.000Z";
    await Asset.create<Asset>({
      id: "same-ts-1",
      user_id: "u1",
      name: "equal-time-1.png",
      content_type: "image/png",
      created_at: sharedTs
    });
    await Asset.create<Asset>({
      id: "same-ts-2",
      user_id: "u1",
      name: "equal-time-2.png",
      content_type: "image/png",
      created_at: sharedTs
    });
    await Asset.create<Asset>({
      id: "same-ts-3",
      user_id: "u1",
      name: "equal-time-3.png",
      content_type: "image/png",
      created_at: sharedTs
    });

    const [page1, cursor1] = await Asset.searchAssetsGlobal("u1", "equal-time", {
      limit: 2
    });
    expect(page1.map((asset) => asset.id)).toEqual(["same-ts-3", "same-ts-2"]);
    expect(cursor1).toBe("same-ts-2");

    const [page2, cursor2] = await Asset.searchAssetsGlobal("u1", "equal-time", {
      limit: 2,
      cursor: cursor1
    });
    expect(page2.map((asset) => asset.id)).toEqual(["same-ts-1"]);
    expect(cursor2).toBe("");
  });

  it("matches literal underscore, percent, and backslash characters in name and contentType", async () => {
    const underscored = await Asset.create<Asset>({
      user_id: "u1",
      name: "my_photo.png",
      content_type: "image/x_custom"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "myXphoto.png",
      content_type: "image/xZcustom"
    });
    const percented = await Asset.create<Asset>({
      user_id: "u1",
      name: "sale_100%_off.png",
      content_type: "application/x%special"
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "sale_1000_off.png",
      content_type: "application/xANYspecial"
    });
    const backslashed = await Asset.create<Asset>({
      user_id: "u1",
      name: "dir\\file.txt",
      content_type: "text/plain"
    });

    const [underscoreMatches] = await Asset.searchAssetsGlobal("u1", "my_photo");
    expect(underscoreMatches.map((a) => a.id)).toEqual([underscored.id]);

    const [percentMatches] = await Asset.searchAssetsGlobal("u1", "100%");
    expect(percentMatches.map((a) => a.id)).toEqual([percented.id]);

    const [backslashMatches] = await Asset.searchAssetsGlobal("u1", "dir\\file");
    expect(backslashMatches.map((a) => a.id)).toEqual([backslashed.id]);

    const [searchTypeMatches] = await Asset.searchAssetsGlobal("u1", "photo", {
      contentType: "image/x_custom"
    });
    expect(searchTypeMatches.map((a) => a.id)).toEqual([underscored.id]);

    const [paginateUnderscore] = await Asset.paginate("u1", {
      contentType: "image/x_custom"
    });
    expect(paginateUnderscore.map((a) => a.id)).toEqual([underscored.id]);

    const [paginatePercent] = await Asset.paginate("u1", {
      contentType: "application/x%special"
    });
    expect(paginatePercent.map((a) => a.id)).toEqual([percented.id]);
  });
});

describe("Asset.getAssetPathInfo", () => {
  beforeEach(setup);
  afterEach(() => ModelObserver.clear());

  it("returns Home for root-level assets", async () => {
    const asset = await Asset.create<Asset>({
      user_id: "u1",
      name: "root-file.txt",
      content_type: "text/plain",
      parent_id: "u1"
    });

    const info = await Asset.getAssetPathInfo("u1", [asset.id]);
    expect(info[asset.id]).toEqual({
      folder_name: "Home",
      folder_path: "Home",
      folder_id: "u1"
    });
  });

  it("returns folder path for nested assets", async () => {
    const folder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Photos",
      content_type: "folder",
      parent_id: "u1"
    });
    const file = await Asset.create<Asset>({
      user_id: "u1",
      name: "sunset.jpg",
      content_type: "image/jpeg",
      parent_id: folder.id
    });

    const info = await Asset.getAssetPathInfo("u1", [file.id]);
    expect(info[file.id].folder_name).toBe("Photos");
    expect(info[file.id].folder_path).toBe("Home / Photos");
    expect(info[file.id].folder_id).toBe(folder.id);
  });

  it("returns empty object for empty input", async () => {
    const info = await Asset.getAssetPathInfo("u1", []);
    expect(info).toEqual({});
  });

  it("handles deeply nested folders", async () => {
    const f1 = await Asset.create<Asset>({
      user_id: "u1",
      name: "Level1",
      content_type: "folder",
      parent_id: "u1"
    });
    const f2 = await Asset.create<Asset>({
      user_id: "u1",
      name: "Level2",
      content_type: "folder",
      parent_id: f1.id
    });
    const file = await Asset.create<Asset>({
      user_id: "u1",
      name: "deep.txt",
      content_type: "text/plain",
      parent_id: f2.id
    });

    const info = await Asset.getAssetPathInfo("u1", [file.id]);
    expect(info[file.id].folder_path).toBe("Home / Level1 / Level2");
    expect(info[file.id].folder_name).toBe("Level2");
  });

  it("skips missing assets and falls back to Home when a parent folder is missing", async () => {
    const orphaned = await Asset.create<Asset>({
      user_id: "u1",
      name: "orphaned.txt",
      content_type: "text/plain",
      parent_id: "missing-folder"
    });

    const info = await Asset.getAssetPathInfo("u1", [
      orphaned.id,
      "nonexistent-id"
    ]);
    expect(info).not.toHaveProperty("nonexistent-id");
    expect(info[orphaned.id]).toEqual({
      folder_name: "Home",
      folder_path: "Home",
      folder_id: "u1"
    });
  });
});

describe("Asset.getAssetsRecursive", () => {
  beforeEach(setup);
  afterEach(() => ModelObserver.clear());

  it("returns empty assets for nonexistent folder", async () => {
    const result = await Asset.getAssetsRecursive("u1", "nonexistent");
    expect(result).toEqual({ assets: [] });
  });

  it("recursively fetches nested assets", async () => {
    const folder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Root Folder",
      content_type: "folder"
    });
    const subfolder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Sub Folder",
      content_type: "folder",
      parent_id: folder.id
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "file1.txt",
      content_type: "text/plain",
      parent_id: folder.id
    });
    await Asset.create<Asset>({
      user_id: "u1",
      name: "file2.txt",
      content_type: "text/plain",
      parent_id: subfolder.id
    });

    const result = await Asset.getAssetsRecursive("u1", folder.id);
    expect(result.assets).toHaveLength(1);
    const rootFolder = result.assets[0];
    expect(rootFolder.name).toBe("Root Folder");
    expect(Array.isArray(rootFolder.children)).toBe(true);
    const children = rootFolder.children as Record<string, unknown>[];
    expect(children).toHaveLength(2);

    const sub = children.find((c) => c.name === "Sub Folder");
    expect(sub).toBeDefined();
    expect(Array.isArray(sub!.children)).toBe(true);
    const subChildren = sub!.children as Record<string, unknown>[];
    expect(subChildren).toHaveLength(1);
    expect(subChildren[0].name).toBe("file2.txt");
  });

  it("walks every pagination page of folder children without truncating", async () => {
    const folder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Paged Root",
      content_type: "folder"
    });
    const sub = await Asset.create<Asset>({
      user_id: "u1",
      name: "Paged Sub",
      content_type: "folder",
      parent_id: folder.id
    });
    for (let i = 0; i < 3; i += 1) {
      await Asset.create<Asset>({
        user_id: "u1",
        name: `root-file-${i}.txt`,
        content_type: "text/plain",
        parent_id: folder.id
      });
      await Asset.create<Asset>({
        user_id: "u1",
        name: `sub-file-${i}.txt`,
        content_type: "text/plain",
        parent_id: sub.id
      });
    }

    const paginateSpy = vi.spyOn(Asset, "paginate");
    try {
      const result = await Asset.getAssetsRecursive("u1", folder.id, undefined, {
        pageSize: 2
      });
      const rootChildren = result.assets[0]!.children as Record<string, unknown>[];
      expect(rootChildren).toHaveLength(4);
      const subNode = rootChildren.find((c) => c.id === sub.id);
      expect(subNode).toBeDefined();
      expect((subNode!.children as Record<string, unknown>[]).map((c) => c.name).sort()).toEqual([
        "sub-file-0.txt",
        "sub-file-1.txt",
        "sub-file-2.txt"
      ]);
      expect(
        paginateSpy.mock.calls.some(([, opts]) => Boolean(opts?.startKey))
      ).toBe(true);
    } finally {
      paginateSpy.mockRestore();
    }
  });

  it("fetches children when invoked with a 12-character short folder id", async () => {
    const folder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Short ID Root",
      content_type: "folder"
    });
    const subfolder = await Asset.create<Asset>({
      user_id: "u1",
      name: "Nested Sub",
      content_type: "folder",
      parent_id: folder.id
    });
    const childFile = await Asset.create<Asset>({
      user_id: "u1",
      name: "child.txt",
      content_type: "text/plain",
      parent_id: folder.id
    });
    const deepFile = await Asset.create<Asset>({
      user_id: "u1",
      name: "deep.txt",
      content_type: "text/plain",
      parent_id: subfolder.id
    });

    const shortId = shortResourceId(folder.id);
    expect(shortId).toHaveLength(12);

    const result = await Asset.getAssetsRecursive("u1", shortId);
    expect(result.assets).toHaveLength(1);
    expect(result.assets[0]!.id).toBe(folder.id);
    const children = result.assets[0]!.children as Record<string, unknown>[];
    expect(children.map((c) => c.id).sort()).toEqual(
      [subfolder.id, childFile.id].sort()
    );
    const subNode = children.find((c) => c.id === subfolder.id);
    expect(subNode).toBeDefined();
    expect((subNode!.children as Record<string, unknown>[]).map((c) => c.id)).toEqual([
      deepFile.id
    ]);
  });
});


describe("Asset inferred row serialization", () => {
  it("keeps column values, clones metadata, and excludes extra model properties", () => {
    const metadata = { nested: { label: "original" } };
    const asset = new Asset({ user_id: "owner", name: "image.png", metadata, transient: true });
    const row = asset.toRow();
    expect(row.name).toBe("image.png");
    expect(row.content_type).toBe("application/octet-stream");
    expect(row.metadata).toEqual(metadata);
    expect(row.metadata).not.toBe(metadata);
    expect(row).not.toHaveProperty("transient");
    expect(row.created_at).toBe(asset.created_at);
  });
});
