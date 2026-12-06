import { describe, expect, it } from "vitest";

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { createDaemonStore, DAEMON_STORE_CALLS, FILE_METHODS, NOT_OWNER_MESSAGE, type DaemonStoreFiles, type DaemonStoreOptions } from "../src/index.js";
import { FakeDaemon, OWNER, type Row } from "./fake-daemon.js";

type MethodName = keyof ProcessingContextModelInterfaces;

function required<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`${what} is missing`);
  return value;
}

/** File operations that record what they did. */
function recordingFiles(): DaemonStoreFiles & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    async copyFile(source, target) {
      log.push(`copy ${source} ${target}`);
    },
    async writeStream(target, stream) {
      let size = 0;
      for await (const chunk of stream) size += chunk.byteLength;
      log.push(`write ${target} ${size}`);
    },
    async readFile(path) {
      log.push(`read ${path}`);
      return new Uint8Array([1, 2, 3]);
    }
  };
}

function setup(withFiles = true): { daemon: FakeDaemon; store: ProcessingContextModelInterfaces; files: ReturnType<typeof recordingFiles> } {
  const daemon = new FakeDaemon();
  const files = recordingFiles();
  let next = 0;
  const options: DaemonStoreOptions = {
    newId: () => (++next).toString(16).padStart(32, "0"),
    now: () => new Date("2026-03-01T10:00:00.000Z")
  };
  if (withFiles) {
    options.files = files;
    options.localPath = async (id: string) => (id === "a1" ? "/assets/a1.png" : null);
  }
  const store = createDaemonStore(daemon.call, OWNER, options);
  return { daemon, store, files };
}

/** One call of every method that serves rows of rows.read.v1, rows.write.v1 and the documents. */
const ROW_CALLS: Partial<Record<MethodName, Row>> = {
  getSetting: { key: "FONT_PATH" },
  listSettings: {},
  getJob: { jobId: "j1" },
  getHostJob: { id: "j1" },
  listJobs: { projectId: "p1" },
  getAssetInfo: { assetId: "asset://a1.png" },
  getAsset: { id: "a1" },
  listAssets: {},
  listFolderAssets: { folderId: "f1" },
  getMessages: { threadId: "t1" },
  getMessage: { id: "m1" },
  listMessages: { query: { thread_id: "t1" } },
  createMessage: { req: { thread_id: "t1", role: "user", content: "hi" } },
  createHostMessage: { input: { thread_id: "t1", role: "user", content: "hi" } },
  getThread: { id: "t1" },
  listThreads: {},
  createThread: { input: { title: "T" } },
  updateThread: { id: "t1", patch: { title: "U" } },
  deleteThread: { id: "t1" },
  getWorkflow: { id: "w1" },
  listWorkflows: {},
  createWorkflow: { input: { name: "W", graph: { nodes: [], edges: [] } } },
  updateWorkflow: { id: "w1", patch: { name: "V" } },
  deleteWorkflow: { id: "w1" },
  getProject: { id: "p1" },
  listProjects: {},
  createProject: { input: { name: "P" } },
  updateProject: { id: "p1", patch: { name: "Q" } },
  deleteProject: { id: "p1" },
  getImageDocument: { id: "image_document" },
  listImageDocuments: {},
  createImageDocument: { name: "S", width: 10, height: 10 },
  updateImageDocument: { id: "image_document", name: "S2" },
  deleteImageDocument: { id: "image_document" },
  getTimelineSequence: { id: "timeline" },
  listTimelineSequences: {},
  createTimelineSequence: { sequence: { name: "TL", projectId: "p1" } },
  updateTimelineSequence: { id: "timeline", sequence: { name: "TL2" } },
  deleteTimelineSequence: { id: "timeline" },
  getScript: { id: "script" },
  listScripts: { timelineId: "tl" },
  createScript: { name: "Sc" },
  updateScript: { id: "script", name: "Sc2" },
  deleteScript: { id: "script" },
  getStoryboard: { id: "storyboard" },
  listStoryboards: {},
  findRecastStoryboard: { templateId: "t", recastKey: "k" },
  createStoryboard: { name: "B" },
  updateStoryboard: { id: "storyboard", name: "B2" },
  deleteStoryboard: { id: "storyboard" },
  listEntities: {},
  getEntity: { id: "a1" },
  upsertEntity: { kind: "prop", name: "Cube", descriptor: "red" },
  updateEntity: { id: "a1", name: "Cube 2" },
  deleteEntity: { id: "a1" }
};

