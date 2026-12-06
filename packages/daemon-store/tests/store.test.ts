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
  deleteEntity: { id: "a1" },
  getThreadProject: { threadId: "t1" },
  ownsProject: { projectId: "p1" },
  createChatMessage: { message: { thread_id: "t1", role: "user", content: "hi" } },
  threadUsesTools: { threadId: "t1", toolNames: ["gmail_send"] },
  listThreadGenerations: { threadId: "t1", limit: 5 },
  getRunnableWorkflow: { id: "w1" }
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
    expect(Object.keys(ROW_CALLS)).toHaveLength(61);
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

describe("chat turn methods", () => {
  it("answers the project a thread names, and no project for a missing thread", async () => {
    const daemon = seeded();
    daemon.objects.set("thread:t2", { id: "t2", project_id: "p1" });
    const store = createDaemonStore(daemon.call, OWNER);
    const project = required(store.getThreadProject, "getThreadProject");
    expect(await project({ userId: OWNER, threadId: "t2" })).toEqual({ id: "p1", name: "P" });
    expect(await project({ userId: OWNER, threadId: "missing" })).toBeNull();
    expect(daemon.sent("rows.list")).toHaveLength(0);
  });

  it("finds the project whose agent thread a loose thread is, archived or not", async () => {
    const daemon = seeded();
    daemon.objects.set("thread:t3", { id: "t3", project_id: `personal:${OWNER}` });
    daemon.objects.set("thread:t4", { id: "t4", project_id: `personal:${OWNER}` });
    daemon.objects.set("thread:t5", { id: "t5", project_id: `personal:${OWNER}` });
    daemon.objects.set("project:p2", { id: "p2", name: "Agent", thread_id: "t3" });
    daemon.objects.set("project:p3", { id: "p3", name: "Old", thread_id: "t4", archived_at: "2026-01-01T00:00:00.000Z" });
    const store = createDaemonStore(daemon.call, OWNER);
    const project = required(store.getThreadProject, "getThreadProject");
    expect(await project({ userId: OWNER, threadId: "t3" })).toMatchObject({ id: "p2" });
    expect(await project({ userId: OWNER, threadId: "t4" })).toMatchObject({ id: "p3" });
    expect(await project({ userId: OWNER, threadId: "t5" })).toBeNull();
    expect(daemon.sent("rows.list").map((entry) => entry.params)).toContainEqual({ kind: "project", query: { archived: true } });
  });

  it("owns Personal with no request, and a project the daemon answers", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER);
    const owns = required(store.ownsProject, "ownsProject");
    expect(await owns({ userId: OWNER, projectId: `personal:${OWNER}` })).toBe(true);
    expect(daemon.calls).toHaveLength(0);
    expect(await owns({ userId: OWNER, projectId: "p1" })).toBe(true);
    expect(await owns({ userId: OWNER, projectId: "p-missing" })).toBe(false);
  });

  it("sends the columns messages.create stores, and answers the others null", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER);
    const message = await required(store.createChatMessage, "createChatMessage")({
      userId: OWNER,
      message: {
        id: "c".repeat(32),
        thread_id: "t1",
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        tool_calls: [{ id: "call-1", name: "search", args: {} }],
        provider: "openai",
        model: "gpt",
        provider_session: { providerId: "openai", model: "gpt", token: "r1", checkpoint: 2 },
        output_files: [{ type: "text", text: "x" }]
      }
    });
    expect(daemon.sent("messages.create")[0]?.payload).toEqual({
      id: "c".repeat(32),
      thread_id: "t1",
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
      tool_calls: [{ id: "call-1", name: "search", args: {} }],
      provider: "openai",
      model: "gpt"
    });
    expect(message).toMatchObject({ id: "c".repeat(32), role: "assistant", provider_session: null, output_files: null, turn_context: null });
  });

  it("refuses a message that only an execution_event_type column could mark", async () => {
    const daemon = seeded();
    const store = createDaemonStore(daemon.call, OWNER);
    await expect(
      required(store.createChatMessage, "createChatMessage")({
        userId: OWNER,
        message: { thread_id: "t1", role: "user", content: "summary", execution_event_type: "compaction" }
      })
    ).rejects.toThrow("execution_event_type");
    expect(daemon.sent("messages.create")).toHaveLength(0);
  });

  it("finds a protected tool by name, by tool call and in a compaction record", async () => {
    const daemon = seeded();
    daemon.objects.set("message:m2", { id: "m2", thread_id: "a", tool_calls: [{ id: "c", name: "gmail_send" }] });
    daemon.objects.set("message:m3", { id: "m3", thread_id: "b", tool_calls: [{ function: { name: "gmail_send" } }] });
    daemon.objects.set("message:m4", { id: "m4", thread_id: "c", name: "gmail_send", role: "tool" });
    daemon.objects.set("message:m5", { id: "m5", thread_id: "d", execution_event_type: "compaction", tools: ["gmail_send"] });
    daemon.objects.set("message:m6", { id: "m6", thread_id: "e", tools: ["gmail_send"], name: "search" });
    const store = createDaemonStore(daemon.call, OWNER);
    const uses = required(store.threadUsesTools, "threadUsesTools");
    for (const threadId of ["a", "b", "c", "d"]) {
      expect(await uses({ userId: OWNER, threadId, toolNames: ["gmail_send"] }), threadId).toBe(true);
    }
    // A tools list outside a compaction record names no tool call.
    expect(await uses({ userId: OWNER, threadId: "e", toolNames: ["gmail_send"] })).toBe(false);
    expect(await uses({ userId: OWNER, threadId: "a", toolNames: [] })).toBe(false);
  });

  it("lists a thread's newest generations with the prompt's columns", async () => {
    const daemon = seeded();
    const prediction = (id: string, threadId: string, createdAt: string): Row => ({
      id,
      user_id: OWNER,
      thread_id: threadId,
      model: "flux",
      status: "completed",
      capability: "text_to_image",
      asset_ids: [`asset-${id}`],
      parameters: { prompt: "large" },
      created_at: createdAt
    });
    daemon.tables.prediction.push(
      prediction("g1", "t1", "2026-01-01T00:00:01.000Z"),
      prediction("g2", "t1", "2026-01-01T00:00:02.000Z"),
      prediction("g3", "t1", "2026-01-01T00:00:03.000Z"),
      prediction("g4", "t2", "2026-01-01T00:00:04.000Z")
    );
    const store = createDaemonStore(daemon.call, OWNER);
    const listed = await required(store.listThreadGenerations, "listThreadGenerations")({ userId: OWNER, threadId: "t1", limit: 2 });
    expect(listed).toEqual({
      generations: [
        { id: "g3", status: "completed", model: "flux", capability: "text_to_image", tool_call_id: null, asset_ids: ["asset-g3"], created_at: "2026-01-01T00:00:03.000Z" },
        { id: "g2", status: "completed", model: "flux", capability: "text_to_image", tool_call_id: null, asset_ids: ["asset-g2"], created_at: "2026-01-01T00:00:02.000Z" }
      ],
      hasMore: true
    });
    expect(daemon.sent("rows.list")[0]?.params).toMatchObject({
      kind: "prediction",
      where: [{ column: "thread_id", op: "=", value: "t1" }],
      order: [{ column: "created_at", direction: "desc" }],
      limit: 3
    });
    const all = await required(store.listThreadGenerations, "listThreadGenerations")({ userId: OWNER, threadId: "t1", limit: 5 });
    expect(all.hasMore).toBe(false);
  });

  it("reads a workflow's graph and run mode from the wrapped row", async () => {
    const daemon = seeded();
    daemon.objects.set("workflow:w2", {
      workflow: { id: "w2", name: "Chat", run_mode: "chat", graph: { nodes: [{ id: "n1" }], edges: [] } },
      role: "owner"
    });
    const store = createDaemonStore(daemon.call, OWNER);
    const runnable = required(store.getRunnableWorkflow, "getRunnableWorkflow");
    expect(await runnable({ userId: OWNER, id: "w2" })).toEqual({ id: "w2", name: "Chat", run_mode: "chat", graph: { nodes: [{ id: "n1" }], edges: [] } });
    expect(await runnable({ userId: OWNER, id: "missing" })).toBeNull();
  });

  it("leaves the methods without daemon rows unset", () => {
    const { store } = setup();
    for (const name of ["listMemories", "listSkills", "createJob", "updateJob", "createCompactionRecord", "setMessageTurnContext", "registerRunTraceParents", "settleRunTrace"]) {
      expect(Object.keys(store), name).not.toContain(name);
    }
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
    // G1: the staging file leaves at once, not at the close of the connection.
    expect(daemon.sent("assets.discard").map((entry) => entry.params)).toEqual([{ handle: "handle-1" }]);
    expect(daemon.staged.has("handle-1")).toBe(false);
  });

  it("discards the staging file of a stream that fails or is aborted, and of a copy that fails", async () => {
    const daemon = new FakeDaemon();
    const files: DaemonStoreFiles = {
      ...recordingFiles(),
      async copyFile() {
        throw new Error("disk full");
      },
      async writeStream(_target, stream, signal) {
        for await (const chunk of stream) {
          if (chunk.byteLength === 0) throw new Error("stream broke");
          signal?.throwIfAborted();
        }
      }
    };
    const store = createDaemonStore(daemon.call, OWNER, { files });
    const fromStream = required(store.createAssetFromStream, "createAssetFromStream");
    async function* broken(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(0);
    }
    await expect(fromStream({ userId: OWNER, stream: broken(), name: "a.png", contentType: "image/png" })).rejects.toThrow("stream broke");
    const abort = new AbortController();
    async function* aborted(): AsyncGenerator<Uint8Array> {
      abort.abort(new Error("stopped"));
      yield new Uint8Array(1);
    }
    await expect(fromStream({ userId: OWNER, stream: aborted(), name: "b.png", contentType: "image/png", signal: abort.signal })).rejects.toThrow(
      "stopped"
    );
    await expect(
      required(store.createAssetFromFile, "createAssetFromFile")({ userId: OWNER, filePath: "/tmp/c.png", name: "c.png", contentType: "image/png" })
    ).rejects.toThrow("disk full");
    expect(daemon.sent("assets.discard").map((entry) => entry.params)).toEqual([{ handle: "handle-1" }, { handle: "handle-2" }, { handle: "handle-3" }]);
    expect(daemon.staged.size).toBe(0);
    expect(daemon.sent("assets.import")).toHaveLength(0);
  });

  it("keeps the error of the stream when the discard fails", async () => {
    const daemon = new FakeDaemon();
    const call: typeof daemon.call = async (method, params, payload) => {
      if (method === "assets.discard") throw new Error("daemon gone");
      return daemon.call(method, params, payload);
    };
    const store = createDaemonStore(call, OWNER, { files: recordingFiles() });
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

  it("asks the daemon for the file of an asset when the host names no resolver (G5)", async () => {
    const daemon = seeded();
    daemon.localPaths.set("a1", "/project/Imported/a.png");
    const files = recordingFiles();
    const store = createDaemonStore(daemon.call, OWNER, { files });
    const read = required(store.readAssetBytes, "readAssetBytes");
    expect(await read({ userId: OWNER, id: "a1" })).toMatchObject({ asset: { id: "a1" }, bytes: new Uint8Array([1, 2, 3]) });
    expect(daemon.sent("assets.localPath").map((entry) => entry.params)).toEqual([{ id: "a1" }]);
    expect(files.log).toEqual(["read /project/Imported/a.png"]);
    // An asset with no file on this machine has no bytes.
    expect(await read({ userId: OWNER, id: "f1" })).toBeNull();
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

  it("sends the ops of a save, which the daemon puts in its updated event", async () => {
    const daemon = new FakeDaemon();
    daemon.documents.set("timeline:tl", { ...stored });
    const store = createDaemonStore(daemon.call, OWNER, { newId: () => "f".repeat(32) });
    const save = required(store.saveTimelineDocument, "saveTimelineDocument");
    const document = { tracks: [], clips: [], markers: [] };
    const ops = [{ tool: "add_clip", input: { trackId: "t1", startMs: 0 } }];
    expect(await save({ userId: OWNER, id: "tl", baseUpdatedAt: "2026-01-02T00:00:00.000Z", document, ops })).toMatchObject({ ok: true });
    expect(daemon.sent("documents.save")[0]?.payload).toEqual({ document, ops });
    // No ops, or an empty list, sends none.
    await save({ userId: OWNER, id: "tl", baseUpdatedAt: "2026-01-01T00:00:01.000Z", document, ops: [] });
    expect(daemon.sent("documents.save")[1]?.payload).toEqual({ document });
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
