/**
 * Runs `describeAssetBackendConformance` against both local and virtual/cloud
 * `WorkspaceAssetBackend` targets, plus dedicated unit tests for:
 * - `withAssetMediaHooks` (duration probe, thumbnail create/invalidate,
 *   `onBeforeDelete` ordering, `onVideoWritten`, replay short-circuit)
 * - cloud/virtual `AssetUnsupportedError` on `createExternal` / `collectLinked` /
 *   absolute-path `relink`
 * - `setAssetBackendResolver` / `resolveAssetBackend` / `clearAssetBackendResolver`
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  Asset,
  ImageDocument,
  LOOSE_PROJECT_ID,
  ModelObserver,
  Project,
  Script,
  Storyboard,
  TimelineSequence,
  Workflow,
  closeDb,
  createTimeOrderedUuid,
  documentRevisionDeltas,
  documentUndoEntries,
  getPortableDb,
  initTestDb
} from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  projectDirectoryId
} from "@nodetool-ai/protocol";
import {
  createLocalWorkspace,
  createWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type Workspace
} from "@nodetool-ai/runtime";
import {
  InMemoryStorageAdapter,
  assetObjectKey
} from "@nodetool-ai/storage";
import { ProjectAssetStorageAdapter } from "../src/project-asset-storage.js";
import { getAssetAdapter } from "../src/storage.js";
import { thumbnailKey } from "../src/thumbnail.js";
import {
  AssetUnsupportedError,
  WorkspaceAssetBackend,
  clearAssetBackendResolver,
  resolveAssetBackend,
  setAssetBackendResolver,
  withAssetMediaHooks,
  type AssetBackend
} from "../src/backend/index.js";
import {
  CONFORMANCE_JPG,
  CONFORMANCE_PNG,
  describeAssetBackendConformance,
  type AssetBackendConformanceHarness,
  type SavedDocumentReferenceKind
} from "./asset-backend-conformance.js";

vi.mock("../src/storage.js", () => ({ getAssetAdapter: vi.fn() }));

const USER = "user-owner";
const OTHER_USER = "user-other";
const PROJECT_A = "project-a";
const PROJECT_B = "project-b";

async function createWorkspaceHarness(
  mode: "local" | "virtual"
): Promise<AssetBackendConformanceHarness> {
  await closeDb().catch(() => undefined);
  initTestDb();

  const root = await mkdtemp(join(tmpdir(), `nodetool-asset-backend-${mode}-`));
  const externalDir = await mkdtemp(
    join(tmpdir(), `nodetool-asset-external-${mode}-`)
  );
  const rawStore = new InMemoryStorageAdapter();
  const assetStore = new ProjectAssetStorageAdapter(rawStore);
  vi.mocked(getAssetAdapter).mockReturnValue(assetStore);

  await Project.create({ id: PROJECT_A, user_id: USER, name: "Project A" });
  await Project.create({ id: PROJECT_B, user_id: USER, name: "Project B" });

  const workspaces = new Map<string, Workspace>();
  const getWorkspace = (projectId: string): Workspace => {
    let ws = workspaces.get(projectId);
    if (!ws) {
      ws =
        mode === "local"
          ? createLocalWorkspace(join(root, projectId))
          : createWorkspace(rawStore, {
              prefix: `workspaces/${USER}/${projectId}`
            });
      workspaces.set(projectId, ws);
    }
    return ws;
  };

  setProjectFolderResolver(
    async (projectId, userId): Promise<ProjectFolderResolution> => {
      const id =
        !projectId || projectId === LOOSE_PROJECT_ID
          ? `personal:${userId}`
          : projectId;
      if (userId !== USER && (id === PROJECT_A || id === PROJECT_B)) {
        return { ok: false, projectId: id, reason: "Project not found" };
      }
      return { ok: true, projectId: id, workspace: getWorkspace(id) };
    }
  );

  const backend = new WorkspaceAssetBackend({
    getAdapter: () => assetStore,
    allowExternalPaths: mode === "local"
  });

  return {
    backend,
    userId: USER,
    otherUserId: OTHER_USER,
    projectId: PROJECT_A,
    secondProjectId: PROJECT_B,
    isLocal: mode === "local",

    async listProjectFiles(projectId = PROJECT_A): Promise<string[]> {
      const ws = getWorkspace(projectId);
      const entries = await ws.list("", { recursive: true });
      return entries
        .filter((e) => !e.isDirectory)
        .map((e) => e.path)
        .sort();
    },

    async writeProjectFile(
      projectId: string,
      path: string,
      bytes: Uint8Array
    ): Promise<void> {
      const ws = getWorkspace(projectId);
      await ws.write(path, bytes);
    },

    async deleteProjectFile(projectId: string, path: string): Promise<void> {
      const ws = getWorkspace(projectId);
      await ws.delete(path);
    },

    async seedSavedDocumentReference(args: {
      kind: SavedDocumentReferenceKind;
      id: string;
      name: string;
      userId?: string;
      projectId?: string;
      assetId: string;
    }): Promise<void> {
      const owner = args.userId ?? USER;
      const project = args.projectId ?? PROJECT_A;
      switch (args.kind) {
        case "storyboard":
          await Storyboard.create({
            id: args.id,
            user_id: owner,
            project_id: project,
            name: args.name,
            document: JSON.stringify({
              shots: [{ keyframe: { uri: `asset://${args.assetId}.png` } }]
            })
          });
          break;
        case "timeline":
          await TimelineSequence.create({
            id: args.id,
            user_id: owner,
            project_id: project,
            name: args.name,
            document: JSON.stringify({
              tracks: [],
              clips: [{ id: "clip-1", asset_id: args.assetId }],
              markers: []
            })
          });
          break;
        case "sketch_thumbnail":
          await ImageDocument.create({
            id: args.id,
            user_id: owner,
            project_id: project,
            name: args.name,
            document: JSON.stringify({
              sketch: { width: 64, height: 64, layers: [] },
              layerBindings: []
            }),
            thumbnail_asset_id: args.assetId
          });
          break;
        case "workflow":
          await Workflow.create({
            id: args.id,
            user_id: owner,
            project_id: project,
            name: args.name,
            graph: {
              nodes: [{ id: "n1", data: { image: { asset_id: args.assetId } } }],
              edges: []
            }
          });
          break;
        case "script":
          await Script.create({
            id: args.id,
            user_id: owner,
            project_id: project,
            name: args.name,
            document: JSON.stringify({
              lines: [{ audio_asset_id: args.assetId }]
            })
          });
          break;
      }
    },

    async removeSavedDocumentReference(args: {
      kind: SavedDocumentReferenceKind;
      id: string;
    }): Promise<void> {
      switch (args.kind) {
        case "storyboard":
          await (await Storyboard.findById(args.id))?.delete();
          break;
        case "timeline":
          await (await TimelineSequence.findById(args.id))?.delete();
          break;
        case "sketch_thumbnail":
          await (await ImageDocument.findById(args.id))?.delete();
          break;
        case "workflow":
          await (await Workflow.get<Workflow>(args.id))?.delete();
          break;
        case "script":
          await (await Script.findById(args.id))?.delete();
          break;
      }
    },

    async seedSystemEntity(args: {
      id: string;
      name: string;
      userId?: string;
      projectId?: string;
    }): Promise<Asset> {
      return Asset.create<Asset>({
        id: args.id,
        user_id: args.userId ?? USER,
        project_id: args.projectId ?? PROJECT_A,
        parent_id: args.userId ?? USER,
        name: args.name,
        content_type: "image/png",
        metadata: {
          [ENTITY_METADATA_KEY]: {
            kind: "style",
            system: true,
            descriptor: "shipped preset"
          }
        }
      });
    },

    createExternalTempFile:
      mode === "local"
        ? async (fileName: string, bytes: Uint8Array): Promise<string> => {
            const target = join(externalDir, fileName);
            await writeFile(target, bytes);
            return target;
          }
        : undefined,

    async cleanup(): Promise<void> {
      ModelObserver.clear();
      setProjectFolderResolver(null);
      clearAssetBackendResolver();
      await closeDb().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
      await rm(externalDir, { recursive: true, force: true });
    }
  };
}

// ── Shared conformance suite on BOTH local and virtual/cloud workspaces ─────

describeAssetBackendConformance("WorkspaceAssetBackend (local)", () =>
  createWorkspaceHarness("local")
);

describeAssetBackendConformance("WorkspaceAssetBackend (virtual/cloud)", () =>
  createWorkspaceHarness("virtual")
);

// ── Cloud / virtual workspace AssetUnsupportedError isolation ───────────────

describe("WorkspaceAssetBackend cloud/virtual isolation", () => {
  let harness: AssetBackendConformanceHarness;

  beforeEach(async () => {
    harness = await createWorkspaceHarness("virtual");
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("refuses createExternal, collectLinked, and absolute-path relink with AssetUnsupportedError", async () => {
    await expect(
      harness.backend.createExternal({
        userId: harness.userId,
        projectId: harness.projectId,
        path: "/tmp/some-local-file.mp4"
      })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);

    await expect(
      harness.backend.collectLinked({
        userId: harness.userId,
        projectId: harness.projectId
      })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);

    const saved = await harness.backend.save({
      userId: harness.userId,
      projectId: harness.projectId,
      name: "clip",
      contentType: "image/png",
      source: { kind: "bytes", bytes: CONFORMANCE_PNG }
    });

    await expect(
      harness.backend.relink({
        userId: harness.userId,
        id: saved.id,
        path: "/tmp/other-local-file.png"
      })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);
  });
});

// ── withAssetMediaHooks (D2) ────────────────────────────────────────────────

describe("withAssetMediaHooks", () => {
  let root: string;
  let externalDir: string;
  let rawStore: InMemoryStorageAdapter;
  let assetStore: ProjectAssetStorageAdapter;
  let baseBackend: WorkspaceAssetBackend;

  beforeEach(async () => {
    await closeDb().catch(() => undefined);
    initTestDb();
    root = await mkdtemp(join(tmpdir(), "nodetool-media-hooks-"));
    externalDir = await mkdtemp(join(tmpdir(), "nodetool-media-hooks-ext-"));
    rawStore = new InMemoryStorageAdapter();
    assetStore = new ProjectAssetStorageAdapter(rawStore);
    vi.mocked(getAssetAdapter).mockReturnValue(assetStore);

    await Project.create({ id: PROJECT_A, user_id: USER, name: "Project A" });
    const workspaces = new Map<string, Workspace>();
    setProjectFolderResolver(async (projectId, userId) => {
      const id =
        !projectId || projectId === LOOSE_PROJECT_ID
          ? `personal:${userId}`
          : projectId;
      let ws = workspaces.get(id);
      if (!ws) {
        ws = createLocalWorkspace(join(root, id));
        workspaces.set(id, ws);
      }
      return { ok: true, projectId: id, workspace: ws };
    });

    baseBackend = new WorkspaceAssetBackend({
      getAdapter: () => assetStore,
      allowExternalPaths: true
    });
  });

  afterEach(async () => {
    ModelObserver.clear();
    setProjectFolderResolver(null);
    clearAssetBackendResolver();
    await closeDb().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    await rm(externalDir, { recursive: true, force: true });
  });

  it("probes timed-media duration before save, update(source), createExternal, and relink", async () => {
    const probeDuration = vi.fn(async () => 9.75);
    const cancelThumbnailRepair = vi.fn();
    const storeThumbnail = vi.fn(async () => undefined);
    const refreshThumbnail = vi.fn(async () => undefined);
    const onVideoWritten = vi.fn();

    const wrapped = withAssetMediaHooks(baseBackend, {
      probeDuration,
      cancelThumbnailRepair,
      storeThumbnail,
      refreshThumbnail,
      onVideoWritten
    });

    // 1. save video bytes -> probes duration, stores thumb, notifies onVideoWritten
    const videoBytes = Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]);
    const video = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "clip",
      contentType: "video/mp4",
      source: { kind: "bytes", bytes: videoBytes }
    });
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(video.duration).toBe(9.75);
    expect(cancelThumbnailRepair).toHaveBeenCalledWith(video.id);
    expect(storeThumbnail).toHaveBeenCalledTimes(1);
    expect(onVideoWritten).toHaveBeenCalledTimes(1);
    expect(onVideoWritten).toHaveBeenCalledWith(
      expect.objectContaining({ id: video.id })
    );

    // 2. save with explicit duration skips probe
    const audio = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "voice",
      contentType: "audio/wav",
      duration: 3.5,
      source: { kind: "bytes", bytes: Uint8Array.from([1, 2, 3, 4]) }
    });
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(audio.duration).toBe(3.5);
    // Audio does not trigger onVideoWritten
    expect(onVideoWritten).toHaveBeenCalledTimes(1);

    // 3. metadata-only update skips probe, thumb refresh, and onVideoWritten
    await wrapped.update({
      userId: USER,
      id: video.id,
      favorite: true
    });
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(refreshThumbnail).toHaveBeenCalledTimes(0);
    expect(onVideoWritten).toHaveBeenCalledTimes(1);

    // 4. update with source re-probes duration, refreshes thumb, calls onVideoWritten
    probeDuration.mockResolvedValueOnce(15.25);
    const updatedVideo = await wrapped.update({
      userId: USER,
      id: video.id,
      source: { kind: "bytes", bytes: Uint8Array.from([9, 8, 7, 6]) }
    });
    expect(probeDuration).toHaveBeenCalledTimes(2);
    expect(updatedVideo.duration).toBe(15.25);
    expect(refreshThumbnail).toHaveBeenCalledTimes(1);
    expect(onVideoWritten).toHaveBeenCalledTimes(2);

    // 5. createExternal probes duration, stores thumb, calls onVideoWritten
    const extPath1 = join(externalDir, "raw-1.mp4");
    const extPath2 = join(externalDir, "raw-2.mp4");
    await writeFile(extPath1, videoBytes);
    await writeFile(extPath2, Uint8Array.from([1, 2, 3, 4, 5, 6]));

    probeDuration.mockResolvedValueOnce(22.0);
    const external = await wrapped.createExternal({
      userId: USER,
      projectId: PROJECT_A,
      path: extPath1
    });
    expect(probeDuration).toHaveBeenCalledTimes(3);
    expect(external.duration).toBe(22.0);
    expect(storeThumbnail).toHaveBeenCalledTimes(3);
    expect(onVideoWritten).toHaveBeenCalledTimes(3);

    // 6. relink probes duration, refreshes thumb, calls onVideoWritten
    probeDuration.mockResolvedValueOnce(31.5);
    const relinked = await wrapped.relink({
      userId: USER,
      id: external.id,
      path: extPath2
    });
    expect(probeDuration).toHaveBeenCalledTimes(4);
    expect(relinked.duration).toBe(31.5);
    expect(refreshThumbnail).toHaveBeenCalledTimes(2);
    expect(onVideoWritten).toHaveBeenCalledTimes(4);
  });

  it("creates and invalidates real _thumb.jpg objects on save, replace, and commitStaged", async () => {
    const wrapped = withAssetMediaHooks(baseBackend);

    const image = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "pic",
      contentType: "image/png",
      source: { kind: "bytes", bytes: CONFORMANCE_PNG }
    });
    const thumbUri = rawStore.uriForKey(
      assetObjectKey(USER, thumbnailKey(image.id))
    );
    expect(await rawStore.exists(thumbUri)).toBe(true);

    // Replacing with SVG (non-raster) removes the stale _thumb.jpg
    await wrapped.update({
      userId: USER,
      id: image.id,
      contentType: "image/svg+xml",
      source: {
        kind: "bytes",
        bytes: new TextEncoder().encode("<svg></svg>")
      }
    });
    expect(await rawStore.exists(thumbUri)).toBe(false);

    // commitStaged generates thumbnail for a newly staged image
    const staged = await wrapped.stage({
      userId: USER,
      projectId: PROJECT_A,
      name: "staged-img",
      contentType: "image/png"
    });
    await writeFile(staged.stagingPath!, CONFORMANCE_PNG);
    const { asset: committed } = await wrapped.commitStaged({
      userId: USER,
      handle: staged.handle
    });
    const committedThumbUri = rawStore.uriForKey(
      assetObjectKey(USER, thumbnailKey(committed.id))
    );
    expect(await rawStore.exists(committedThumbUri)).toBe(true);
  });

  it("invokes onBeforeDelete strictly before backend.delete unlinks files and includes directory descendants", async () => {
    const events: string[] = [];
    const spyDelete = vi.spyOn(baseBackend, "delete").mockImplementation(
      async (args) => {
        events.push(`delete:${args.id}`);
        return WorkspaceAssetBackend.prototype.delete.call(baseBackend, args);
      }
    );

    const wrapped = withAssetMediaHooks(baseBackend, {
      onBeforeDelete: (assetIds) => {
        events.push(`before:${[...assetIds].sort().join(",")}`);
      }
    });

    const single = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "solo",
      contentType: "image/png",
      source: { kind: "bytes", bytes: CONFORMANCE_PNG }
    });

    await wrapped.delete({ userId: USER, id: single.id });
    expect(events).toEqual([`before:${single.id}`, `delete:${single.id}`]);

    // Directory delete resolves all descendant asset ids before calling delete
    events.length = 0;
    const child1 = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "c1",
      contentType: "image/png",
      directory: "Batch",
      source: { kind: "bytes", bytes: CONFORMANCE_PNG }
    });
    const child2 = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      name: "c2",
      contentType: "image/png",
      directory: "Batch/Nested",
      source: { kind: "bytes", bytes: CONFORMANCE_JPG }
    });
    const dirId = projectDirectoryId(PROJECT_A, "Batch");
    await wrapped.delete({ userId: USER, id: dirId });
    expect(events).toEqual([
      `before:${[child1.id, child2.id].sort().join(",")}`,
      `delete:${dirId}`
    ]);
    spyDelete.mockRestore();
  });

  it("probes duration for streamed timed media and skips duplicate hooks on idempotent replay", async () => {
    const probeDuration = vi.fn(async () => 4.25);
    const storeThumbnail = vi.fn(async () => undefined);
    const onVideoWritten = vi.fn();

    const wrapped = withAssetMediaHooks(baseBackend, {
      probeDuration,
      storeThumbnail,
      onVideoWritten
    });

    const stableId = "55555555666666667777777788888888";
    async function* videoStream(): AsyncGenerator<Uint8Array> {
      yield Uint8Array.from([0, 0, 0, 12]);
      yield Uint8Array.from([102, 116, 121, 112]);
    }

    const first = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      id: stableId,
      name: "streamed-clip",
      contentType: "video/mp4",
      source: { kind: "stream", stream: videoStream() }
    });
    expect(first.id).toBe(stableId);
    expect(first.duration).toBe(4.25);
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(storeThumbnail).toHaveBeenCalledTimes(1);
    expect(onVideoWritten).toHaveBeenCalledTimes(1);

    // Replay with same stable id does not re-probe, re-thumbnail, or re-notify
    const replay = await wrapped.save({
      userId: USER,
      projectId: PROJECT_A,
      id: stableId,
      name: "streamed-clip",
      contentType: "video/mp4",
      source: { kind: "stream", stream: videoStream() }
    });
    expect(replay.id).toBe(stableId);
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(storeThumbnail).toHaveBeenCalledTimes(1);
    expect(onVideoWritten).toHaveBeenCalledTimes(1);
  });
});

// ── AssetBackend resolver ───────────────────────────────────────────────────

describe("AssetBackend resolver", () => {
  afterEach(() => {
    clearAssetBackendResolver();
  });

  it("defaults to WorkspaceAssetBackend and honors custom per-user resolvers", () => {
    const fallback = resolveAssetBackend("user-1");
    expect(fallback).toBeInstanceOf(WorkspaceAssetBackend);
    expect(fallback.kind).toBe("workspace");
    // Reuses default instance until cleared
    expect(resolveAssetBackend("user-2")).toBe(fallback);

    const fakeDaemon = { kind: "daemon" } as unknown as AssetBackend;
    const workspace = new WorkspaceAssetBackend();
    setAssetBackendResolver((userId) =>
      userId === "1" ? fakeDaemon : workspace
    );

    expect(resolveAssetBackend("1")).toBe(fakeDaemon);
    expect(resolveAssetBackend("user-2")).toBe(workspace);

    clearAssetBackendResolver();
    const afterClear = resolveAssetBackend("1");
    expect(afterClear).toBeInstanceOf(WorkspaceAssetBackend);
    expect(afterClear).not.toBe(fallback);
  });
});

describe("ASTRA-DOC-BE-1 asset byte replacement live revision tracking", () => {
  const BE1_USER = "be1_user";
  const BE1_PROJECT = `personal:${BE1_USER}`;
  let tempDir: string;

  beforeEach(async () => {
    await initTestDb();
    tempDir = await mkdtemp(join(tmpdir(), "nodetool-be1-"));
    const ws = createLocalWorkspace(tempDir);
    setProjectFolderResolver(async (projectId) =>
      projectId === BE1_PROJECT
        ? { ok: true, projectId, workspace: ws }
        : { ok: false, projectId: projectId ?? BE1_PROJECT, reason: "Project not found" }
    );
    await Project.create<Project>({
      id: BE1_PROJECT,
      user_id: BE1_USER,
      name: "BE1 Project"
    });
  });

  afterEach(async () => {
    setProjectFolderResolver(null);
    await closeDb();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("advances revision, appends legacy_save delta, and invalidates incompatible undo entries atomically on byte replacement", async () => {
    const backend = new WorkspaceAssetBackend();
    const saved = await backend.save({
      userId: BE1_USER,
      projectId: BE1_PROJECT,
      name: "notes.md",
      contentType: "text/markdown",
      source: { kind: "bytes", bytes: new TextEncoder().encode("v1 text") }
    });
    expect(saved.revision).toBe(0);

    const db = getPortableDb();
    const now = new Date().toISOString();
    await db.insert(documentUndoEntries).values({
      id: createTimeOrderedUuid(),
      kind: "text-document",
      document_id: saved.id,
      user_id: BE1_USER,
      actor_user_id: BE1_USER,
      seq: 1,
      state: "applied",
      group_id: null,
      mutation_id: createTimeOrderedUuid(),
      base_revision: 0,
      result_revision: 1,
      label: "Edit 1",
      actor_instance: "tab-1",
      payload_format: "patch",
      forward_payload: "+hello",
      inverse_payload: "-hello",
      payload_bytes: 12,
      created_at: now
    });

    const updated = await backend.update({
      userId: BE1_USER,
      id: saved.id,
      source: { kind: "bytes", bytes: new TextEncoder().encode("v2 replaced") }
    });
    expect(updated.revision).toBe(1);

    const reloaded = await Asset.find(BE1_USER, saved.id);
    expect(reloaded?.revision).toBe(1);

    const deltas = await db
      .select()
      .from(documentRevisionDeltas)
      .where(
        and(
          eq(documentRevisionDeltas.kind, "text-document"),
          eq(documentRevisionDeltas.document_id, saved.id)
        )
      );
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.revision).toBe(1);
    expect(deltas[0]?.base_revision).toBe(0);
    expect(deltas[0]?.transition_type).toBe("legacy_save");
    expect(deltas[0]?.delta_omitted).toBe(1);

    const undoRows = await db
      .select()
      .from(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, "text-document"),
          eq(documentUndoEntries.document_id, saved.id)
        )
      );
    expect(undoRows).toHaveLength(0);
  });
});