function seeded(): FakeDaemon {
  const daemon = new FakeDaemon();
  daemon.settings = [{ env_var: "FONT_PATH", value: "/fonts", description: "Fonts", is_secret: false }];
  daemon.objects.set("job:j1", { id: "j1" });
  daemon.objects.set("asset:a1", { id: "a1", name: "a.png", content_type: "image/png", project_id: "default", metadata: null });
  daemon.objects.set("asset:f1", { id: "f1", name: "Folder", content_type: "folder" });
  daemon.objects.set("thread:t1", { id: "t1", title: "T" });
  daemon.objects.set("workflow:w1", { workflow: { id: "w1", name: "W", graph: {}, updated_at: "2026-01-01T00:00:00.000Z" } });
  daemon.objects.set("project:p1", { id: "p1", name: "P" });
  daemon.objects.set("message:m1", { id: "m1" });
  for (const kind of ["image_document", "timeline", "script", "storyboard"]) {
    daemon.documents.set(`${kind}:${kind}`, { id: kind, name: kind, updatedAt: "2026-01-01T00:00:00.000Z" });
  }
  // documents.save of a workflow reads the wrapped row.
  daemon.documents.set("workflow:w1", { id: "w1", updatedAt: "2026-01-01T00:00:00.000Z" });
  return daemon;
}

describe("the store's methods", () => {
  it("names a daemon method for every method it has, with and without host files", () => {
    const { store } = setup();
    expect(Object.keys(store).sort()).toEqual(Object.keys(DAEMON_STORE_CALLS).sort());
    const { store: guest } = setup(false);
    const files: readonly string[] = FILE_METHODS;
    expect(Object.keys(guest).sort()).toEqual(Object.keys(DAEMON_STORE_CALLS).filter((name) => !files.includes(name)).sort());
    expect(Object.keys(ROW_CALLS)).toHaveLength(55);
  });

  it.each(Object.entries(ROW_CALLS))("%s makes its daemon call", async (name, args) => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER, { newId: () => "0".repeat(32) });
    const method = Object.entries(store).find(([key]) => key === name)?.[1];
    if (typeof method !== "function") throw new Error(`${name} is missing`);
    await method({ userId: OWNER, ...args });
    expect(daemon.calls.map((entry) => entry.method)).toContain(DAEMON_STORE_CALLS[name]);
  });

  it("refuses every call of another user before any request", () => {
    const daemon = new FakeDaemon();
    const store = createDaemonStore(daemon.call, OWNER, { files: recordingFiles(), localPath: async () => null });
    for (const [name, method] of Object.entries(store)) {
      if (typeof method !== "function") continue;
      expect(() => method({ userId: "2" }), name).toThrow(NOT_OWNER_MESSAGE);
      expect(() => method({}), name).toThrow(NOT_OWNER_MESSAGE);
    }
    expect(daemon.calls).toHaveLength(0);
  });

  it("lets a host-wide list run with no user, and no other method", async () => {
    const daemon = new FakeDaemon();
    const store = createDaemonStore(daemon.call, OWNER);
    await required(store.listDueGenerationAttempts, "due")({ userId: null, now: "2026-03-01T10:00:00.000Z", limit: 5 });
    await required(store.listGenerationsToReconcile, "reconcile")({ userId: null, maxAttempts: 3, limit: 5 });
    await required(store.listInterruptedGenerations, "interrupted")({ userId: null, startedBefore: "2026-03-01T10:00:00.000Z", limit: 5 });
    const getGeneration = Object.entries(store).find(([key]) => key === "getGeneration")?.[1];
    if (typeof getGeneration !== "function") throw new Error("getGeneration is missing");
    expect(() => getGeneration({ userId: null, id: "g" })).toThrow(NOT_OWNER_MESSAGE);
  });
});

describe("row methods", () => {
  it("answers the projects as a list of rows", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER);
    expect(await required(store.listProjects, "listProjects")({ userId: OWNER })).toEqual([{ id: "p1", name: "P" }]);
  });

  it("saves a sketch on the base it names as expectedUpdatedAt, and leaves the name out of the body", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER, { newId: () => "0".repeat(32) });
    const update = Object.entries(store).find(([key]) => key === "updateImageDocument")?.[1];
    if (typeof update !== "function") throw new Error("updateImageDocument is missing");
    await update({ userId: OWNER, id: "image_document", name: "S2", expectedUpdatedAt: "2026-01-01T00:00:00.000Z" });
    const save = daemon.sent("documents.save")[0];
    expect(save?.params).toMatchObject({ base: { updatedAt: "2026-01-01T00:00:00.000Z" } });
    expect(save?.payload).toEqual({ name: "S2" });
  });

  it("keeps the ops of a storyboard update out of the saved body", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER, { newId: () => "0".repeat(32) });
    const ops = [{ tool: "storyboard.setShot", input: { id: "s1" } }];
    await required(store.updateStoryboard, "updateStoryboard")({ userId: OWNER, id: "storyboard", document: { shots: [] }, baseUpdatedAt: "2026-01-01T00:00:00.000Z", ops });
    expect(daemon.sent("documents.save")[0]?.payload).toEqual({ document: { shots: [] } });
  });

  it("reads an entity from the marker of an asset row", async () => {
    const daemon = seeded();
    daemon.objects.set("asset:e1", {
      id: "e1",
      content_type: "image/webp",
      project_id: "p1",
      created_at: "2026-01-01T00:00:00.000Z",
      metadata: { nodetool_entity: { kind: "character", name: "Ada", descriptor: "a pilot" } }
    });
    const store = createDaemonStore(daemon.call, OWNER);
    expect(await required(store.getEntity, "getEntity")({ userId: OWNER, id: "e1" })).toMatchObject({
      type: "entity",
      id: "e1",
      kind: "character",
      name: "Ada",
      project_id: "p1",
      created_at: "2026-01-01T00:00:00.000Z",
      reference_images: [{ type: "image", asset_id: "e1", uri: "asset://e1.webp" }]
    });
    expect(await required(store.getEntity, "getEntity")({ userId: OWNER, id: "a1" })).toBeNull();
  });
});

describe("assets from files and streams", () => {
  it("stages, copies the file into the staging file and imports it", async () => {
    const { daemon, store, files } = setup();
    const asset = await required(store.createAssetFromFile, "createAssetFromFile")({
      userId: OWNER,
      filePath: "/tmp/in.png",
      name: "in.png",
      contentType: "image/png",
      projectId: null,
      parentId: "folder-1",
      metadata: { source: "test" },
      jobId: "job-1"
    });
    expect(asset).toMatchObject({ name: "in.png", content_type: "image/png", metadata: { source: "test" }, workspace_path: "assets/in.png" });
    expect(files.log).toEqual(["copy /tmp/in.png /staging/handle-1"]);
    expect(daemon.sent("assets.stage")[0]?.params).toEqual({ name: "in.png", contentType: "image/png" });
    expect(daemon.sent("assets.import")[0]?.params).toEqual({ handle: "handle-1", parentId: "folder-1", metadata: { source: "test" }, jobId: "job-1" });
  });

  it("streams into the staging file and lets the caller record the staged import before the import", async () => {
    const { daemon, store, files } = setup();
    const order: string[] = [];
    async function* bytes(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(4);
      yield new Uint8Array(6);
    }
    const asset = await required(store.createAssetFromStream, "createAssetFromStream")({
      userId: OWNER,
      stream: bytes(),
      name: "out.mp4",
      contentType: "video/mp4",
      projectId: "p1",
      onStaged: async (staged) => {
        order.push(`staged ${staged.handle} ${staged.assetId} imports=${daemon.sent("assets.import").length}`);
      }
    });
    expect(files.log).toEqual(["write /staging/handle-1 10"]);
    expect(order).toEqual([`staged handle-1 ${asset.id} imports=0`]);
    expect(daemon.sent("assets.stage")[0]?.params).toEqual({ name: "out.mp4", contentType: "video/mp4", projectId: "p1" });
  });

  it("answers the owned asset of the replay id and stages nothing", async () => {
    const daemon = seeded();
    const files = recordingFiles();
    const store = createDaemonStore(daemon.call, OWNER, { files });
    let closed = false;
    let reads = 0;
    const stream: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => (reads++ === 0 ? { done: false, value: new Uint8Array(1) } : { done: true, value: undefined }),
        return: async () => {
          closed = true;
          return { done: true, value: undefined };
        }
      })
    };
    const fromStream = await required(store.createAssetFromStream, "createAssetFromStream")({ userId: OWNER, id: "a1", stream, name: "x.png", contentType: "image/png" });
    expect(fromStream).toMatchObject({ id: "a1", name: "a.png" });
    expect(closed).toBe(true);
    const fromFile = await required(store.createAssetFromFile, "createAssetFromFile")({ userId: OWNER, id: "a1", filePath: "/tmp/x.png", name: "x.png", contentType: "image/png" });
    expect(fromFile.id).toBe("a1");
    expect(daemon.sent("assets.stage")).toHaveLength(0);
    expect(files.log).toEqual([]);
    // A replay id that names no asset stages a new one under the daemon's id.
    const made = await required(store.createAssetFromFile, "createAssetFromFile")({ userId: OWNER, id: "b2", filePath: "/tmp/x.png", name: "x.png", contentType: "image/png" });
    expect(made.id).not.toBe("b2");
    expect(daemon.sent("assets.stage")).toHaveLength(1);
  });

  it("publishes nothing when the record of the staged import fails", async () => {
    const { daemon, store } = setup();
    async function* bytes(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(1);
    }
    await expect(
      required(store.createAssetFromStream, "createAssetFromStream")({
        userId: OWNER,
        stream: bytes(),
        name: "x.png",
        contentType: "image/png",
        onStaged: async () => {
          throw new Error("lease lost");
        }
      })
    ).rejects.toThrow("lease lost");
    expect(daemon.sent("assets.import")).toHaveLength(0);
  });

  it("replays the import of a staged handle", async () => {
    const { daemon, store } = setup();
    await daemon.call("assets.stage", { name: "r.png", contentType: "image/png" });
    const replay = required(store.importStagedAsset, "importStagedAsset");
    const first = await replay({ userId: OWNER, handle: "handle-1" });
    expect(first).toMatchObject({ ok: true, replayed: false, asset: { name: "r.png" } });
    expect(await replay({ userId: OWNER, handle: "handle-1" })).toMatchObject({ ok: true, replayed: true });
    expect(await replay({ userId: OWNER, handle: "unknown" })).toEqual({ ok: false, error: "not_found" });
  });

  it("replays the import of a staged handle with the placement and provenance of the first import", async () => {
    const { daemon, store } = setup();
    await daemon.call("assets.stage", { name: "r.png", contentType: "image/png" });
    const replay = required(store.importStagedAsset, "importStagedAsset");
    const answer = await replay({
      userId: OWNER,
      handle: "handle-1",
      parentId: "folder-1",
      metadata: { source: "fal" },
      workflowId: "wf-1",
      jobId: "job-1",
      nodeId: "node-1"
    });
    expect(answer).toMatchObject({ ok: true, asset: { metadata: { source: "fal" } } });
    // The daemon has no node column on an asset row, so `nodeId` stays out.
    expect(daemon.sent("assets.import")[0]?.params).toEqual({
      handle: "handle-1",
      parentId: "folder-1",
      metadata: { source: "fal" },
      workflowId: "wf-1",
      jobId: "job-1"
    });
  });

  it("reads the bytes of an asset with a local file", async () => {
    const daemon = seeded();
    const files = recordingFiles();
    const store = createDaemonStore(daemon.call, OWNER, { files, localPath: async (id) => (id === "a1" ? "/assets/a1.png" : null) });
    const read = required(store.readAssetBytes, "readAssetBytes");
    expect(await read({ userId: OWNER, id: "a1" })).toEqual({
      asset: { id: "a1", name: "a.png", content_type: "image/png", metadata: null, workspace_path: null },
      bytes: new Uint8Array([1, 2, 3])
    });
    expect(await read({ userId: OWNER, id: "f1" })).toBeNull();
    expect(await read({ userId: OWNER, id: "missing" })).toBeNull();
  });
});

describe("timeline documents", () => {
  const stored = {
    id: "tl",
    projectId: "p1",
    name: "Cut",
    fps: 30,
    width: 1920,
    height: 1080,
    durationMs: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    schemaVersion: 3,
    tracks: [],
    clips: [],
    markers: [],
    transcript: []
  };

  it("loads the document of a sequence with its revision", async () => {
    const daemon = new FakeDaemon();
    daemon.documents.set("timeline:tl", { ...stored });
    const store = createDaemonStore(daemon.call, OWNER);
    const loaded = await required(store.loadTimelineDocument, "loadTimelineDocument")({ userId: OWNER, id: "tl" });
    expect(loaded).toEqual({
      id: "tl",
      projectId: "p1",
      updatedAt: "2026-01-02T00:00:00.000Z",
      document: { tracks: [], clips: [], markers: [], transcript: [] }
    });
    expect(await required(store.loadTimelineDocument, "loadTimelineDocument")({ userId: OWNER, id: "missing" })).toBeNull();
  });

  it("saves against the loaded revision, and a stale revision is a conflict", async () => {
    const daemon = new FakeDaemon();
    daemon.documents.set("timeline:tl", { ...stored });
    const store = createDaemonStore(daemon.call, OWNER, { newId: () => "f".repeat(32) });
    const save = required(store.saveTimelineDocument, "saveTimelineDocument");
    const document = { tracks: [], clips: [], markers: [{ id: "m", timeMs: 0, label: "x" }] };
    const saved = await save({ userId: OWNER, id: "tl", baseUpdatedAt: "2026-01-02T00:00:00.000Z", document: { ...document, markers: [] } });
    expect(saved).toEqual({ ok: true, updatedAt: "2026-01-01T00:00:01.000Z" });
    expect(daemon.sent("documents.save")[0]).toMatchObject({
      params: { kind: "timeline", id: "tl", mutationId: "f".repeat(32), base: { updatedAt: "2026-01-02T00:00:00.000Z" } },
      payload: { document: { tracks: [], clips: [], markers: [] } }
    });
    expect(await save({ userId: OWNER, id: "tl", baseUpdatedAt: "2026-01-02T00:00:00.000Z", document: { ...document, markers: [] } })).toEqual({
      ok: false,
      error: "conflict"
    });
    expect(await save({ userId: OWNER, id: "missing", baseUpdatedAt: "x", document: { ...document, markers: [] } })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("settings", () => {
  it("reads a stored setting by its key, in the catalog or not", async () => {
    const daemon = new FakeDaemon();
    daemon.settings = [
      { env_var: "FONT_PATH", value: "/fonts", description: "Fonts", is_secret: false },
      { env_var: "OPENAI_API_KEY", value: null, description: "Key", is_secret: true }
    ];
    daemon.settingValues.set("FONT_PATH", "/fonts");
    daemon.settingValues.set("APP_THEME", "dark");
    daemon.settingValues.set("OPENAI_API_KEY", "sk-stored");
    const store = createDaemonStore(daemon.call, OWNER);
    const get = required(store.getSetting, "getSetting");
    expect(await get({ userId: OWNER, key: "APP_THEME" })).toBe("dark");
    expect(await get({ userId: OWNER, key: "FONT_PATH" })).toBe("/fonts");
    expect(await get({ userId: OWNER, key: "OPENAI_API_KEY" })).toBeNull();
    expect(await get({ userId: OWNER, key: "UNSET" })).toBeNull();
    expect(daemon.sent("settings.get")[0]?.payload).toEqual({ keys: ["APP_THEME"] });

    const list = required(store.listSettings, "listSettings");
    expect(await list({ userId: OWNER, keys: ["APP_THEME", "FONT_PATH", "UNSET", "OPENAI_API_KEY"] })).toEqual([
      { key: "APP_THEME", value: "dark", description: "", updated_at: null },
      { key: "FONT_PATH", value: "/fonts", description: "", updated_at: null }
    ]);
    expect((await list({ userId: OWNER })).map((row) => row.key)).toEqual(["FONT_PATH", "OPENAI_API_KEY"]);
  });
});

describe("getSecret", () => {
  it("reads the stored secret by name, and null when none is stored", async () => {
    const daemon = new FakeDaemon();
    daemon.secrets.set("FAL_API_KEY", "fal-secret");
    const store = createDaemonStore(daemon.call, OWNER);
    const get = required(store.getSecret, "getSecret");
    expect(await get({ userId: OWNER, key: "FAL_API_KEY" })).toBe("fal-secret");
    expect(daemon.sent("secrets.get")[0]?.params).toEqual({ name: "FAL_API_KEY" });
    expect(await get({ userId: OWNER, key: "OPENAI_API_KEY" })).toBeNull();
  });
});
