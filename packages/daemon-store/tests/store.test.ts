import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { isRecord } from "@nodetool-ai/protocol";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import {
  codeOf,
  createDaemonStore,
  DAEMON_STORE_CALLS,
  DAEMON_STORE_GENERIC_CALLS,
  DAEMON_STORE_SQL_CALLS,
  DEFAULT_SECRET_SETTING_KEYS,
  DOCUMENT_WRITE_CAPABILITIES,
  FILE_METHODS,
  NOT_OWNER_MESSAGE,
  STORE_GENERIC_CAPABILITY,
  type DaemonCall,
  type DaemonStoreFiles,
  type DaemonStoreOptions,
  type SketchFileCodec
} from "../src/index.js";
import { pageOf } from "../src/models.js";
import { daemonStoreOf } from "../src/node.js";
import { decodeSketchOra, encodeSketchOra } from "../src/sketch-ora.js";
import { nextIsoAfter } from "../src/wire.js";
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
  setSetting: { key: "FONT_PATH", value: "/more-fonts" },
  listToolRules: {},
  setToolRule: { name: "bash", rule: "always_allow" },
  getStoredSecret: { key: "OPENAI_API_KEY" },
  listSecretKeys: {},
  getJob: { jobId: "j1" },
  getHostJob: { id: "j1" },
  listJobs: { projectId: "p1" },
  getAssetInfo: { assetId: "asset://a1.png" },
  getAsset: { id: "a1" },
  listAssets: {},
  updateAsset: { id: "a1", metadata: { tag: "x" } },
  searchAssets: { query: "a" },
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
  getJsScript: { id: "jsscript" },
  listJsScripts: {},
  createJsScript: { name: "J", document: { code: "" } },
  updateJsScript: { id: "jsscript", name: "J2" },
  deleteJsScript: { id: "jsscript" },
  getApplication: { id: "application" },
  listApplications: {},
  createApplication: { name: "A", document: { content: [], root: {} } },
  updateApplication: { id: "application", name: "A2" },
  deleteApplication: { id: "application" },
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
  daemon.secrets.set("OPENAI_API_KEY", "sk-test");
  daemon.objects.set("job:j1", { id: "j1" });
  daemon.objects.set("asset:a1", { id: "a1", name: "a.png", content_type: "image/png", project_id: "default", metadata: null });
  daemon.objects.set("asset:f1", { id: "f1", name: "Folder", content_type: "folder" });
  daemon.objects.set("thread:t1", { id: "t1", title: "T" });
  daemon.objects.set("workflow:w1", { workflow: { id: "w1", name: "W", graph: {}, updated_at: "2026-01-01T00:00:00.000Z" } });
  daemon.objects.set("project:p1", { id: "p1", name: "P" });
  daemon.objects.set("message:m1", { id: "m1" });
  for (const kind of ["image_document", "timeline", "script", "storyboard", "jsscript", "application"]) {
    daemon.documents.set(`${kind}:${kind}`, { id: kind, name: kind, updatedAt: "2026-01-01T00:00:00.000Z" });
  }
  // documents.save of a workflow reads the wrapped row.
  daemon.documents.set("workflow:w1", { id: "w1", updatedAt: "2026-01-01T00:00:00.000Z" });
  return daemon;
}

describe("the store's methods", () => {
  it("names a daemon method for every method it has, with and without host files and capabilities", () => {
    const fnKeys = (obj: object): string[] =>
      Object.entries(obj)
        .filter(([, value]) => typeof value === "function")
        .map(([key]) => key)
        .sort();
    const { store } = setup();
    expect(store.isLocal).toBe(true);
    expect(fnKeys(store)).toEqual(Object.keys(DAEMON_STORE_CALLS).sort());
    const { store: guest } = setup(false);
    const files: readonly string[] = FILE_METHODS;
    expect(fnKeys(guest)).toEqual(Object.keys(DAEMON_STORE_CALLS).filter((name) => !files.includes(name)).sort());
    expect(Object.keys(ROW_CALLS)).toHaveLength(78);

    const daemon = new FakeDaemon();
    const full = createDaemonStore(daemon.call, OWNER, {
      files: recordingFiles(),
      localPath: async () => null,
      capabilities: new Set(["store.generic.v1", "sql.v1"])
    });
    expect(fnKeys(full)).toEqual(
      [
        ...Object.keys(DAEMON_STORE_CALLS),
        ...Object.keys(DAEMON_STORE_GENERIC_CALLS),
        ...Object.keys(DAEMON_STORE_SQL_CALLS)
      ].sort()
    );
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

  it("forwards directory, nodeId, and timelineId through assets.stage and assets.import", async () => {
    const { daemon, store, files } = setup();
    async function* bytes(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(4);
    }
    const streamArgs = {
      userId: OWNER,
      stream: bytes(),
      name: "out.mp4",
      contentType: "video/mp4",
      projectId: "p1",
      directory: "renders/ep01",
      workflowId: "wf-1",
      nodeId: "node-42",
      jobId: "job-7",
      timelineId: "tl-9"
    };
    await required(store.createAssetFromStream, "createAssetFromStream")(streamArgs);
    expect(files.log).toEqual(["write /staging/handle-1 4"]);
    expect(daemon.sent("assets.stage")[0]?.params).toEqual({
      name: "out.mp4",
      contentType: "video/mp4",
      projectId: "p1",
      directory: "renders/ep01"
    });
    expect(daemon.sent("assets.import")[0]?.params).toEqual({
      handle: "handle-1",
      workflowId: "wf-1",
      nodeId: "node-42",
      jobId: "job-7",
      timelineId: "tl-9"
    });

    // Empty string targets project root and stays preserved.
    await required(store.createAssetFromFile, "createAssetFromFile")({
      userId: OWNER,
      filePath: "/tmp/root.png",
      name: "root.png",
      contentType: "image/png",
      projectId: "p1",
      directory: "",
      nodeId: "node-99"
    });
    expect(daemon.sent("assets.stage")[1]?.params).toEqual({
      name: "root.png",
      contentType: "image/png",
      projectId: "p1",
      directory: ""
    });
    expect(daemon.sent("assets.import")[1]?.params).toEqual({
      handle: "handle-2",
      nodeId: "node-99"
    });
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
    expect(daemon.sent("assets.import")[0]?.params).toEqual({
      handle: "handle-1",
      parentId: "folder-1",
      metadata: { source: "fal" },
      workflowId: "wf-1",
      nodeId: "node-1",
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

describe("updateScript over rows.write (store.generic.v1)", () => {
  const BASE_TIME = "2026-01-02T00:00:00.000Z";
  const NOW = new Date("2026-03-01T10:00:00.000Z");
  const NEXT_ISO = "2026-03-01T10:00:00.000Z";
  const MUTATION_ID = "a".repeat(32);

  function seedScript(daemon: FakeDaemon, overrides: Row = {}): Row {
    const row: Row = {
      id: "sc1",
      user_id: OWNER,
      project_id: "p1",
      name: "Draft",
      document: JSON.stringify({ cast: [], sections: [] }),
      timeline_id: null,
      storyboard_id: null,
      file_path: null,
      file_hash: null,
      file_error: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: BASE_TIME,
      ...overrides
    };
    daemon.objects.set(`script:${String(row.id)}`, row);
    return row;
  }

  function capturingFiles(): DaemonStoreFiles & { written: Map<string, string> } {
    const written = new Map<string, string>();
    const decoder = new TextDecoder();
    return {
      written,
      async copyFile() {},
      async writeStream(target, stream) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream) chunks.push(chunk);
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        written.set(target, decoder.decode(merged));
      },
      async readFile() {
        return new Uint8Array();
      }
    };
  }

  it("writes via rows.write with projected rows.get, replaceRefs, expect predicate, and updated event when capabilities include store.generic.v1 and rows.replace_refs.v1", async () => {
    const daemon = new FakeDaemon();
    seedScript(daemon);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const doc = {
      cast: [{ id: "sp1", name: "Narrator" }],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "Hello", takes: [] }] }]
    };
    const serializedDoc = JSON.stringify(doc);
    const docHash = createHash("sha256").update(serializedDoc).digest("hex");
    const updated = await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      name: "Final",
      document: doc,
      timelineId: "tl1",
      baseUpdatedAt: BASE_TIME
    });

    expect(daemon.sent("documents.save")).toHaveLength(0);
    expect(daemon.sent("documents.load")).toHaveLength(0);
    expect(daemon.sent("rows.get")[0]?.params).toEqual({
      kind: "script",
      id: "sc1",
      columns: ["id", "project_id", "name", "document", "file_path", "file_hash", "updated_at"]
    });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.sent("rows.write")[0]).toEqual({
      method: "rows.write",
      params: { mutationId: MUTATION_ID },
      payload: {
        mutationId: MUTATION_ID,
        ops: [
          {
            patch: "script",
            id: "sc1",
            expect: { updated_at: BASE_TIME },
            set: {
              updated_at: NEXT_ISO,
              name: "Final",
              document: serializedDoc,
              timeline_id: "tl1"
            }
          },
          {
            replaceRefs: "script",
            documentId: "sc1",
            versionId: `current:${docHash}`,
            contentHash: docHash,
            writtenAt: NEXT_ISO,
            refs: [],
            scopes: ["viewer", "editor"]
          }
        ],
        events: [
          {
            kind: "script",
            id: "sc1",
            projectId: "p1",
            change: "updated",
            revision: { updatedAt: NEXT_ISO }
          }
        ]
      }
    });
    expect(daemon.emittedEvents).toEqual([
      {
        kind: "script",
        id: "sc1",
        projectId: "p1",
        change: "updated",
        revision: { updatedAt: NEXT_ISO }
      }
    ]);
    expect(updated).toEqual({
      id: "sc1",
      projectId: "p1",
      name: "Final",
      document: doc,
      timelineId: "tl1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: NEXT_ISO
    });
  });

  it("activates rows.write when options.supports reports store.generic.v1 and rows.replace_refs.v1 and normalizes default projectId", async () => {
    const daemon = new FakeDaemon();
    seedScript(daemon, { project_id: "default" });
    const store = createDaemonStore(daemon.call, OWNER, {
      supports: (cap) => cap === "store.generic.v1" || cap === "rows.replace_refs.v1",
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const updated = await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      name: "Renamed"
    });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.emittedEvents[0]?.projectId).toBe(`personal:${OWNER}`);
    expect(updated).toMatchObject({ id: "sc1", projectId: `personal:${OWNER}`, name: "Renamed", updatedAt: NEXT_ISO });
  });

  it("validates script update input before sending any daemon request", async () => {
    const daemon = new FakeDaemon();
    seedScript(daemon);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES)
    });
    const update = required(store.updateScript, "updateScript");

    await expect(update({ userId: OWNER, id: "sc1" })).rejects.toMatchObject({ code: "validation" });
    await expect(update({ userId: OWNER, id: "sc1", name: "" })).rejects.toMatchObject({ code: "validation" });
    await expect(
      update({ userId: OWNER, id: "sc1", document: { cast: [], sections: [], unknownKey: true } })
    ).rejects.toMatchObject({ code: "validation", message: expect.stringContaining("UNKNOWN_FIELDS") });
    expect(daemon.calls).toHaveLength(0);
  });

  it("rejects with conflict when expect updated_at does not match and emits no events", async () => {
    const daemon = new FakeDaemon();
    seedScript(daemon);
    const files = capturingFiles();
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    let caught: unknown;
    try {
      await required(store.updateScript, "updateScript")({
        userId: OWNER,
        id: "sc1",
        name: "Stale",
        baseUpdatedAt: "2025-12-31T00:00:00.000Z"
      });
    } catch (error) {
      caught = error;
    }
    expect(codeOf(caught)).toBe("conflict");
    expect(daemon.sent("assets.stage")).toHaveLength(0);
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.emittedEvents).toHaveLength(0);
  });

  it("stages and publishes .script.json when options.files and an accessible project folder are present", async () => {
    const daemon = new FakeDaemon();
    const prevHash = "1".repeat(64);
    seedScript(daemon, { file_path: "Scripts/Draft.script.json", file_hash: prevHash });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.fileHashes.set("/proj/Scripts/Draft.script.json", prevHash);
    const files = capturingFiles();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const doc = { cast: [], sections: [{ id: "s1", lines: [] }] };
    const expectedText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: "sc1", document: doc }, null, 2)}\n`;
    const expectedHash = createHash("sha256").update(expectedText).digest("hex");

    await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      document: doc,
      baseUpdatedAt: BASE_TIME
    });

    expect(daemon.sent("assets.stage")[0]?.params).toEqual({
      projectId: "p1",
      name: "Draft.script.json",
      contentType: "application/json"
    });
    expect(files.written.get("/staging/handle-1")).toBe(expectedText);
    expect(daemon.publishedFiles).toEqual([
      {
        publish: "/proj/Scripts/Draft.script.json",
        staged: "handle-1",
        expectHash: prevHash
      }
    ]);
    const writtenRow = daemon.objects.get("script:sc1");
    expect(writtenRow?.file_hash).toBe(expectedHash);
    expect(writtenRow?.file_error).toBeNull();
  });

  it("discards staged file and surfaces conflict when the changed project file on disk is invalid JSON", async () => {
    const daemon = new FakeDaemon();
    const prevHash = "1".repeat(64);
    seedScript(daemon, { file_path: "Scripts/Draft.script.json", file_hash: prevHash });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.fileHashes.set("/proj/Scripts/Draft.script.json", "2".repeat(64));
    const files = capturingFiles();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    let caught: unknown;
    try {
      await required(store.updateScript, "updateScript")({
        userId: OWNER,
        id: "sc1",
        name: "Updated",
        baseUpdatedAt: BASE_TIME
      });
    } catch (error) {
      caught = error;
    }
    expect(codeOf(caught)).toBe("conflict");
    expect((caught as { details?: Record<string, unknown> }).details).toMatchObject({ reason: "file_changed" });
    expect(daemon.sent("assets.discard").map((entry) => entry.params)).toEqual([{ handle: "handle-1" }]);
    expect(daemon.staged.size).toBe(0);
    expect(daemon.emittedEvents).toHaveLength(0);
  });

  it("TSA7: adopts validated external disk edit when saving a name-only script update", async () => {
    const daemon = new FakeDaemon();
    const diskDoc = {
      cast: [{ id: "sp1", name: "Disk Speaker" }],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "Edited externally", takes: [] }] }]
    };
    const diskText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: "sc1", document: diskDoc }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");
    seedScript(daemon, { file_path: "Scripts/Draft.script.json", file_hash: "1".repeat(64) });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.fileHashes.set("/proj/Scripts/Draft.script.json", diskHash);

    const files = capturingFiles();
    files.readFile = async () => new TextEncoder().encode(diskText);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const updated = await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      name: "Renamed In App",
      baseUpdatedAt: BASE_TIME
    });

    expect(updated).toMatchObject({
      id: "sc1",
      name: "Renamed In App",
      document: diskDoc
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
    expect(daemon.publishedFiles).toEqual([
      { publish: "/proj/Scripts/Draft.script.json", staged: "handle-2", expectHash: diskHash }
    ]);
  });

  it("returns null when the script row does not exist", async () => {
    const daemon = new FakeDaemon();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES)
    });
    expect(await required(store.updateScript, "updateScript")({ userId: OWNER, id: "missing", name: "X" })).toBeNull();
    expect(daemon.sent("rows.write")).toHaveLength(0);
  });

  it("falls back to documents.save when store.generic.v1 or rows.replace_refs.v1 is absent", async () => {
    for (const caps of [["documents.core.v1"], ["store.generic.v1", "documents.core.v1"]]) {
      const daemon = seeded();
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(caps),
        newId: () => MUTATION_ID
      });
      await required(store.updateScript, "updateScript")({
        userId: OWNER,
        id: "script",
        name: "Legacy",
        baseUpdatedAt: "2026-01-01T00:00:00.000Z"
      });
      expect(daemon.sent("documents.save")).toHaveLength(1);
      expect(daemon.sent("rows.write")).toHaveLength(0);
    }
  });

  it("TSA6: allocates first .script.json path and publishes file when file_path is null in a folder-backed project", async () => {
    const daemon = new FakeDaemon();
    // Another script in the same project already uses Scripts/Episode 1.script.json
    seedScript(daemon, {
      id: "sc-existing",
      name: "Episode 1",
      file_path: "Scripts/Episode 1.script.json",
      file_hash: "9".repeat(64)
    });
    seedScript(daemon, {
      id: "sc1",
      name: "Episode 1",
      file_path: null,
      file_hash: null
    });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    const files = capturingFiles();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const doc = {
      cast: [{ id: "sp1", name: "Host" }],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "Welcome", takes: [] }] }]
    };
    const expectedText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: "sc1", document: doc }, null, 2)}\n`;
    const expectedHash = createHash("sha256").update(expectedText).digest("hex");

    await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      name: "Episode 1",
      document: doc,
      baseUpdatedAt: BASE_TIME
    });

    expect(daemon.publishedFiles).toEqual([
      {
        publish: "/proj/Scripts/Episode 1-2.script.json",
        staged: "handle-1",
        expectHash: null
      }
    ]);
    const writtenRow = daemon.objects.get("script:sc1");
    expect(writtenRow?.file_path).toBe("Scripts/Episode 1-2.script.json");
    expect(writtenRow?.file_hash).toBe(expectedHash);
    expect(writtenRow?.file_error).toBeNull();
  });

  it("TSA6: propagates project lookup failures and refuses row-only fallback when project folder is inaccessible or missing workspace metadata", async () => {
    // 1. Project lookup RPC failure (not_found or offline) must propagate without writing the row.
    for (const failCode of ["offline", "internal", "not_found"]) {
      const daemon = new FakeDaemon();
      seedScript(daemon, { file_path: null, file_hash: null });
      const call: typeof daemon.call = async (method, params, payload) => {
        if (method === "rows.get" && params?.kind === "project") {
          throw Object.assign(new Error(`project lookup ${failCode}`), { code: failCode });
        }
        return daemon.call(method, params, payload);
      };
      const store = createDaemonStore(call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(),
        newId: () => MUTATION_ID,
        now: () => NOW
      });
      await expect(
        required(store.updateScript, "updateScript")({
          userId: OWNER,
          id: "sc1",
          name: "Should Not Fallback",
          baseUpdatedAt: BASE_TIME
        })
      ).rejects.toMatchObject({ code: failCode });
      expect(daemon.sent("rows.write")).toHaveLength(0);
    }

    // 2. Project with an inaccessible local folder must fail instead of falling through to row-only save.
    {
      const daemon = new FakeDaemon();
      seedScript(daemon, { file_path: "Scripts/Draft.script.json", file_hash: "1".repeat(64) });
      daemon.objects.set("project:p1", {
        id: "p1",
        workspace_id: "ws1",
        folder: { workspace_id: "ws1", path: "/offline/project", is_accessible: false }
      });
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(),
        newId: () => MUTATION_ID,
        now: () => NOW
      });
      await expect(
        required(store.updateScript, "updateScript")({
          userId: OWNER,
          id: "sc1",
          name: "Inaccessible Folder",
          baseUpdatedAt: BASE_TIME
        })
      ).rejects.toMatchObject({ code: "not_found" });
      expect(daemon.sent("rows.write")).toHaveLength(0);
    }

    // 3. Project with workspace_id but missing folder metadata must fail instead of row-only save.
    {
      const daemon = new FakeDaemon();
      seedScript(daemon, { file_path: null, file_hash: null });
      daemon.objects.set("project:p1", { id: "p1", workspace_id: "ws-missing" });
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(),
        newId: () => MUTATION_ID,
        now: () => NOW
      });
      await expect(
        required(store.updateScript, "updateScript")({
          userId: OWNER,
          id: "sc1",
          name: "Missing Workspace Folder",
          baseUpdatedAt: BASE_TIME
        })
      ).rejects.toMatchObject({ code: "not_found" });
      expect(daemon.sent("rows.write")).toHaveLength(0);
    }

    // 4. Personal project stored under a UUID with kind="personal" resolves via rows.list.
    {
      const daemon = new FakeDaemon();
      seedScript(daemon, { project_id: "default", file_path: null, file_hash: null });
      daemon.objects.set("project:personal-uuid", {
        id: "personal-uuid",
        kind: "personal",
        workspace_id: "ws-personal",
        folder: { workspace_id: "ws-personal", path: "/personal", is_accessible: false }
      });
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(),
        newId: () => MUTATION_ID,
        now: () => NOW
      });
      await expect(
        required(store.updateScript, "updateScript")({
          userId: OWNER,
          id: "sc1",
          name: "Personal Folder Offline",
          baseUpdatedAt: BASE_TIME
        })
      ).rejects.toMatchObject({ code: "not_found" });
      expect(daemon.sent("rows.write")).toHaveLength(0);
    }

    // 5. Confirmed folderless projects (no workspace_id/folder, or virtual workspace) still perform row-only save.
    for (const projRow of [
      { id: "p1", name: "Folderless" },
      { id: "p1", name: "Virtual", folder: { path: "virtual://p1", is_accessible: false } }
    ]) {
      const daemon = new FakeDaemon();
      seedScript(daemon, { file_path: null, file_hash: null });
      daemon.objects.set("project:p1", projRow);
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(),
        newId: () => MUTATION_ID,
        now: () => NOW
      });
      const saved = await required(store.updateScript, "updateScript")({
        userId: OWNER,
        id: "sc1",
        name: "Row Only OK",
        baseUpdatedAt: BASE_TIME
      });
      expect(saved).toMatchObject({ id: "sc1", name: "Row Only OK" });
      expect(daemon.sent("rows.write")).toHaveLength(1);
      expect(daemon.sent("assets.stage")).toHaveLength(0);
    }
  });

  it("TSA7: recovers from file_changed by reading, validating, merging disk edits, and retrying with observed hash", async () => {
    const daemon = new FakeDaemon();
    const baseDoc = {
      cast: [{ id: "sp1", name: "Narrator" }],
      sections: [
        {
          id: "sec1",
          lines: [
            { id: "l1", text: "Original line 1", takes: [] },
            { id: "l2", text: "Original line 2", takes: [] }
          ]
        }
      ]
    };
    const diskDoc = {
      cast: [{ id: "sp1", name: "Narrator" }],
      sections: [
        {
          id: "sec1",
          lines: [
            { id: "l1", text: "Edited on disk", takes: [] },
            { id: "l2", text: "Original line 2", takes: [] }
          ]
        }
      ]
    };
    const incomingDoc = {
      cast: [{ id: "sp1", name: "Narrator" }],
      sections: [
        {
          id: "sec1",
          lines: [
            { id: "l1", text: "Original line 1", takes: [] },
            { id: "l2", text: "Edited in app", takes: [] }
          ]
        }
      ]
    };
    const mergedDoc = {
      cast: [{ id: "sp1", name: "Narrator" }],
      sections: [
        {
          id: "sec1",
          lines: [
            { id: "l1", text: "Edited on disk", takes: [] },
            { id: "l2", text: "Edited in app", takes: [] }
          ]
        }
      ]
    };

    const diskText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: "sc1", document: diskDoc }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");
    const prevHash = "1".repeat(64);
    seedScript(daemon, {
      document: JSON.stringify(baseDoc),
      file_path: "Scripts/Draft.script.json",
      file_hash: prevHash
    });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.fileHashes.set("/proj/Scripts/Draft.script.json", diskHash);

    const files = capturingFiles();
    files.readFile = async (path: string) => {
      expect(path).toBe("/proj/Scripts/Draft.script.json");
      return new TextEncoder().encode(diskText);
    };
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    const updated = await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "sc1",
      name: "Merged Script",
      document: incomingDoc,
      baseUpdatedAt: BASE_TIME
    });

    expect(updated).toMatchObject({
      id: "sc1",
      name: "Merged Script",
      document: mergedDoc
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
    expect(daemon.sent("assets.discard")).toHaveLength(1);
    expect(daemon.publishedFiles).toEqual([
      {
        publish: "/proj/Scripts/Draft.script.json",
        staged: "handle-2",
        expectHash: diskHash
      }
    ]);
    expect(daemon.emittedEvents).toHaveLength(1);
  });

  it("TSA7: surfaces conflict when external disk edits conflict with incoming document edits", async () => {
    const daemon = new FakeDaemon();
    const baseDoc = {
      cast: [],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "Base", takes: [] }] }]
    };
    const diskDoc = {
      cast: [],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "Disk edit", takes: [] }] }]
    };
    const incomingDoc = {
      cast: [],
      sections: [{ id: "sec1", lines: [{ id: "l1", text: "App edit", takes: [] }] }]
    };
    const diskText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: "sc1", document: diskDoc }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");
    seedScript(daemon, {
      document: JSON.stringify(baseDoc),
      file_path: "Scripts/Draft.script.json",
      file_hash: "1".repeat(64)
    });
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.fileHashes.set("/proj/Scripts/Draft.script.json", diskHash);

    const files = capturingFiles();
    files.readFile = async () => new TextEncoder().encode(diskText);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    await expect(
      required(store.updateScript, "updateScript")({
        userId: OWNER,
        id: "sc1",
        document: incomingDoc,
        baseUpdatedAt: BASE_TIME
      })
    ).rejects.toMatchObject({ code: "conflict" });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.emittedEvents).toHaveLength(0);
  });

  it("TSA8: daemonStoreOf reads client.capabilities dynamically across reconnects while preserving explicit overrides", async () => {
    const daemon = seeded();
    seedScript(daemon, { id: "script", updated_at: "2026-01-01T00:00:00.000Z" });
    let activeCaps: ReadonlySet<string> = new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]);
    const liveClient = {
      get capabilities(): ReadonlySet<string> {
        return activeCaps;
      },
      async call(method: string, params?: unknown, payload?: Uint8Array) {
        const body = payload && payload.byteLength > 0 ? JSON.parse(new TextDecoder().decode(payload)) : undefined;
        const reply = await daemon.call(method, (params ?? {}) as Row, body);
        return {
          result: reply.result,
          payload: reply.payload !== undefined ? new TextEncoder().encode(JSON.stringify(reply.payload)) : undefined
        };
      }
    };

    const store = daemonStoreOf(liveClient, OWNER, {
      files: capturingFiles(),
      newId: () => MUTATION_ID,
      now: () => NOW
    });

    // First call sees store.generic.v1 + rows.replace_refs.v1 -> uses rows.write
    await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "script",
      name: "Via Generic",
      baseUpdatedAt: "2026-01-01T00:00:00.000Z"
    });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.sent("documents.save")).toHaveLength(0);

    // Client reconnects to an older daemon lacking rows.replace_refs.v1
    activeCaps = new Set(["store.generic.v1", "documents.core.v1"]);
    await required(store.updateScript, "updateScript")({
      userId: OWNER,
      id: "script",
      name: "Via Legacy",
      baseUpdatedAt: "2026-01-01T00:00:00.000Z"
    });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.sent("documents.save")).toHaveLength(1);

    // Explicit capabilities override stays pinned even if client.capabilities changes
    const pinned = daemonStoreOf(liveClient, OWNER, {
      files: capturingFiles(),
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      newId: () => "b".repeat(32),
      now: () => new Date("2026-03-01T10:05:00.000Z")
    });
    await required(pinned.updateScript, "updateScript")({
      userId: OWNER,
      id: "script",
      name: "Pinned Generic",
      baseUpdatedAt: NEXT_ISO
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
  });
});

describe("T5 document writers over rows.write + replaceRefs", () => {
  const BASE_TIME = "2026-02-01T00:00:00.000Z";
  const NOW = new Date("2026-03-01T10:00:00.000Z");
  const NEXT_ISO = NOW.toISOString();

  function makeIds(): () => string {
    let counter = 0;
    return () => (++counter).toString(16).padStart(32, "0");
  }

  function capturingFiles(disk: Map<string, Uint8Array> = new Map()): DaemonStoreFiles & { written: Map<string, Uint8Array> } {
    const written = new Map<string, Uint8Array>();
    return {
      written,
      async copyFile() {},
      async writeStream(target, stream) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream) chunks.push(chunk);
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        written.set(target, out);
      },
      async readFile(path) {
        const found = disk.get(path);
        if (!found) {
          const err = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        }
        return found;
      },
      async listDir() {
        return [];
      }
    };
  }

  it("updateStoryboard writes via rows.write + replaceRefs + project file + bounded ops and recovers from file_changed", async () => {
    const daemon = new FakeDaemon();
    const assetA = "a".repeat(32);
    const assetB = "b".repeat(32);
    const makeStoryboardDoc = (shot1Action: string, shot2Action: string, shot2Asset?: string) => ({
      screenplay: {
        type: "screenplay",
        id: "sp1",
        title: "Board",
        shots: [
          {
            type: "shot",
            id: "shot1",
            index: 0,
            action: shot1Action,
            status: "done",
            keyframe: { type: "image", asset_id: assetA }
          },
          {
            type: "shot",
            id: "shot2",
            index: 1,
            action: shot2Action,
            status: "pending",
            ...(shot2Asset ? { keyframe: { type: "image", asset_id: shot2Asset } } : {})
          }
        ]
      },
      shots: [
        {
          type: "shot",
          id: "shot1",
          index: 0,
          action: shot1Action,
          status: "done",
          keyframe: { type: "image", asset_id: assetA }
        },
        {
          type: "shot",
          id: "shot2",
          index: 1,
          action: shot2Action,
          status: "pending",
          ...(shot2Asset ? { keyframe: { type: "image", asset_id: shot2Asset } } : {})
        }
      ],
      brief: "Product launch spot",
      style: "cinematic",
      aspectRatio: "16:9",
      directorModel: { type: "language_model", id: "claude-sonnet", provider: "anthropic" },
      imageModel: { type: "image_model", id: "flux", provider: "fal" },
      videoModel: { type: "video_model", id: "veo", provider: "google" }
    });
    const baseDoc = makeStoryboardDoc("Opening", "Middle");
    const diskDoc = makeStoryboardDoc("Opening (disk)", "Middle");
    const incomingDoc = makeStoryboardDoc("Opening", "Edited in app", assetB);
    const diskText = `${JSON.stringify({ format: "nodetool.storyboard", version: 1, id: "sb1", document: diskDoc }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");

    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("storyboard:sb1", {
      id: "sb1",
      user_id: OWNER,
      project_id: "p1",
      name: "Board",
      document: JSON.stringify(baseDoc),
      timeline_id: null,
      file_path: "Storyboards/Board.storyboard.json",
      file_hash: "1".repeat(64),
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Storyboards/Board.storyboard.json", diskHash);

    const disk = new Map<string, Uint8Array>([
      ["/proj/Storyboards/Board.storyboard.json", new TextEncoder().encode(diskText)]
    ]);
    const files = capturingFiles(disk);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: makeIds(),
      now: () => NOW
    });

    const ops = [{ tool: "storyboard.setShot", input: { id: "shot2" } }];
    const saved = await required(store.updateStoryboard, "updateStoryboard")({
      userId: OWNER,
      id: "sb1",
      name: "Board v2",
      document: incomingDoc,
      baseUpdatedAt: BASE_TIME,
      ops
    });

    expect(saved).toMatchObject({
      id: "sb1",
      name: "Board v2",
      document: {
        shots: [
          expect.objectContaining({ id: "shot1", action: "Opening (disk)" }),
          expect.objectContaining({ id: "shot2", action: "Edited in app" })
        ]
      }
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
    expect(daemon.sent("assets.discard")).toHaveLength(1);
    expect(daemon.replacedRefs).toHaveLength(1);
    expect(daemon.replacedRefs[0]).toMatchObject({
      replaceRefs: "storyboard",
      documentId: "sb1",
      scopes: ["viewer", "editor"]
    });
    expect(daemon.replacedRefs[0]?.refs).toEqual([assetA, assetB]);
    expect(daemon.emittedEvents[0]).toMatchObject({
      kind: "storyboard",
      id: "sb1",
      projectId: "p1",
      change: "updated",
      ops
    });
    expect(daemon.publishedFiles).toEqual([
      { publish: "/proj/Storyboards/Board.storyboard.json", staged: "handle-2", expectHash: diskHash }
    ]);
  });

  it("reconnect downgrade mid-staging discards staged handle and falls back to documents.save; offline does not", async () => {
    const minimalBoard = {
      screenplay: { type: "screenplay", id: "sp1", title: "Board", shots: [] },
      shots: [],
      brief: "Test",
      style: "clean",
      aspectRatio: "16:9",
      directorModel: { type: "language_model", id: "claude", provider: "anthropic" },
      imageModel: { type: "image_model", id: "flux", provider: "fal" },
      videoModel: { type: "video_model", id: "veo", provider: "google" }
    };
    // 1. Mid-flight missing_capability -> discards staged file and falls back to documents.save.
    {
      const daemon = new FakeDaemon();
      daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
      daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
      daemon.objects.set("storyboard:sb1", {
        id: "sb1",
        user_id: OWNER,
        project_id: "p1",
        name: "Board",
        document: JSON.stringify(minimalBoard),
        file_path: "Storyboards/Board.storyboard.json",
        file_hash: "1".repeat(64),
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
      daemon.documents.set("storyboard:sb1", { id: "sb1", name: "Board", updatedAt: BASE_TIME });

      // Drop rows.replace_refs.v1 right after assets.stage runs (simulating reconnect to an older daemon).
      const call: typeof daemon.call = async (method, params, payload, options) => {
        const res = await daemon.call(method, params, payload, options);
        if (method === "assets.stage") {
          daemon.capabilities = new Set(["store.generic.v1", "documents.core.v1"]);
        }
        return res;
      };
      const store = createDaemonStore(call, OWNER, {
        supports: (cap) => daemon.capabilities?.has(cap) ?? false,
        files: capturingFiles(),
        newId: makeIds(),
        now: () => NOW
      });

      const saved = await required(store.updateStoryboard, "updateStoryboard")({
        userId: OWNER,
        id: "sb1",
        name: "Downgraded",
        document: minimalBoard,
        baseUpdatedAt: BASE_TIME
      });
      expect(saved).toMatchObject({ id: "sb1", name: "Downgraded" });
      expect(daemon.sent("assets.discard")).toHaveLength(1);
      expect(daemon.staged.size).toBe(0);
      expect(daemon.sent("documents.save")).toHaveLength(1);
    }

    // 2. offline (outcome_unknown) must NEVER fall back to documents.save.
    {
      const daemon = new FakeDaemon();
      daemon.objects.set("storyboard:sb1", {
        id: "sb1",
        user_id: OWNER,
        project_id: "p1",
        name: "Board",
        document: JSON.stringify({ shots: [] }),
        file_path: null,
        file_hash: null,
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
      daemon.documents.set("storyboard:sb1", { id: "sb1", name: "Board", updatedAt: BASE_TIME });
      const call: typeof daemon.call = async (method, params, payload, options) => {
        if (method === "rows.write") {
          throw Object.assign(new Error("connection lost"), { code: "offline", details: { subject: "outcome_unknown" } });
        }
        return daemon.call(method, params, payload, options);
      };
      const store = createDaemonStore(call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        newId: makeIds(),
        now: () => NOW
      });

      await expect(
        required(store.updateStoryboard, "updateStoryboard")({
          userId: OWNER,
          id: "sb1",
          name: "Lost",
          baseUpdatedAt: BASE_TIME
        })
      ).rejects.toMatchObject({ code: "offline" });
      expect(daemon.sent("documents.save")).toHaveLength(0);
    }
  });

  it("updateTimelineSequence & saveTimelineDocument write via rows.write + replaceRefs, preserve templateId/source, compute duration_ms, guard schema_version, and emit keepPrevious", async () => {
    const daemon = new FakeDaemon();
    const assetA = "c".repeat(32);
    const track1 = { id: "t1", name: "Video", type: "video", index: 0, visible: true, locked: false };
    const makeClip = (id: string, startMs: number, durationMs: number) => ({
      id,
      trackId: "t1",
      name: id,
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: [],
      currentAssetId: assetA,
      startMs,
      durationMs
    });
    const existingDoc = {
      templateId: "tpl-1",
      source: { kind: "storyboard", id: "sb-1" },
      tracks: [track1],
      clips: [makeClip("c1", 0, 2500)],
      markers: []
    };
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("timeline:tl1", {
      id: "tl1",
      user_id: OWNER,
      project_id: "p1",
      name: "Cut 1",
      fps: 30,
      width: 1920,
      height: 1080,
      duration_ms: 2500,
      document: JSON.stringify(existingDoc),
      schema_version: 2,
      last_writer_instance: "1".repeat(32),
      file_path: "Timelines/Cut 1.timeline.json",
      file_hash: "1".repeat(64),
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Timelines/Cut 1.timeline.json", "1".repeat(64));

    const files = capturingFiles();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: makeIds(),
      now: () => NOW
    });

    // 1. schema_version downgrade on a document write is rejected before writing.
    await expect(
      required(store.updateTimelineSequence, "updateTimelineSequence")({
        userId: OWNER,
        id: "tl1",
        sequence: {
          name: "Cut 1",
          document: {
            tracks: [track1],
            clips: [],
            markers: []
          },
          schemaVersion: 1
        } as unknown as Record<string, unknown>,
        baseUpdatedAt: BASE_TIME
      })
    ).rejects.toMatchObject({ code: "schema_downgrade" });
    expect(daemon.sent("rows.write")).toHaveLength(0);

    // 2. Valid update preserves templateId/source, recomputes duration_ms (1000 + 4500 = 5500),
    //    records keepPrevious (other_writer), emits replaceRefs, and publishes Timelines/Cut 1.timeline.json.
    daemon.objects.get("timeline:tl1")!.schema_version = 1;
    const saved = await required(store.updateTimelineSequence, "updateTimelineSequence")({
      userId: OWNER,
      id: "tl1",
      sequence: {
        name: "Cut 1",
        document: {
          tracks: [track1],
          clips: [makeClip("c1", 0, 2500), makeClip("c2", 1000, 4500)],
          markers: []
        },
        schemaVersion: 1,
        editingInstance: "f".repeat(32)
      } as unknown as Record<string, unknown>,
      baseUpdatedAt: BASE_TIME
    });

    expect(saved).toMatchObject({
      id: "tl1",
      durationMs: 5500,
      templateId: "tpl-1",
      source: { kind: "storyboard", id: "sb-1" }
    });
    expect(daemon.keptPrevious).toHaveLength(1);
    expect(daemon.keptPrevious[0]).toMatchObject({ kind: "timeline", id: "tl1", mode: "other_writer" });
    expect(daemon.replacedRefs).toHaveLength(1);
    expect(daemon.replacedRefs[0]).toMatchObject({ replaceRefs: "timeline", documentId: "tl1" });
    expect(daemon.publishedFiles[0]).toMatchObject({
      publish: "/proj/Timelines/Cut 1.timeline.json",
      expectHash: "1".repeat(64)
    });

    // 3. saveTimelineDocument returns { ok: false, error: "conflict" } on stale baseUpdatedAt
    //    and { ok: false, error: "not_found" } when missing.
    const conflict = await required(store.saveTimelineDocument, "saveTimelineDocument")({
      userId: OWNER,
      id: "tl1",
      document: {
        tracks: [track1],
        clips: [],
        markers: []
      },
      baseUpdatedAt: BASE_TIME
    });
    expect(conflict).toEqual({ ok: false, error: "conflict" });

    const missing = await required(store.saveTimelineDocument, "saveTimelineDocument")({
      userId: OWNER,
      id: "tl-missing",
      document: { tracks: [], clips: [], markers: [] },
      baseUpdatedAt: BASE_TIME
    });
    expect(missing).toEqual({ ok: false, error: "not_found" });
  });

  it("updateWorkflow writes via rows.write + replaceRefs + project file + file_changed merge, and falls back on cross-project move", async () => {
    const daemon = new FakeDaemon();
    const assetId = "d".repeat(32);
    const baseGraph = {
      nodes: [
        { id: "n1", type: "nodetool.input.ImageInput", data: { value: { asset_id: assetId } } },
        { id: "n2", type: "nodetool.constant.String", data: { value: "base" } }
      ],
      edges: []
    };
    const diskGraph = {
      nodes: [
        { id: "n1", type: "nodetool.input.ImageInput", data: { value: { asset_id: assetId } } },
        { id: "n2", type: "nodetool.constant.String", data: { value: "disk" } }
      ],
      edges: []
    };
    const incomingGraph = {
      nodes: [
        { id: "n1", type: "nodetool.input.ImageInput", data: { value: { asset_id: assetId } } },
        { id: "n2", type: "nodetool.constant.String", data: { value: "base" } },
        { id: "n3", type: "nodetool.constant.String", data: { value: "added-in-app" } }
      ],
      edges: []
    };
    const diskText = `${JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf1",
      name: "Flow",
      description: "",
      tags: [],
      graph: diskGraph,
      settings: null,
      app_doc: null
    }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");

    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("workflow:wf1", {
      id: "wf1",
      user_id: OWNER,
      project_id: "p1",
      name: "Flow",
      description: "",
      tags: [],
      graph: baseGraph,
      settings: null,
      app_doc: null,
      schema_version: 1,
      last_writer_instance: "peer-a",
      file_path: "Workflows/Flow.workflow.json",
      file_hash: "1".repeat(64),
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Workflows/Flow.workflow.json", diskHash);

    const disk = new Map<string, Uint8Array>([
      ["/proj/Workflows/Flow.workflow.json", new TextEncoder().encode(diskText)]
    ]);
    const files = capturingFiles(disk);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: makeIds(),
      now: () => NOW
    });

    const saved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf1",
      patch: {
        name: "Flow v2",
        graph: incomingGraph,
        tags: ["demo"],
        expected_updated_at: BASE_TIME
      }
    });

    expect(saved).toMatchObject({
      id: "wf1",
      name: "Flow v2",
      tags: ["demo"],
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "n2", data: { value: "disk" } }),
          expect.objectContaining({ id: "n3", data: { value: "added-in-app" } })
        ])
      }
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
    expect(daemon.replacedRefs).toHaveLength(1);
    expect(daemon.replacedRefs[0]).toMatchObject({ replaceRefs: "workflow", documentId: "wf1" });
    expect(daemon.publishedFiles[0]).toMatchObject({
      publish: "/proj/Workflows/Flow.workflow.json",
      expectHash: diskHash
    });

    // Cross-project move on v2 (without documents.core.v1) relocates atomically over rows.write.
    daemon.objects.set("project:p2", {
      id: "p2",
      user_id: OWNER,
      name: "Project 2",
      kind: "",
      deleted_at: null,
      folder: { path: "/proj2", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    const currentWfRow = daemon.objects.get("workflow:wf1")!;
    const currentWfHash = String(currentWfRow.file_hash ?? "");
    const movedFileText = JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf1",
      description: "v1",
      tags: ["demo"],
      run_mode: "workflow",
      settings: {},
      graph: currentWfRow.graph
    });
    disk.set("/proj/Workflows/Flow.workflow.json", new TextEncoder().encode(movedFileText));
    const movedFileHash = createHash("sha256").update(movedFileText).digest("hex");
    currentWfRow.file_hash = movedFileHash;
    daemon.fileHashes.set("/proj/Workflows/Flow.workflow.json", movedFileHash);
    expect(currentWfHash.length).toBeGreaterThan(0);
    const moved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf1",
      patch: {
        project_id: "p2",
        expected_updated_at: NEXT_ISO
      }
    });
    expect(moved?.project_id).toBe("p2");
    expect(daemon.sent("documents.save")).toHaveLength(0);
    expect(daemon.publishedFiles.some((f) => String(f.publish).startsWith("/proj2/Workflows/"))).toBe(true);
    expect(daemon.removedFiles).toContainEqual({
      remove: "/proj/Workflows/Flow.workflow.json",
      expectHash: movedFileHash
    });

    // On a legacy v1 daemon advertising documents.core.v1, cross-project move falls back to documents.save.
    const v1Store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]),
      files,
      newId: makeIds(),
      now: () => NOW
    });
    daemon.documents.set("workflow:wf1", { id: "wf1", name: "Flow v2", updatedAt: String(moved?.updated_at ?? NEXT_ISO) });
    await required(v1Store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf1",
      patch: {
        project_id: "p1",
        expected_updated_at: String(moved?.updated_at ?? NEXT_ISO)
      }
    });
    expect(daemon.sent("documents.save")).toHaveLength(1);
  });

  it("updateImageDocument uses rows.write + replaceRefs when folderless or with sketchFile codec, and falls back when folder-backed without codec", async () => {
    const thumbId = "e".repeat(32);
    const makeSketchDoc = (layer1Name: string, layer2Name: string) => ({
      sketch: {
        version: 1,
        canvas: { width: 512, height: 512 },
        activeLayerId: "l1",
        layers: [
          { id: "l1", name: layer1Name, type: "raster", visible: true, locked: false },
          { id: "l2", name: layer2Name, type: "raster", visible: true, locked: false }
        ]
      },
      layerBindings: []
    });

    // 1. Folderless project -> direct rows.write + replaceRefs (including thumbnailAssetId ref).
    {
      const daemon = new FakeDaemon();
      const doc = makeSketchDoc("BG", "FG");
      daemon.objects.set("project:p1", { id: "p1", name: "Folderless" });
      daemon.objects.set("image_document:sk1", {
        id: "sk1",
        user_id: OWNER,
        project_id: "p1",
        name: "Sketch",
        width: 512,
        height: 512,
        document: JSON.stringify(doc),
        thumbnail_asset_id: null,
        file_path: null,
        file_hash: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: BASE_TIME
      });
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]),
        files: capturingFiles(),
        newId: makeIds(),
        now: () => NOW
      });

      const saved = await required(store.updateImageDocument, "updateImageDocument")({
        userId: OWNER,
        id: "sk1",
        name: "Sketch v2",
        document: doc,
        thumbnailAssetId: thumbId,
        expectedUpdatedAt: BASE_TIME
      });
      expect(saved).toMatchObject({ id: "sk1", name: "Sketch v2", thumbnailAssetId: thumbId });
      expect(daemon.sent("rows.write")).toHaveLength(1);
      expect(daemon.replacedRefs).toHaveLength(1);
      expect(daemon.replacedRefs[0]).toMatchObject({ replaceRefs: "sketch", documentId: "sk1" });
      expect(daemon.replacedRefs[0]?.refs).toContain(thumbId);
    }

    // 2. Folder-backed WITH sketchFile codec -> encodes, stages, publishes .sketch.ora, and merges on file_changed.
    {
      const daemon = new FakeDaemon();
      const baseDoc = makeSketchDoc("BG", "FG");
      const diskDoc = makeSketchDoc("BG (disk)", "FG");
      const incomingDoc = makeSketchDoc("BG", "FG (app)");
      const sketchFile: SketchFileCodec = {
        async encode(jsonText) {
          return new TextEncoder().encode(jsonText);
        },
        async decode(bytes) {
          return new TextDecoder().decode(bytes);
        }
      };
      const diskEnvelope = `${JSON.stringify({ format: "nodetool.sketch", version: 1, id: "sk1", document: diskDoc }, null, 2)}\n`;
      const diskBytes = await sketchFile.encode(diskEnvelope);
      const diskHash = createHash("sha256").update(diskBytes).digest("hex");

      daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
      daemon.objects.set("image_document:sk1", {
        id: "sk1",
        user_id: OWNER,
        project_id: "p1",
        name: "Sketch",
        width: 512,
        height: 512,
        document: JSON.stringify(baseDoc),
        thumbnail_asset_id: null,
        file_path: "Sketches/Sketch.sketch.ora",
        file_hash: "1".repeat(64),
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: BASE_TIME
      });
      daemon.fileHashes.set("/proj/Sketches/Sketch.sketch.ora", diskHash);

      const disk = new Map<string, Uint8Array>([["/proj/Sketches/Sketch.sketch.ora", diskBytes]]);
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(disk),
        sketchFile,
        newId: makeIds(),
        now: () => NOW
      });

      const saved = await required(store.updateImageDocument, "updateImageDocument")({
        userId: OWNER,
        id: "sk1",
        document: incomingDoc,
        expectedUpdatedAt: BASE_TIME
      });
      expect(saved).toMatchObject({
        id: "sk1",
        document: {
          sketch: {
            layers: [
              expect.objectContaining({ id: "l1", name: "BG (disk)" }),
              expect.objectContaining({ id: "l2", name: "FG (app)" })
            ]
          }
        }
      });
      expect(daemon.sent("rows.write")).toHaveLength(2);
      expect(daemon.publishedFiles[0]).toMatchObject({
        publish: "/proj/Sketches/Sketch.sketch.ora",
        expectHash: diskHash
      });
    }

    // 3. Folder-backed WITHOUT sketchFile codec -> falls back cleanly to documents.save.
    {
      const daemon = new FakeDaemon();
      const doc = makeSketchDoc("BG", "FG");
      daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
      daemon.objects.set("image_document:sk1", {
        id: "sk1",
        user_id: OWNER,
        project_id: "p1",
        name: "Sketch",
        width: 512,
        height: 512,
        document: JSON.stringify(doc),
        file_path: "Sketches/Sketch.sketch.ora",
        file_hash: "1".repeat(64),
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
      daemon.documents.set("image_document:sk1", { id: "sk1", name: "Sketch", updatedAt: BASE_TIME });
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]),
        files: capturingFiles(),
        newId: makeIds(),
        now: () => NOW
      });

      await required(store.updateImageDocument, "updateImageDocument")({
        userId: OWNER,
        id: "sk1",
        name: "Fallback Sketch",
        expectedUpdatedAt: BASE_TIME
      });
      expect(daemon.sent("rows.write")).toHaveLength(0);
      expect(daemon.sent("documents.save")).toHaveLength(1);
    }
  });
});

describe("T11 chat-turn & agent store methods", () => {
  const NOW = new Date("2026-03-01T12:00:00.000Z");

  function fullSetup() {
    const daemon = new FakeDaemon();
    let seq = 0;
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(["store.generic.v1", "sql.v1"]),
      newId: () => (++seq).toString(16).padStart(32, "0"),
      now: () => NOW
    });
    return { daemon, store };
  }

  it("exposes isLocal, setSetting, listSecretKeys, getStoredSecret (corrupt -> null), and tool rules", async () => {
    const { daemon, store } = fullSetup();
    expect(store.isLocal).toBe(true);

    await required(store.setSetting, "setSetting")({ userId: OWNER, key: "THEME", value: "dark" });
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "THEME" })).toBe("dark");

    daemon.secrets.set("Z_KEY", "z-val");
    daemon.secrets.set("A_KEY", "a-val");
    daemon.corruptSecrets.add("BROKEN_KEY");
    expect(await required(store.listSecretKeys, "listSecretKeys")({ userId: OWNER })).toEqual(["A_KEY", "Z_KEY"]);
    expect(await required(store.getStoredSecret, "getStoredSecret")({ userId: OWNER, key: "A_KEY" })).toBe("a-val");
    expect(await required(store.getStoredSecret, "getStoredSecret")({ userId: OWNER, key: "MISSING" })).toBeNull();
    expect(await required(store.getStoredSecret, "getStoredSecret")({ userId: OWNER, key: "BROKEN_KEY" })).toBeNull();
    await expect(required(store.getSecret, "getSecret")({ userId: OWNER, key: "BROKEN_KEY" })).rejects.toMatchObject({
      code: "corrupt"
    });

    expect(await required(store.listToolRules, "listToolRules")({ userId: OWNER })).toEqual([]);
    expect(
      await required(store.setToolRule, "setToolRule")({ userId: OWNER, name: "bash", rule: "always_allow" })
    ).toEqual(["bash"]);
    expect(await required(store.listToolRules, "listToolRules")({ userId: OWNER })).toEqual(["bash"]);
    expect(
      await required(store.setToolRule, "setToolRule")({ userId: OWNER, name: "bash", rule: "ask" })
    ).toEqual([]);
  });

  it("createCompactionRecord & setMessageTurnContext run over store.generic.v1 rows.write and are omitted without it", async () => {
    const bare = createDaemonStore(new FakeDaemon().call, OWNER);
    expect(bare.createCompactionRecord).toBeUndefined();
    expect(bare.setMessageTurnContext).toBeUndefined();

    const { daemon, store } = fullSetup();
    daemon.objects.set("thread:t1", { id: "t1", title: "Chat" });

    const created = await required(store.createCompactionRecord, "createCompactionRecord")({
      userId: OWNER,
      threadId: "t1",
      content: "Summary of earlier turns",
      tools: ["gmail_send"],
      createdAt: "2026-03-01T11:55:00.000Z"
    });
    expect(created).toMatchObject({
      thread_id: "t1",
      role: "user",
      content: "Summary of earlier turns",
      execution_event_type: "compaction",
      tools: ["gmail_send"],
      created_at: "2026-03-01T11:55:00.000Z"
    });
    expect(daemon.sent("rows.write")).toHaveLength(1);

    const updated = await required(store.setMessageTurnContext, "setMessageTurnContext")({
      userId: OWNER,
      id: created.id,
      turnContext: { mode: "plan", model: "claude" }
    });
    expect(updated).toBe(true);
    expect(daemon.objects.get(`message:${created.id}`)?.turn_context).toEqual({ mode: "plan", model: "claude" });

    const missing = await required(store.setMessageTurnContext, "setMessageTurnContext")({
      userId: OWNER,
      id: "missing-msg",
      turnContext: { mode: "plan" }
    });
    expect(missing).toBe(false);
  });

  it("memories CRUD and search run over sql.v1", async () => {
    const { store } = fullSetup();
    const createMemory = required(store.createMemory, "createMemory");
    const getMemory = required(store.getMemory, "getMemory");
    const listMemories = required(store.listMemories, "listMemories");
    const updateMemory = required(store.updateMemory, "updateMemory");
    const searchMemories = required(store.searchMemories, "searchMemories");
    const deleteMemory = required(store.deleteMemory, "deleteMemory");

    const m1 = await createMemory({
      userId: OWNER,
      threadId: "t1",
      kind: "preference",
      title: "100% dark_mode",
      content: "User prefers dark UI",
      resources: [{ type: "url", id: "https://example.com", name: "Docs" }]
    });
    const m2 = await createMemory({
      userId: OWNER,
      threadId: "t2",
      kind: "fact",
      title: "Timezone",
      content: "Lives in Berlin"
    });

    expect(await getMemory({ userId: OWNER, id: m1.id })).toMatchObject({
      id: m1.id,
      thread_id: "t1",
      kind: "preference",
      title: "100% dark_mode",
      resources: [{ type: "url", id: "https://example.com", name: "Docs" }]
    });
    expect(await listMemories({ userId: OWNER, limit: 10 })).toHaveLength(2);
    expect(await listMemories({ userId: OWNER, limit: 10, threadId: "t1" })).toEqual([
      expect.objectContaining({ id: m1.id })
    ]);
    expect(await listMemories({ userId: OWNER, limit: 10, kind: "fact" })).toEqual([
      expect.objectContaining({ id: m2.id })
    ]);

    // LIKE wildcard characters (% and _) are escaped cleanly.
    expect(await searchMemories({ userId: OWNER, query: "100% DARK_" })).toEqual([
      expect.objectContaining({ id: m1.id })
    ]);
    expect(await searchMemories({ userId: OWNER, query: "berlin", threadId: "t2" })).toEqual([
      expect.objectContaining({ id: m2.id })
    ]);

    const patched = await updateMemory({ userId: OWNER, id: m2.id, content: "Lives in Munich", resources: null });
    expect(patched).toMatchObject({ id: m2.id, content: "Lives in Munich", resources: null });
    expect(await updateMemory({ userId: OWNER, id: "nope", content: "x" })).toBeNull();

    expect(await deleteMemory({ userId: OWNER, id: m1.id })).toBe(true);
    expect(await deleteMemory({ userId: OWNER, id: m1.id })).toBe(false);
    expect(await getMemory({ userId: OWNER, id: m1.id })).toBeNull();
  });

  it("skills CRUD runs over sql.v1", async () => {
    const { store } = fullSetup();
    const createSkill = required(store.createSkill, "createSkill");
    const listSkills = required(store.listSkills, "listSkills");
    const getSkillByName = required(store.getSkillByName, "getSkillByName");
    const updateSkill = required(store.updateSkill, "updateSkill");
    const deleteSkill = required(store.deleteSkill, "deleteSkill");

    const s1 = await createSkill({
      userId: OWNER,
      name: "release-notes",
      description: "Write changelogs",
      content: "# Release Notes"
    });
    expect(await listSkills({ userId: OWNER })).toEqual([expect.objectContaining({ id: s1.id, name: "release-notes" })]);
    expect(await getSkillByName({ userId: OWNER, name: "release-notes" })).toMatchObject({ id: s1.id });
    expect(await getSkillByName({ userId: OWNER, name: "missing" })).toBeNull();

    const updated = await updateSkill({ userId: OWNER, id: s1.id, description: "Updated desc" });
    expect(updated).toMatchObject({ id: s1.id, name: "release-notes", description: "Updated desc" });
    expect(await updateSkill({ userId: OWNER, id: "missing", description: "x" })).toBeNull();

    expect(await deleteSkill({ userId: OWNER, id: s1.id })).toBe(true);
    expect(await deleteSkill({ userId: OWNER, id: s1.id })).toBe(false);
  });

  it("jobs createJob & updateJob run atomically over sql.v1 and suppress events on conflict/not_found", async () => {
    const { daemon, store } = fullSetup();
    const createJob = required(store.createJob, "createJob");
    const updateJob = required(store.updateJob, "updateJob");

    await createJob({
      userId: OWNER,
      job: {
        id: "job1",
        workflow_id: "wf1",
        project_id: "p1",
        status: "running",
        graph: { nodes: [], edges: [] },
        params: { a: 1 }
      }
    });
    expect(daemon.emittedEvents).toEqual([
      { kind: "job", id: "job1", projectId: "p1", change: "created", revision: { updatedAt: NOW.toISOString() } }
    ]);

    // Transition succeeds and emits an updated event.
    expect(
      await updateJob({
        userId: OWNER,
        id: "job1",
        set: { status: "completed", completed_at: NOW.toISOString(), cost: 0.42 },
        unlessStatus: ["cancelled", "completed"]
      })
    ).toEqual({ ok: true });
    expect(daemon.emittedEvents).toHaveLength(2);
    expect(daemon.emittedEvents[1]).toMatchObject({ kind: "job", id: "job1", change: "updated" });

    // Second transition blocked by unlessStatus -> returns conflict and emits NO new event.
    expect(
      await updateJob({
        userId: OWNER,
        id: "job1",
        set: { status: "failed", error: "late error" },
        unlessStatus: ["completed", "cancelled"]
      })
    ).toEqual({ ok: false, error: "conflict" });
    expect(daemon.emittedEvents).toHaveLength(2);

    // Missing job -> returns not_found and emits NO new event.
    expect(
      await updateJob({
        userId: OWNER,
        id: "job-missing",
        set: { status: "failed" }
      })
    ).toEqual({ ok: false, error: "not_found" });
    expect(daemon.emittedEvents).toHaveLength(2);
  });

  it("run traces register idempotently, verify source/parent ownership, enforce conflicts, dedupe parents, and redact/suppress errors on settle (W2-18)", async () => {
    const { daemon, store } = fullSetup();
    const registerRunTrace = required(store.registerRunTrace, "registerRunTrace");
    const getRunTrace = required(store.getRunTrace, "getRunTrace");
    const setRunTraceRoot = required(store.setRunTraceRoot, "setRunTraceRoot");
    const registerRunTraceParents = required(store.registerRunTraceParents, "registerRunTraceParents");
    const settleRunTrace = required(store.settleRunTrace, "settleRunTrace");

    // Seed owned source rows (chat message + workflow job) and a foreign message.
    daemon.seedSql(
      "INSERT INTO nodetool_messages (id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'user', 'hi', ?)",
      ["msg-1", OWNER, "t1", NOW.toISOString()]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_messages (id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'user', 'hi', ?)",
      ["msg-foreign", "other-user", "t-other", NOW.toISOString()]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_jobs (id, user_id, workflow_id, project_id, status, created_at, updated_at) VALUES (?, ?, ?, 'p1', 'running', ?, ?)",
      ["job-1", OWNER, "wf-1", NOW.toISOString(), NOW.toISOString()]
    );

    // Missing or foreign source rows are rejected with not_found.
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: { kind: "chat", sourceId: "msg-missing", origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: { kind: "chat", sourceId: "msg-foreign", origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "not_found" });

    // Missing parentRunId is rejected with not_found.
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: { kind: "chat", sourceId: "msg-1", parentRunId: "f".repeat(32), origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "not_found" });

    const root = await registerRunTrace({
      userId: OWNER,
      run: {
        kind: "chat",
        sourceId: "msg-1",
        origin: "agent",
        parents: [{ kind: "thread", id: "t1" }]
      }
    });
    // Idempotent duplicate registration returns the exact existing row.
    const dup = await registerRunTrace({
      userId: OWNER,
      run: { kind: "chat", sourceId: "msg-1", origin: "agent", parents: [] }
    });
    expect(dup.id).toBe(root.id);
    expect(dup.trace_id).toBe(root.trace_id);

    // Identity conflict (different id or traceId for existing (user, kind, sourceId)) is refused with conflict.
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: { kind: "chat", sourceId: "msg-1", id: "e".repeat(32), origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: { kind: "chat", sourceId: "msg-1", traceId: "d".repeat(32), origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "conflict" });

    // Child with mismatched traceId is refused with conflict.
    await expect(
      registerRunTrace({
        userId: OWNER,
        run: {
          kind: "workflow",
          sourceId: "job-1",
          parentRunId: root.id,
          traceId: "c".repeat(32),
          origin: "agent",
          parents: []
        }
      })
    ).rejects.toMatchObject({ code: "conflict" });

    // Child run inherits trace_id from parentRunId and derives workflow + job parents.
    const child = await registerRunTrace({
      userId: OWNER,
      run: {
        kind: "workflow",
        sourceId: "job-1",
        parentRunId: root.id,
        origin: "agent",
        parents: []
      }
    });
    expect(child.trace_id).toBe(root.trace_id);
    expect(child.parent_run_id).toBe(root.id);
    expect(child.parents).toEqual(
      expect.arrayContaining([
        { kind: "thread", id: "t1" },
        { kind: "message", id: "msg-1" },
        { kind: "workflow", id: "wf-1" },
        { kind: "job", id: "job-1" }
      ])
    );

    await setRunTraceRoot({ userId: OWNER, runId: root.id, spanId: "span-root" });
    await registerRunTraceParents({
      userId: OWNER,
      runId: root.id,
      parents: [
        { kind: "thread", id: "t1" },
        { kind: "project", id: "p1" }
      ]
    });
    const loadedRoot = await getRunTrace({ userId: OWNER, runId: root.id });
    expect(loadedRoot).toMatchObject({
      root_span_id: "span-root",
      parents: expect.arrayContaining([
        { kind: "thread", id: "t1" },
        { kind: "project", id: "p1" }
      ])
    });

    // Secret redaction on settle; subsequent settle is ignored because status is no longer 'running'.
    await settleRunTrace({
      userId: OWNER,
      runId: root.id,
      outcome: {
        status: "failed",
        costUsd: 0.15,
        error: "Auth failed with token sk-super-secret-value",
        secretValues: ["sk-super-secret-value"]
      }
    });
    await settleRunTrace({
      userId: OWNER,
      runId: root.id,
      outcome: { status: "completed", costUsd: 9.99 }
    });
    const settledRoot = await getRunTrace({ userId: OWNER, runId: root.id });
    expect(settledRoot).toMatchObject({
      status: "failed",
      cost_usd: 0.15,
      error: "Auth failed with token [REDACTED]"
    });

    // contentSuppressed clears error text on settle.
    await settleRunTrace({
      userId: OWNER,
      runId: child.id,
      outcome: { status: "failed", error: "private error", contentSuppressed: true }
    });
    expect(await getRunTrace({ userId: OWNER, runId: child.id })).toMatchObject({
      status: "failed",
      error: null
    });
  });

  it("W2-17: searchMemories returns [] on empty/whitespace queries and matches multi-word terms across title and content", async () => {
    const { daemon, store } = fullSetup();
    const createMemory = required(store.createMemory, "createMemory");
    const searchMemories = required(store.searchMemories, "searchMemories");

    const match = await createMemory({
      userId: OWNER,
      kind: "note",
      title: "Red frame",
      content: "Bought a vintage bicycle"
    });
    await createMemory({
      userId: OWNER,
      kind: "note",
      title: "Red car",
      content: "No two-wheeler here"
    });

    const queriesBefore = daemon.sent("sql.query").length;
    expect(await searchMemories({ userId: OWNER, query: "" })).toEqual([]);
    expect(await searchMemories({ userId: OWNER, query: "   \t\n  " })).toEqual([]);
    expect(daemon.sent("sql.query")).toHaveLength(queriesBefore);

    const found = await searchMemories({ userId: OWNER, query: "  red   BICYCLE " });
    expect(found.map((m) => m.id)).toEqual([match.id]);
  });

  it("W2-19: createChatMessage persists provider_session, agent_execution_id, turn_context, and execution_event_type over rows.write", async () => {
    const { daemon, store } = fullSetup();
    daemon.objects.set("thread:t1", { id: "t1", title: "Chat" });

    const created = await required(store.createChatMessage, "createChatMessage")({
      userId: OWNER,
      message: {
        thread_id: "t1",
        role: "assistant",
        content: "Running plan",
        agent_execution_id: "exec-42",
        execution_event_type: "status",
        provider_session: { provider: "anthropic", session_id: "sess-1" } as unknown as Record<string, unknown>,
        turn_context: [{ key: "phase", text: "planning" }],
        agent_mode: true,
        help_mode: false
      }
    });

    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.sent("messages.create")).toHaveLength(0);
    expect(created).toMatchObject({
      thread_id: "t1",
      role: "assistant",
      agent_execution_id: "exec-42",
      execution_event_type: "status",
      provider_session: { provider: "anthropic", session_id: "sess-1" },
      turn_context: [{ key: "phase", text: "planning" }],
      agent_mode: true,
      help_mode: false
    });
  });

  it("W2-5: listGenerations filters/pages rows and archiveProject/restoreProject toggle archived_at while protecting Personal", async () => {
    const { daemon, store } = fullSetup();
    daemon.tables.prediction.push(
      {
        id: "g1",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        status: "completed",
        capability: "image",
        thread_id: "t1",
        created_at: "2026-03-01T10:00:00.000Z",
        updated_at: "2026-03-01T10:00:00.000Z"
      },
      {
        id: "g2",
        user_id: OWNER,
        provider: "openai",
        model: "gpt-image",
        status: "running",
        capability: "image",
        thread_id: "t2",
        created_at: "2026-03-01T11:00:00.000Z",
        updated_at: "2026-03-01T11:00:00.000Z"
      }
    );

    const listGenerations = required(store.listGenerations, "listGenerations");
    const page1 = await listGenerations({ userId: OWNER, limit: 1 });
    expect(page1.generations.map((g) => g.id)).toEqual(["g2"]);
    expect(page1.next).toBeTruthy();
    const filtered = await listGenerations({ userId: OWNER, provider: "fal_ai", threadId: "t1" });
    expect(filtered.generations.map((g) => g.id)).toEqual(["g1"]);

    daemon.objects.set("project:p1", {
      id: "p1",
      name: "Work",
      kind: "project",
      archived_at: null,
      deleted_at: null,
      updated_at: "2026-02-01T00:00:00.000Z"
    });
    daemon.objects.set("project:p-personal", {
      id: "p-personal",
      name: "Personal",
      kind: "personal",
      archived_at: null,
      deleted_at: null,
      updated_at: "2026-02-01T00:00:00.000Z"
    });

    const archiveProject = required(store.archiveProject, "archiveProject");
    const restoreProject = required(store.restoreProject, "restoreProject");
    expect(await archiveProject({ userId: OWNER, id: "p-personal" })).toBeNull();
    const archived = await archiveProject({ userId: OWNER, id: "p1" });
    expect(archived?.archived_at).toBe(NOW.toISOString());
    const restored = await restoreProject({ userId: OWNER, id: "p1" });
    expect(restored?.archived_at).toBeNull();
  });
});

describe("Wave-2 Pass-2 T5 regressions (W2-8, W2-9, W2-10)", () => {
  const BASE_TIME = "2026-02-01T00:00:00.000Z";
  const NOW = new Date("2026-03-01T10:00:00.000Z");

  function makeIds(): () => string {
    let counter = 0;
    return () => (++counter).toString(16).padStart(32, "0");
  }

  function capturingFiles(disk: Map<string, Uint8Array> = new Map()): DaemonStoreFiles {
    return {
      async copyFile() {},
      async writeStream() {},
      async readFile(path) {
        const found = disk.get(path);
        if (!found) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
        return found;
      },
      async listDir() {
        return [];
      }
    };
  }

  it("W2-8: updateJsScript and updateApplication write over rows.write + replaceRefs + project files and guard application recipe", async () => {
    const daemon = new FakeDaemon();
    const assetId = "a".repeat(32);
    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("jsscript:js1", {
      id: "js1",
      user_id: OWNER,
      project_id: "p1",
      name: "Helper",
      document: JSON.stringify({ code: "export default 1;", description: "v1" }),
      file_path: "JsScripts/Helper.jsscript.json",
      file_hash: "1".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/JsScripts/Helper.jsscript.json", "1".repeat(64));
    daemon.objects.set("application:app1", {
      id: "app1",
      user_id: OWNER,
      project_id: "p1",
      name: "Mini App",
      description: "Base desc",
      document: JSON.stringify({ recipe: { id: "r1" }, widgets: [], banner: { asset_id: assetId } }),
      file_path: "Apps/Mini App.app.json",
      file_hash: "2".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Apps/Mini App.app.json", "2".repeat(64));

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: capturingFiles(),
      newId: makeIds(),
      now: () => NOW
    });

    const jsSaved = await required(store.updateJsScript, "updateJsScript")({
      userId: OWNER,
      id: "js1",
      name: "Helper v2",
      code: "export default 2;",
      baseUpdatedAt: BASE_TIME
    });
    expect(jsSaved).toMatchObject({ id: "js1", name: "Helper v2", document: { code: "export default 2;", description: "v1" } });
    expect(daemon.replacedRefs.some((r) => r.replaceRefs === "jsscript" && r.documentId === "js1")).toBe(true);
    expect(daemon.keptPrevious.some((k) => k.kind === "jsscript" && k.mode === "auto")).toBe(true);

    // Stripping protected recipe metadata from an application is refused before writing.
    await expect(
      required(store.updateApplication, "updateApplication")({
        userId: OWNER,
        id: "app1",
        document: { widgets: [] },
        baseUpdatedAt: BASE_TIME
      })
    ).rejects.toMatchObject({ code: "validation" });

    // Preserving recipe succeeds over rows.write + replaceRefs + Apps/*.app.json.
    const appSaved = await required(store.updateApplication, "updateApplication")({
      userId: OWNER,
      id: "app1",
      description: "Updated desc",
      document: { recipe: { id: "r1" }, widgets: [{ id: "w1" }], banner: { asset_id: assetId } },
      baseUpdatedAt: BASE_TIME
    });
    expect(appSaved).toMatchObject({ id: "app1", description: "Updated desc" });
    const appRef = daemon.replacedRefs.find((r) => r.replaceRefs === "application" && r.documentId === "app1");
    expect(appRef?.refs).toContain(assetId);
    expect(daemon.publishedFiles.some((f) => f.publish === "/proj/Apps/Mini App.app.json")).toBe(true);
  });

  it("W2-9: file_changed rejects conflicting external edits to timeline width and workflow metadata via 3-way comparison", async () => {
    // 1. Timeline width conflict: base=1920, disk=1280, incoming=3840 -> conflict (reason: file_changed, conflicts: ["width"])
    {
      const daemon = new FakeDaemon();
      const baseDoc = { tracks: [], clips: [], markers: [] };
      const diskText = `${JSON.stringify({ format: "nodetool.timeline", version: 1, id: "tl1", fps: 30, width: 1280, height: 1080, document: baseDoc }, null, 2)}\n`;
      const diskHash = createHash("sha256").update(diskText).digest("hex");
      daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
      daemon.objects.set("timeline:tl1", {
        id: "tl1",
        user_id: OWNER,
        project_id: "p1",
        name: "Cut",
        fps: 30,
        width: 1920,
        height: 1080,
        duration_ms: 0,
        document: JSON.stringify(baseDoc),
        schema_version: 1,
        file_path: "Timelines/Cut.timeline.json",
        file_hash: "1".repeat(64),
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
      daemon.fileHashes.set("/proj/Timelines/Cut.timeline.json", diskHash);
      const disk = new Map<string, Uint8Array>([["/proj/Timelines/Cut.timeline.json", new TextEncoder().encode(diskText)]]);
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(disk),
        newId: makeIds(),
        now: () => NOW
      });

      let caught: unknown;
      try {
        await required(store.updateTimelineSequence, "updateTimelineSequence")({
          userId: OWNER,
          id: "tl1",
          sequence: { width: 3840, document: baseDoc },
          baseUpdatedAt: BASE_TIME
        });
      } catch (err) {
        caught = err;
      }
      expect(codeOf(caught)).toBe("conflict");
      expect((caught as { details?: Record<string, unknown> }).details).toMatchObject({
        reason: "file_changed",
        conflicts: ["width"]
      });
    }

    // 2. Workflow description & tags conflict: base=("Base", ["a"]), disk=("Disk", ["b"]), incoming=("App", ["c"]) -> conflict
    {
      const daemon = new FakeDaemon();
      const baseGraph = { nodes: [], edges: [] };
      const diskText = `${JSON.stringify({
        format: "nodetool.workflow",
        version: 1,
        id: "wf1",
        name: "Flow",
        description: "Disk desc",
        tags: ["disk"],
        graph: baseGraph
      }, null, 2)}\n`;
      const diskHash = createHash("sha256").update(diskText).digest("hex");
      daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
      daemon.objects.set("workflow:wf1", {
        id: "wf1",
        user_id: OWNER,
        project_id: "p1",
        name: "Flow",
        description: "Base desc",
        tags: ["base"],
        graph: baseGraph,
        settings: null,
        app_doc: null,
        schema_version: 1,
        file_path: "Workflows/Flow.workflow.json",
        file_hash: "1".repeat(64),
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
      daemon.fileHashes.set("/proj/Workflows/Flow.workflow.json", diskHash);
      const disk = new Map<string, Uint8Array>([["/proj/Workflows/Flow.workflow.json", new TextEncoder().encode(diskText)]]);
      const store = createDaemonStore(daemon.call, OWNER, {
        capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
        files: capturingFiles(disk),
        newId: makeIds(),
        now: () => NOW
      });

      let caught: unknown;
      try {
        await required(store.updateWorkflow, "updateWorkflow")({
          userId: OWNER,
          id: "wf1",
          patch: { description: "App desc", tags: ["app"], expected_updated_at: BASE_TIME }
        });
      } catch (err) {
        caught = err;
      }
      expect(codeOf(caught)).toBe("conflict");
      expect((caught as { details?: Record<string, unknown> }).details).toMatchObject({
        reason: "file_changed",
        conflicts: ["description", "tags"]
      });
    }
  });

  it("W2-10: timeline saves emit periodic keepPrevious:'auto' and resolve default writerInstance from daemonStoreOf(client)", async () => {
    const daemon = new FakeDaemon();
    const sessionWriter = "a".repeat(32);
    daemon.objects.set("timeline:tl1", {
      id: "tl1",
      user_id: OWNER,
      project_id: "p1",
      name: "Cut",
      fps: 30,
      width: 1920,
      height: 1080,
      duration_ms: 0,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] }),
      schema_version: 1,
      last_writer_instance: sessionWriter,
      file_path: null,
      file_hash: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const liveClient = {
      capabilities: new Set<string>(DOCUMENT_WRITE_CAPABILITIES),
      instance: sessionWriter,
      async call(method: string, params?: unknown, payload?: Uint8Array) {
        const body = payload && payload.byteLength > 0 ? JSON.parse(new TextDecoder().decode(payload)) : undefined;
        const reply = await daemon.call(method, (params ?? {}) as Row, body);
        return {
          result: reply.result,
          payload: reply.payload !== undefined ? new TextEncoder().encode(JSON.stringify(reply.payload)) : undefined
        };
      }
    };
    const store = daemonStoreOf(liveClient, OWNER, {
      files: capturingFiles(),
      newId: makeIds(),
      now: () => NOW
    });

    const saved = await required(store.saveTimelineDocument, "saveTimelineDocument")({
      userId: OWNER,
      id: "tl1",
      baseUpdatedAt: BASE_TIME,
      document: { tracks: [], clips: [], markers: [] }
    });
    expect(saved.ok).toBe(true);
    expect(daemon.keptPrevious).toEqual([{ kind: "timeline", id: "tl1", mode: "auto" }]);
    const writeCall = daemon.sent("rows.write")[0];
    expect((writeCall?.payload as Row)?.writerId).toBe(sessionWriter);
    expect(daemon.objects.get("timeline:tl1")?.last_writer_instance).toBe(sessionWriter);
  });

  it("W2P2-NEW1: listGenerations filters by derived public lifecycle status before pagination", async () => {
    const daemon = new FakeDaemon();
    daemon.tables.prediction.push(
      // Durable row: raw status='completed', provider_status='succeeded', output_status='pending' -> public status is 'recovering'!
      {
        id: "g-rec-1",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "pending",
        attachment_status: "pending",
        submission_status: "submitted",
        created_at: "2026-03-01T12:00:00.000Z",
        updated_at: "2026-03-01T12:00:00.000Z"
      },
      // Truly completed durable row
      {
        id: "g-done-1",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "ready",
        attachment_status: "ready",
        submission_status: "submitted",
        created_at: "2026-03-01T11:00:00.000Z",
        updated_at: "2026-03-01T11:00:00.000Z"
      },
      // Second recovering row to test cursor pagination after status filtering
      {
        id: "g-rec-2",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "pending",
        attachment_status: "pending",
        submission_status: "submitted",
        created_at: "2026-03-01T10:00:00.000Z",
        updated_at: "2026-03-01T10:00:00.000Z"
      }
    );
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const listGenerations = required(store.listGenerations, "listGenerations");

    const completed = await listGenerations({ userId: OWNER, status: "completed", limit: 10 });
    expect(completed.generations.map((g) => g.id)).toEqual(["g-done-1"]);
    expect(completed.next).toBeNull();

    const recPage1 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1 });
    expect(recPage1.generations.map((g) => g.id)).toEqual(["g-rec-1"]);
    expect(recPage1.next).toBeTruthy();

    const recPage2 = await listGenerations({
      userId: OWNER,
      status: "recovering",
      limit: 1,
      cursor: recPage1.next ?? undefined
    });
    expect(recPage2.generations.map((g) => g.id)).toEqual(["g-rec-2"]);
    expect(recPage2.next).toBeNull();
  });

  it("W2P2-NEW2: createChatMessage replaces malformed caller IDs and retries once with a fresh ID on PK conflict", async () => {
    const daemon = new FakeDaemon();
    daemon.objects.set("thread:t1", { id: "t1", title: "Chat" });
    const takenId = "a".repeat(32);
    daemon.objects.set(`message:${takenId}`, {
      id: takenId,
      user_id: OWNER,
      thread_id: "t1",
      role: "user",
      content: "existing",
      created_at: BASE_TIME
    });
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(["store.generic.v1"]),
      newId: makeIds(),
      now: () => NOW
    });
    const createChatMessage = required(store.createChatMessage, "createChatMessage");

    // 1. Malformed non-empty id -> minted fresh 32-hex id without attempting malformed id.
    const fromMalformed = await createChatMessage({
      userId: OWNER,
      message: { id: "not-a-valid-32-hex-id", thread_id: "t1", role: "user", content: "hello" }
    });
    expect(fromMalformed.id).toMatch(/^[0-9a-f]{32}$/);
    expect(fromMalformed.id).not.toBe("not-a-valid-32-hex-id");

    // 2. Reused valid 32-hex id -> PK conflict triggers single retry with fresh id.
    const fromConflict = await createChatMessage({
      userId: OWNER,
      message: { id: takenId, thread_id: "t1", role: "user", content: "retried" }
    });
    expect(fromConflict.id).toMatch(/^[0-9a-f]{32}$/);
    expect(fromConflict.id).not.toBe(takenId);
    expect(daemon.objects.get(`message:${takenId}`)?.content).toBe("existing");
    expect(daemon.objects.get(`message:${fromConflict.id}`)?.content).toBe("retried");
  });

  it("createChatMessage advances created_at monotonically within a thread when called in the same millisecond", async () => {
    const daemon = new FakeDaemon();
    daemon.objects.set("thread:t1", { id: "t1", title: "Chat" });
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(["store.generic.v1"]),
      newId: makeIds(),
      now: () => NOW
    });
    const createChatMessage = required(store.createChatMessage, "createChatMessage");

    const assistantCall = await createChatMessage({
      userId: OWNER,
      message: { thread_id: "t1", role: "assistant", content: null }
    });
    const toolResult = await createChatMessage({
      userId: OWNER,
      message: { thread_id: "t1", role: "tool", content: "ok" }
    });
    expect(toolResult.created_at > assistantCall.created_at).toBe(true);
  });

  it("W2P2-NEW4: updateWorkflow normalizes SQL settings = null to {} before 3-way merge so disk-only graph edits do not conflict with incoming settings", async () => {
    const daemon = new FakeDaemon();
    const baseGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "base" } }],
      edges: []
    };
    const diskGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "disk" } }],
      edges: []
    };
    // Published file on disk has `"settings": {}` while SQL row has `settings: null`.
    const diskText = `${JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf-null-settings",
      description: "",
      tags: [],
      run_mode: null,
      settings: {},
      graph: diskGraph
    }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");

    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("workflow:wf-null-settings", {
      id: "wf-null-settings",
      user_id: OWNER,
      project_id: "p1",
      name: "Flow",
      description: "",
      tags: [],
      graph: baseGraph,
      settings: null,
      app_doc: null,
      run_mode: null,
      schema_version: 1,
      file_path: "Workflows/Flow.workflow.json",
      file_hash: "1".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Workflows/Flow.workflow.json", diskHash);

    const disk = new Map<string, Uint8Array>([
      ["/proj/Workflows/Flow.workflow.json", new TextEncoder().encode(diskText)]
    ]);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: capturingFiles(disk),
      newId: makeIds(),
      now: () => NOW
    });

    const saved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf-null-settings",
      patch: {
        settings: { timeout: 10 },
        expected_updated_at: BASE_TIME
      }
    });
    expect(saved).toMatchObject({
      id: "wf-null-settings",
      settings: { timeout: 10 },
      graph: diskGraph
    });
    expect(daemon.sent("rows.write")).toHaveLength(2);
  });

  it("W2-18: registerRunTrace runs source existence & ownership check inside sql.tx.* with zero pre-tx SQL reads", async () => {
    const daemon = new FakeDaemon();
    daemon.seedSql(
      "INSERT INTO nodetool_messages (id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'user', 'hi', ?)",
      ["msg-tx", OWNER, "t1", NOW.toISOString()]
    );
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(["sql.v1"]),
      newId: makeIds(),
      now: () => NOW
    });

    const trace = await required(store.registerRunTrace, "registerRunTrace")({
      userId: OWNER,
      run: { kind: "chat", sourceId: "msg-tx", origin: "agent", parents: [] }
    });
    expect(trace.source_id).toBe("msg-tx");

    // Verify sql.tx.begin is the VERY FIRST sql.* call and every sql.query carries txId.
    const sqlCalls = daemon.calls.filter((c) => c.method.startsWith("sql."));
    expect(sqlCalls[0]?.method).toBe("sql.tx.begin");
    const queries = sqlCalls.filter((c) => c.method === "sql.query");
    expect(queries.length).toBeGreaterThanOrEqual(3);
    for (const q of queries) {
      expect(typeof q.params.txId).toBe("string");
      expect(String(q.params.txId).length).toBeGreaterThan(0);
    }
  });

  it("W2P2-NEW6: updateEntity persists and clears lora and palette via assets.updateMetadata", async () => {
    const daemon = new FakeDaemon();
    daemon.objects.set("asset:ent1", {
      id: "ent1",
      name: "hero.png",
      content_type: "image/png",
      project_id: "p1",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name: "Hero",
          descriptor: "red jacket"
        }
      }
    });
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const updateEntity = required(store.updateEntity, "updateEntity");

    const withExtras = await updateEntity({
      userId: OWNER,
      id: "ent1",
      lora: { url: "https://example.com/hero.safetensors", scale: 0.8 },
      palette: [{ name: "Accent", hex: "#ff0000" }]
    });
    expect(withExtras).toMatchObject({
      id: "ent1",
      lora: { url: "https://example.com/hero.safetensors", scale: 0.8 },
      palette: [{ name: "Accent", hex: "#ff0000" }]
    });
    expect(daemon.sent("assets.updateMetadata")).toHaveLength(1);
    expect(daemon.sent("entities.update")).toHaveLength(0);

    const cleared = await updateEntity({
      userId: OWNER,
      id: "ent1",
      lora: null,
      palette: null
    });
    expect(cleared).toMatchObject({
      id: "ent1",
      lora: null,
      palette: null
    });
    expect(daemon.sent("assets.updateMetadata")).toHaveLength(2);
  });

  it("F2 / W2P2-NEW1: filtered listGenerations paginates cleanly across dated and NULL created_at rows", async () => {
    const daemon = new FakeDaemon();
    daemon.tables.prediction.push(
      {
        id: "g-dated",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "pending",
        attachment_status: "pending",
        submission_status: "submitted",
        created_at: "2026-03-01T12:00:00.000Z",
        updated_at: "2026-03-01T12:00:00.000Z"
      },
      {
        id: "g-null-b",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "pending",
        attachment_status: "pending",
        submission_status: "submitted",
        created_at: null,
        updated_at: "2026-03-01T11:00:00.000Z"
      },
      {
        id: "g-null-a",
        user_id: OWNER,
        provider: "fal_ai",
        model: "flux",
        lifecycle_owner: "durable",
        status: "completed",
        provider_status: "succeeded",
        output_status: "pending",
        attachment_status: "pending",
        submission_status: "submitted",
        created_at: null,
        updated_at: "2026-03-01T10:00:00.000Z"
      }
    );
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const listGenerations = required(store.listGenerations, "listGenerations");

    const p1 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1 });
    expect(p1.generations.map((g) => g.id)).toEqual(["g-dated"]);
    expect(p1.next).toBe("st:2026-03-01T12:00:00.000Z|g-dated");

    const p2 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1, cursor: p1.next ?? undefined });
    expect(p2.generations.map((g) => g.id)).toEqual(["g-null-b"]);
    expect(p2.next).toBe("st:null|g-null-b");

    const p3 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1, cursor: p2.next ?? undefined });
    expect(p3.generations.map((g) => g.id)).toEqual(["g-null-a"]);
    expect(p3.next).toBeNull();
  });

  it("Wave-3: filtered listGenerations dated anchor uses atOrBefore index seek and skips NULL phase when dated rows fill the page", async () => {
    const daemon = new FakeDaemon();
    const base = {
      user_id: OWNER,
      provider: "fal_ai",
      model: "flux",
      lifecycle_owner: "durable",
      status: "completed",
      provider_status: "succeeded",
      output_status: "pending",
      attachment_status: "pending",
      submission_status: "submitted"
    };
    daemon.tables.prediction.push(
      { ...base, id: "g4", created_at: "2026-03-04T12:00:00.000Z" },
      { ...base, id: "g3", created_at: "2026-03-03T12:00:00.000Z" },
      { ...base, id: "g2", created_at: "2026-03-02T12:00:00.000Z" },
      { ...base, id: "g1", created_at: "2026-03-01T12:00:00.000Z" },
      { ...base, id: "g-null", created_at: null }
    );
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const listGenerations = required(store.listGenerations, "listGenerations");

    const p1 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1 });
    expect(p1.generations.map((g) => g.id)).toEqual(["g4"]);
    expect(p1.next).toBe("st:2026-03-04T12:00:00.000Z|g4");

    const callsBeforeP2 = daemon.sent("rows.list").length;
    const p2 = await listGenerations({ userId: OWNER, status: "recovering", limit: 1, cursor: p1.next ?? undefined });
    expect(p2.generations.map((g) => g.id)).toEqual(["g3"]);
    expect(p2.next).toBe("st:2026-03-03T12:00:00.000Z|g3");

    const p2Calls = daemon.sent("rows.list").slice(callsBeforeP2);
    // Only Phase 1 ran (index-seek on created_at <= anchor); Phase 2 (is null) was skipped because dated rows had more matches.
    expect(p2Calls).toHaveLength(1);
    expect(p2Calls[0]?.params.where).toEqual([
      { column: "created_at", op: "<", value: "2026-03-04T12:00:00.000Z\u0000" }
    ]);

    // Exhaust dated rows -> Phase 2 kicks in to yield the NULL created_at row.
    const p3 = await listGenerations({ userId: OWNER, status: "recovering", limit: 2, cursor: p2.next ?? undefined });
    expect(p3.generations.map((g) => g.id)).toEqual(["g2", "g1"]);
    expect(p3.next).toBe("st:2026-03-01T12:00:00.000Z|g1");
    const p4 = await listGenerations({ userId: OWNER, status: "recovering", limit: 2, cursor: p3.next ?? undefined });
    expect(p4.generations.map((g) => g.id)).toEqual(["g-null"]);
    expect(p4.next).toBeNull();
  });

  it("F3 / W2P2-NEW6: updateEntity with a 12-char short ID passes the resolved full ID to assets.updateMetadata", async () => {
    const daemon = new FakeDaemon();
    const fullId = "abcdef0123456789abcdef0123456789";
    const shortId = fullId.slice(0, 12);
    daemon.objects.set(`asset:${fullId}`, {
      id: fullId,
      name: "hero.png",
      content_type: "image/png",
      project_id: "p1",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name: "Hero",
          descriptor: "jacket"
        }
      }
    });
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const updated = await required(store.updateEntity, "updateEntity")({
      userId: OWNER,
      id: shortId,
      lora: { url: "https://example.com/lora.safetensors", scale: 0.7 },
      palette: [{ hex: "#112233" }]
    });
    expect(updated).toMatchObject({
      id: fullId,
      lora: { url: "https://example.com/lora.safetensors", scale: 0.7 },
      palette: [{ hex: "#112233" }]
    });
    expect(daemon.sent("assets.updateMetadata")[0]?.params.id).toBe(fullId);
  });

  it("F4: updateWorkflow preserves explicit settings: null across a file_changed retry when disk edited only graph", async () => {
    const daemon = new FakeDaemon();
    const baseGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "base" } }],
      edges: []
    };
    const diskGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "disk" } }],
      edges: []
    };
    const diskText = `${JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf-clear-settings",
      description: "",
      tags: [],
      run_mode: null,
      settings: { timeout: 30 },
      graph: diskGraph
    }, null, 2)}\n`;
    const diskHash = createHash("sha256").update(diskText).digest("hex");

    daemon.objects.set("project:p1", { id: "p1", folder: { path: "/proj", is_accessible: true } });
    daemon.objects.set("workflow:wf-clear-settings", {
      id: "wf-clear-settings",
      user_id: OWNER,
      project_id: "p1",
      name: "Flow",
      description: "",
      tags: [],
      graph: baseGraph,
      settings: { timeout: 30 },
      app_doc: null,
      run_mode: null,
      schema_version: 1,
      file_path: "Workflows/Flow.workflow.json",
      file_hash: "1".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.fileHashes.set("/proj/Workflows/Flow.workflow.json", diskHash);

    const disk = new Map<string, Uint8Array>([
      ["/proj/Workflows/Flow.workflow.json", new TextEncoder().encode(diskText)]
    ]);
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: capturingFiles(disk),
      newId: makeIds(),
      now: () => NOW
    });

    const saved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf-clear-settings",
      patch: {
        settings: null,
        expected_updated_at: BASE_TIME
      }
    });
    expect(saved).toMatchObject({
      id: "wf-clear-settings",
      settings: null,
      graph: diskGraph
    });
    expect(daemon.objects.get("workflow:wf-clear-settings")?.settings).toBeNull();
  });
});

describe("Wave-3 T6 generic rows.* & Task 4 port methods", () => {
  const BASE_TIME = "2026-01-02T00:00:00.000Z";
  const NOW = new Date("2026-03-01T10:00:00.000Z");

  function makeIds(): () => string {
    let n = 0;
    return () => (++n).toString(16).padStart(32, "0");
  }

  it("settings and tool rules run over rows.list/rows.write, mask secrets, and fall back on missing_capability", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    daemon.objects.set("setting:s-secret", {
      id: "s-secret",
      user_id: OWNER,
      key: "OPENAI_API_KEY",
      value: "sk-must-not-leak",
      description: "Secret",
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });

    await required(store.setSetting, "setSetting")({ userId: OWNER, key: "THEME", value: "dark" });
    expect(daemon.sent("rows.write")).toHaveLength(1);
    expect(daemon.sent("settings.update")).toHaveLength(0);
    expect(daemon.emittedEvents.at(-1)).toEqual({ kind: "setting", id: "THEME", change: "updated" });

    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "THEME" })).toBe("dark");
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "OPENAI_API_KEY" })).toBeNull();
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "MISSING" })).toBeNull();
    expect(daemon.sent("settings.get")).toHaveLength(0);

    // Patch existing setting preserves row id and bumps updated_at.
    await required(store.setSetting, "setSetting")({ userId: OWNER, key: "THEME", value: "light" });
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "THEME" })).toBe("light");

    expect(
      await required(store.listSettings, "listSettings")({
        userId: OWNER,
        keys: ["THEME", "OPENAI_API_KEY", "MISSING"]
      })
    ).toEqual([{ key: "THEME", value: "light", description: "", updated_at: null }]);

    const allSettings = await required(store.listSettings, "listSettings")({ userId: OWNER });
    expect(allSettings.find((s) => s.key === "OPENAI_API_KEY")?.value).toBeNull();
    expect(allSettings.find((s) => s.key === "THEME")?.value).toBe("light");

    // Tool rules: UTF-16 sorting, idempotent ask removal, validation.
    expect(await required(store.listToolRules, "listToolRules")({ userId: OWNER })).toEqual([]);
    expect(
      await required(store.setToolRule, "setToolRule")({ userId: OWNER, name: "zeta", rule: "always_allow" })
    ).toEqual(["zeta"]);
    expect(
      await required(store.setToolRule, "setToolRule")({ userId: OWNER, name: "alpha", rule: "always_allow" })
    ).toEqual(["alpha", "zeta"]);
    expect(await required(store.listToolRules, "listToolRules")({ userId: OWNER })).toEqual(["alpha", "zeta"]);
    expect(
      await required(store.setToolRule, "setToolRule")({ userId: OWNER, name: "alpha", rule: "ask" })
    ).toEqual(["zeta"]);
    expect(daemon.sent("settings.toolRules")).toHaveLength(0);
    expect(daemon.sent("settings.setToolRule")).toHaveLength(0);

    // Reconnect downgrade (missing_capability) falls back cleanly to settings.* legacy RPCs.
    daemon.capabilities = new Set();
    daemon.settingValues.set("FALLBACK_KEY", "ok");
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "FALLBACK_KEY" })).toBe("ok");
    expect(daemon.sent("settings.get")).toHaveLength(1);
    await required(store.setSetting, "setSetting")({ userId: OWNER, key: "FALLBACK_KEY", value: "next" });
    expect(daemon.sent("settings.update")).toHaveLength(1);
  });

  it("threads create/update/delete run over rows.write with short-ID resolution and never fall back on offline", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Demo",
      kind: "",
      deleted_at: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });

    const created = await required(store.createThread, "createThread")({
      userId: OWNER,
      projectId: "p1",
      input: { title: "Initial Thread", kind: "chat" }
    });
    expect(created.title).toBe("Initial Thread");
    expect(created.project_id).toBe("p1");
    expect(daemon.sent("threads.create")).toHaveLength(0);
    expect(daemon.sent("rows.write")).toHaveLength(1);

    // Update via 12-char short prefix resolves full id and patches via rows.write.
    const shortId = created.id.slice(0, 12);
    const updated = await required(store.updateThread, "updateThread")({
      userId: OWNER,
      id: shortId,
      patch: { title: "Renamed Thread" }
    });
    expect(updated?.id).toBe(created.id);
    expect(updated?.title).toBe("Renamed Thread");
    expect(daemon.sent("threads.update")).toHaveLength(0);

    // Offline error during delete must NOT fall back to threads.remove.
    daemon.beforeWrite = (method) => {
      if (method === "rows.write") {
        daemon.beforeWrite = undefined;
        throw Object.assign(new Error("outcome unknown"), { code: "offline" });
      }
    };
    await expect(required(store.deleteThread, "deleteThread")({ userId: OWNER, id: shortId })).rejects.toThrow(
      "outcome unknown"
    );
    expect(daemon.sent("threads.remove")).toHaveLength(0);

    // Delete succeeds over rows.write and removes row from objects.
    expect(await required(store.deleteThread, "deleteThread")({ userId: OWNER, id: shortId })).toBe(true);
    expect(daemon.objects.has(`thread:${created.id}`)).toBe(false);
    expect(await required(store.deleteThread, "deleteThread")({ userId: OWNER, id: shortId })).toBe(false);
    expect(daemon.sent("threads.remove")).toHaveLength(0);
  });

  it("projects updateProject runs over rows.write with Personal/deleted guards; create/delete respect projects.write.v1", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    daemon.objects.set(`project:personal:${OWNER}`, {
      id: `personal:${OWNER}`,
      user_id: OWNER,
      name: "Personal",
      kind: "personal",
      deleted_at: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    const genericOnlyStore = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });

    // Without projects.write.v1 and without location, createProject uses rows.write put.
    const proj = await required(genericOnlyStore.createProject, "createProject")({
      userId: OWNER,
      input: { name: "Generic Project" }
    });
    expect(proj.name).toBe("Generic Project");
    expect(daemon.sent("projects.create")).toHaveLength(0);

    // updateProject patches via rows.write.
    const renamed = await required(genericOnlyStore.updateProject, "updateProject")({
      userId: OWNER,
      id: proj.id,
      patch: { name: "Renamed Project" }
    });
    expect(renamed?.name).toBe("Renamed Project");
    expect(daemon.sent("projects.update")).toHaveLength(0);

    // Changing kind of Personal or setting kind="personal" returns null.
    expect(
      await required(genericOnlyStore.updateProject, "updateProject")({
        userId: OWNER,
        id: `personal:${OWNER}`,
        patch: { kind: "custom" }
      })
    ).toBeNull();
    expect(
      await required(genericOnlyStore.updateProject, "updateProject")({
        userId: OWNER,
        id: proj.id,
        patch: { kind: "personal" }
      })
    ).toBeNull();

    // Deleting Personal throws validation; deleting regular project tombstones deleted_at.
    await expect(
      required(genericOnlyStore.deleteProject, "deleteProject")({ userId: OWNER, id: `personal:${OWNER}` })
    ).rejects.toThrow("Personal cannot be deleted");
    expect(await required(genericOnlyStore.deleteProject, "deleteProject")({ userId: OWNER, id: proj.id })).toBe(true);
    expect(daemon.objects.get(`project:${proj.id}`)?.deleted_at).toBeTruthy();
    expect(
      await required(genericOnlyStore.updateProject, "updateProject")({
        userId: OWNER,
        id: proj.id,
        patch: { name: "After Delete" }
      })
    ).toBeNull();

    // When projects.write.v1 IS advertised (local daemon with folder creation & 28-table cascade),
    // createProject and deleteProject keep using projects.create / projects.remove while updateProject uses rows.write.
    const fullStore = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY, "projects.write.v1"]),
      newId: makeIds(),
      now: () => NOW
    });
    await required(fullStore.createProject, "createProject")({ userId: OWNER, input: { name: "Folder Project" } });
    expect(daemon.sent("projects.create")).toHaveLength(1);
    daemon.objects.set("project:p-local", {
      id: "p-local",
      user_id: OWNER,
      name: "Local",
      kind: "",
      updated_at: BASE_TIME
    });
    expect(await required(fullStore.deleteProject, "deleteProject")({ userId: OWNER, id: "p-local" })).toBe(true);
    expect(daemon.sent("projects.remove")).toHaveLength(1);
  });

  it("entities upsert/update/delete and updateAsset run over rows.write with atomic lora/palette, short IDs, and system preset protection", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    const fullAssetId = "abcdef0123456789abcdef0123456789";
    const altAssetId = "1234567890abcdef1234567890abcdef";
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "P1",
      kind: "",
      deleted_at: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`asset:${fullAssetId}`, {
      id: fullAssetId,
      user_id: OWNER,
      name: "hero.png",
      content_type: "image/png",
      project_id: "p1",
      metadata: { width: 512 },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`asset:${altAssetId}`, {
      id: altAssetId,
      user_id: OWNER,
      name: "hero-alt.png",
      content_type: "image/png",
      project_id: "p1",
      metadata: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });

    // Upsert creates entity with lora + palette in ONE rows.write (zero entities.upsert or assets.updateMetadata).
    const upserted = await required(store.upsertEntity, "upsertEntity")({
      userId: OWNER,
      projectId: "p1",
      kind: "character",
      name: "Hero",
      descriptor: "tall knight",
      imageAssetId: fullAssetId.slice(0, 12),
      source: { key: "sku:1" },
      lora: { url: "https://example.com/lora.safetensors", scale: 0.7 },
      palette: [{ name: "Steel", hex: "#778899" }]
    });
    expect(upserted.created).toBe(true);
    expect(upserted.entity.id).toBe(fullAssetId);
    expect(upserted.entity.lora).toEqual({ url: "https://example.com/lora.safetensors", scale: 0.7 });
    expect(upserted.entity.palette).toEqual([{ name: "Steel", hex: "#778899" }]);
    expect(daemon.sent("entities.upsert")).toHaveLength(0);
    expect(daemon.sent("assets.updateMetadata")).toHaveLength(0);

    // Second upsert with same source.key updates existing row (created: false) and swaps picture.
    const reUpserted = await required(store.upsertEntity, "upsertEntity")({
      userId: OWNER,
      projectId: "p1",
      kind: "character",
      name: "Hero Renamed",
      descriptor: "armored knight",
      imageAssetId: altAssetId,
      source: { key: "sku:1" }
    });
    expect(reUpserted.created).toBe(false);
    expect(reUpserted.entity.id).toBe(fullAssetId);
    expect(reUpserted.entity.reference_images[0]?.asset_id).toBe(altAssetId);

    // updateEntity via 12-char short ID clears lora and updates description.
    const updatedEntity = await required(store.updateEntity, "updateEntity")({
      userId: OWNER,
      id: fullAssetId.slice(0, 12),
      description: "Protagonist",
      lora: null
    });
    expect(updatedEntity?.id).toBe(fullAssetId);
    expect(updatedEntity?.description).toBe("Protagonist");
    expect(updatedEntity?.lora).toBeNull();
    expect(daemon.sent("entities.update")).toHaveLength(0);

    // updateAsset renames & updates metadata on generic rows.write.
    const updatedAsset = await required(store.updateAsset, "updateAsset")({
      userId: OWNER,
      id: altAssetId.slice(0, 12),
      name: "hero-v2.png",
      metadata: { tags: ["featured"] }
    });
    expect(updatedAsset?.id).toBe(altAssetId);
    expect(updatedAsset?.name).toBe("hero-v2.png");
    expect(updatedAsset?.metadata).toEqual({ tags: ["featured"] });

    // deleteEntity strips nodetool_entity marker via rows.write.
    expect(await required(store.deleteEntity, "deleteEntity")({ userId: OWNER, id: fullAssetId.slice(0, 12) })).toBe(true);
    expect(await required(store.getEntity, "getEntity")({ userId: OWNER, id: fullAssetId })).toBeNull();
    expect(daemon.sent("entities.remove")).toHaveLength(0);
  });

  it("all 7 document kinds create and delete over rows.write + replaceRefs + project files, with clean fallbacks", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Studio",
      kind: "",
      deleted_at: null,
      folder: { path: "/studio", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set("project:p-nofolder", {
      id: "p-nofolder",
      user_id: OWNER,
      name: "Cloud",
      kind: "",
      deleted_at: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>();
    const files: DaemonStoreFiles = {
      async copyFile() {},
      async writeStream(target, stream) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream) chunks.push(chunk);
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        disk.set(target, merged);
      },
      async readFile(path) {
        const bytes = disk.get(path);
        if (!bytes) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return bytes;
      },
      async listDir() {
        return [];
      }
    };
    const fakeCall: DaemonCall = async (method, params, payload, options) => {
      const reply = await daemon.call(method, params, payload, options);
      // Mirror published staged bytes onto `disk` and `daemon.fileHashes` so delete can verify & remove them!
      if (method === "rows.write" && isRecord(payload) && Array.isArray(payload.files)) {
        for (const f of payload.files) {
          if (isRecord(f) && typeof f.publish === "string" && typeof f.staged === "string") {
            const stagedBytes = disk.get(`/staging/${f.staged}`);
            if (stagedBytes) {
              disk.set(f.publish, stagedBytes);
              const digest = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(stagedBytes));
              const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
              daemon.fileHashes.set(f.publish, hex);
            }
          }
        }
      }
      return reply;
    };

    const store = createDaemonStore(fakeCall, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files,
      newId: makeIds(),
      now: () => NOW
    });

    // 1. Workflow create + delete with folder file publish & verified remove.
    const wf = await required(store.createWorkflow, "createWorkflow")({
      userId: OWNER,
      projectId: "p1",
      input: { name: "Main Flow", graph: { nodes: [], edges: [] } }
    });
    expect(wf.name).toBe("Main Flow");
    expect(daemon.sent("workflows.create")).toHaveLength(0);
    expect(daemon.publishedFiles.some((f) => String(f.publish).endsWith("Workflows/Main Flow.workflow.json"))).toBe(true);
    expect(daemon.replacedRefs.some((r) => r.replaceRefs === "workflow" && r.documentId === wf.id)).toBe(true);
    expect(await required(store.deleteWorkflow, "deleteWorkflow")({ userId: OWNER, id: wf.id })).toBe(true);
    expect(daemon.sent("workflows.remove")).toHaveLength(0);
    expect(daemon.removedFiles.some((f) => String(f.remove).endsWith("Workflows/Main Flow.workflow.json"))).toBe(true);

    // Workflow with trigger node falls back to workflows.create so triggers sync.
    await required(store.createWorkflow, "createWorkflow")({
      userId: OWNER,
      projectId: "p1",
      input: {
        name: "Cron Flow",
        graph: { nodes: [{ id: "n1", type: "nodetool.triggers.CronTrigger", data: {} }], edges: [] }
      }
    });
    expect(daemon.sent("workflows.create")).toHaveLength(1);

    // 2. Script create + delete.
    const sc = await required(store.createScript, "createScript")({
      userId: OWNER,
      projectId: "p1",
      name: "Episode 1",
      document: { cast: [], sections: [] }
    });
    expect(await required(store.deleteScript, "deleteScript")({ userId: OWNER, id: sc.id })).toBe(true);

    // 3. Storyboard create + delete.
    const sb = await required(store.createStoryboard, "createStoryboard")({
      userId: OWNER,
      projectId: "p1",
      name: "Board 1",
      document: { shots: [] }
    });
    expect(await required(store.deleteStoryboard, "deleteStoryboard")({ userId: OWNER, id: sb.id })).toBe(true);

    // 4. Timeline create + delete.
    const tl = await required(store.createTimelineSequence, "createTimelineSequence")({
      userId: OWNER,
      sequence: { name: "Cut 1", projectId: "p1", tracks: [], clips: [], markers: [] }
    });
    expect(await required(store.deleteTimelineSequence, "deleteTimelineSequence")({ userId: OWNER, id: tl.id })).toBe(true);

    // 5. Folderless Sketch create + delete (no sketchFile codec needed when project has no folder).
    const sk = await required(store.createImageDocument, "createImageDocument")({
      userId: OWNER,
      projectId: "p-nofolder",
      name: "Cloud Sketch",
      width: 512,
      height: 512,
      document: { sketch: { version: 3, layers: [] }, layerBindings: [] }
    });
    expect(await required(store.deleteImageDocument, "deleteImageDocument")({ userId: OWNER, id: sk.id })).toBe(true);

    // 6. JS Script create + delete.
    const js = await required(store.createJsScript, "createJsScript")({
      userId: OWNER,
      projectId: "p1",
      name: "Helper",
      document: { schemaVersion: 1, description: "", code: "return 1;", inputs: [], outputs: [], secrets: [], timeoutSeconds: 30, tests: [] }
    });
    expect(await required(store.deleteJsScript, "deleteJsScript")({ userId: OWNER, id: js.id })).toBe(true);

    // 7. Application create + delete.
    const app = await required(store.createApplication, "createApplication")({
      userId: OWNER,
      projectId: "p1",
      name: "Mini App",
      description: "Desc",
      document: { content: [], root: {}, operations: [] }
    });
    expect(await required(store.deleteApplication, "deleteApplication")({ userId: OWNER, id: app.id })).toBe(true);

    expect(daemon.sent("documents.create")).toHaveLength(0);
    expect(daemon.sent("documents.remove")).toHaveLength(0);

    // On a legacy v1 daemon with documents.core.v1, folder-backed sketch without sketchFile falls back to documents.create.
    const v1Store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]),
      files: {
        ...recordingFiles(),
        async listDir() {
          return [];
        }
      },
      newId: makeIds(),
      now: () => NOW
    });
    await required(v1Store.createImageDocument, "createImageDocument")({
      userId: OWNER,
      projectId: "p1",
      name: "Folder Sketch",
      width: 512,
      height: 512,
      document: { sketch: { version: 3, layers: [] }, layerBindings: [] }
    });
    expect(daemon.sent("documents.create")).toHaveLength(1);
  });

  it("Phase 4: updateAsset delegates renames and metadata updates directly to assets.updateMetadata without rows.write file moves", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY, "assets.unified.v1"]);
    const assetId = "aabbccdd11223344aabbccdd11223344";
    daemon.objects.set(`asset:${assetId}`, {
      id: assetId,
      user_id: OWNER,
      name: "hero.png",
      content_type: "image/png",
      project_id: "p1",
      workspace_path: "Imported/hero.png",
      metadata: { source: "upload" },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY, "assets.unified.v1"]),
      files: recordingFiles(),
      newId: makeIds(),
      now: () => NOW
    });

    const renamed = await required(store.updateAsset, "updateAsset")({
      userId: OWNER,
      id: assetId.slice(0, 12),
      name: "villain.png",
      parentId: "dir:p1:Imported",
      metadata: { source: "upload", tags: ["featured"] }
    });
    expect(renamed?.id).toBe(assetId);
    expect(renamed?.name).toBe("villain.png");
    expect(renamed?.parent_id).toBe("dir:p1:Imported");
    expect(renamed?.metadata).toEqual({ source: "upload", tags: ["featured"] });
    expect(daemon.sent("rows.write")).toHaveLength(0);
    expect(daemon.movedFiles).toEqual([]);
    expect(daemon.sent("assets.updateMetadata")).toHaveLength(1);
    expect(daemon.sent("assets.updateMetadata")[0]?.params).toEqual({
      id: assetId,
      name: "villain.png",
      parentId: "dir:p1:Imported",
      expectedMetadata: { source: "upload" },
      metadata: { source: "upload", tags: ["featured"] }
    });

    // Cross-project file move delegates to assets.moveToProject when assets.unified.v1 is present.
    const moved = await required(store.updateAsset, "updateAsset")({
      userId: OWNER,
      id: assetId,
      projectId: "p2"
    });
    expect(moved?.project_id).toBe("p2");
    expect(daemon.sent("assets.moveToProject")).toHaveLength(1);
    expect(daemon.sent("assets.moveToProject")[0]?.params).toEqual({
      assetId,
      projectId: "p2"
    });

    // TS-30: nullable parentId: null translates to root ownerId instead of an empty { id } updateMetadata call.
    const resetParent = await required(store.updateAsset, "updateAsset")({
      userId: OWNER,
      id: assetId,
      parentId: null
    });
    expect(resetParent?.parent_id).toBe(OWNER);
    expect(daemon.sent("assets.updateMetadata")).toHaveLength(2);
    expect(daemon.sent("assets.updateMetadata")[1]?.params).toEqual({
      id: assetId,
      parentId: OWNER
    });
  });

  it("W3P2-9: carries resolved full ID through post-lookup and early legacy fallbacks (incl. folder-backed sketch without codec)", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    const sketchFullId = "abcdef0123456789abcdef0123456789";
    const scriptFullId = "1234567890abcdef1234567890abcdef";
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Studio",
      kind: "",
      deleted_at: null,
      folder: { path: "/studio", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`image_document:${sketchFullId}`, {
      id: sketchFullId,
      user_id: OWNER,
      project_id: "p1",
      name: "Sketch A",
      width: 512,
      height: 512,
      background_color: "#ffffff",
      document: JSON.stringify({ sketch: { version: 3, layers: [] }, layerBindings: [] }),
      file_path: "Sketches/Sketch A.sketch.ora",
      file_hash: "1".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.documents.set(`image_document:${sketchFullId}`, {
      id: sketchFullId,
      name: "Sketch A",
      updatedAt: BASE_TIME
    });
    daemon.objects.set(`script:${scriptFullId}`, {
      id: scriptFullId,
      user_id: OWNER,
      project_id: "p1",
      name: "Script A",
      document: JSON.stringify({ cast: [], sections: [] }),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.documents.set(`script:${scriptFullId}`, {
      id: scriptFullId,
      name: "Script A",
      updatedAt: BASE_TIME
    });

    // 1. On a v1 daemon with documents.core.v1, folder-backed sketch without sketchFile codec falls back to documents.save with resolved full 32-char ID.
    const genericStore = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([...DOCUMENT_WRITE_CAPABILITIES, "documents.core.v1"]),
      files: recordingFiles(),
      newId: makeIds(),
      now: () => NOW
    });
    const updatedSketch = await required(genericStore.updateImageDocument, "updateImageDocument")({
      userId: OWNER,
      id: sketchFullId.slice(0, 12),
      name: "Sketch Renamed"
    });
    expect(updatedSketch?.id).toBe(sketchFullId);
    expect(daemon.sent("documents.save")[0]?.params).toMatchObject({
      kind: "image_document",
      id: sketchFullId
    });

    // 2. Early legacy mode (!store.generic.v1) resolves 12-char short ID before documents.save.
    const legacyStore = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(),
      newId: makeIds(),
      now: () => NOW
    });
    const updatedScript = await required(legacyStore.updateScript, "updateScript")({
      userId: OWNER,
      id: scriptFullId.slice(0, 12),
      name: "Script Renamed",
      baseUpdatedAt: BASE_TIME
    });
    expect(updatedScript?.id).toBe(scriptFullId);
    expect(daemon.sent("documents.save")[1]?.params).toMatchObject({
      kind: "script",
      id: scriptFullId
    });
  });

  it("W3-15: DEFAULT_SECRET_SETTING_KEYS matches every isSecret key in settingCatalog() and masks all of them including OPENVERSE_CLIENT_ID", async () => {
    const catalogMod = (await import("../../config/src/setting-catalog.js")) as {
      settingCatalog: () => Array<{ envVar: string; isSecret?: boolean }>;
    };
    const canonicalSecrets = new Set(
      catalogMod
        .settingCatalog()
        .filter((entry) => entry.isSecret === true)
        .map((entry) => entry.envVar)
    );
    expect(canonicalSecrets.has("OPENVERSE_CLIENT_ID")).toBe(true);
    expect([...DEFAULT_SECRET_SETTING_KEYS].sort()).toEqual([...canonicalSecrets].sort());

    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    let idx = 0;
    for (const key of canonicalSecrets) {
      idx += 1;
      daemon.objects.set(`setting:sec-${idx}`, {
        id: `sec-${idx}`,
        user_id: OWNER,
        key,
        value: `secret-val-${idx}`,
        description: "",
        created_at: BASE_TIME,
        updated_at: BASE_TIME
      });
    }
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });
    expect(await required(store.getSetting, "getSetting")({ userId: OWNER, key: "OPENVERSE_CLIENT_ID" })).toBeNull();
    expect(
      await required(store.listSettings, "listSettings")({
        userId: OWNER,
        keys: [...canonicalSecrets]
      })
    ).toEqual([]);
    const listedAll = await required(store.listSettings, "listSettings")({ userId: OWNER });
    expect(listedAll.every((entry) => entry.value === null)).toBe(true);
  });

  it("W3-16: updateJsScript and updateApplication resolve 12-char short IDs and propagate full ID to patch, replaceRefs, file, and event", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    const jsFullId = "112233445566aabbccddeeff00112233";
    const appFullId = "abcdef1234567890abcdef1234567890";
    const dupPrefixA = "deadbeef123400000000000000000001";
    const dupPrefixB = "deadbeef123400000000000000000002";
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Studio",
      kind: "",
      deleted_at: null,
      folder: { path: "/studio", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`jsscript:${jsFullId}`, {
      id: jsFullId,
      user_id: OWNER,
      project_id: "p1",
      name: "Script A",
      document: JSON.stringify({ schemaVersion: 1, description: "", code: "return 1;" }),
      file_path: null,
      file_hash: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`application:${appFullId}`, {
      id: appFullId,
      user_id: OWNER,
      project_id: "p1",
      name: "App A",
      description: "v1",
      document: JSON.stringify({ schemaVersion: 1, ui: { content: [], root: {} }, operations: [] }),
      file_path: null,
      file_hash: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`jsscript:${dupPrefixA}`, {
      id: dupPrefixA,
      user_id: OWNER,
      project_id: "p1",
      name: "Dup A",
      document: JSON.stringify({ code: "" }),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`jsscript:${dupPrefixB}`, {
      id: dupPrefixB,
      user_id: OWNER,
      project_id: "p1",
      name: "Dup B",
      document: JSON.stringify({ code: "" }),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: {
        ...recordingFiles(),
        async writeStream(target, stream) {
          const chunks: Uint8Array[] = [];
          for await (const c of stream) chunks.push(c);
          const merged = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          disk.set(target, merged);
        },
        async listDir() {
          return [];
        }
      },
      newId: makeIds(),
      now: () => NOW
    });

    const jsUpdated = await required(store.updateJsScript, "updateJsScript")({
      userId: OWNER,
      id: jsFullId.slice(0, 12),
      code: "return 2;"
    });
    expect(jsUpdated?.id).toBe(jsFullId);
    expect(daemon.replacedRefs.some((r) => r.replaceRefs === "jsscript" && r.documentId === jsFullId)).toBe(true);
    expect(daemon.emittedEvents.some((e) => e.kind === "jsscript" && e.id === jsFullId)).toBe(true);
    const jsPublished = daemon.publishedFiles.find((f) => String(f.publish).endsWith(".jsscript.json"));
    expect(jsPublished).toBeDefined();
    const jsStagedJson = JSON.parse(new TextDecoder().decode(disk.get(`/staging/${String(jsPublished?.staged)}`)));
    expect(jsStagedJson.id).toBe(jsFullId);

    const appUpdated = await required(store.updateApplication, "updateApplication")({
      userId: OWNER,
      id: appFullId.slice(0, 12),
      description: "v2"
    });
    expect(appUpdated?.id).toBe(appFullId);
    expect(daemon.replacedRefs.some((r) => r.replaceRefs === "application" && r.documentId === appFullId)).toBe(true);
    expect(daemon.emittedEvents.some((e) => e.kind === "application" && e.id === appFullId)).toBe(true);
    const appPublished = daemon.publishedFiles.find((f) => String(f.publish).endsWith(".app.json"));
    expect(appPublished).toBeDefined();
    const appStagedJson = JSON.parse(new TextDecoder().decode(disk.get(`/staging/${String(appPublished?.staged)}`)));
    expect(appStagedJson.id).toBe(appFullId);

    // Ambiguous 12-char prefix must throw conflict instead of guessing.
    await expect(
      required(store.updateJsScript, "updateJsScript")({
        userId: OWNER,
        id: "deadbeef1234",
        name: "Ambiguous"
      })
    ).rejects.toThrow("ambiguous 12-character jsscript id prefix");
  });

  it("W3-20: listGenerations since filter is inclusive (>=) at the exact timestamp boundary", async () => {
    const daemon = new FakeDaemon();
    const base = {
      user_id: OWNER,
      provider: "fal_ai",
      model: "flux",
      lifecycle_owner: "legacy",
      status: "completed",
      provider_status: "succeeded",
      output_status: "ready",
      attachment_status: "attached",
      submission_status: "submitted"
    };
    const exactTs = "2026-03-02T12:00:00.000Z";
    daemon.tables.prediction.push(
      { ...base, id: "g-after", created_at: "2026-03-03T12:00:00.000Z" },
      { ...base, id: "g-exact", created_at: exactTs },
      { ...base, id: "g-between-lower", created_at: "2026-03-02T12:00:00.000Y9" },
      { ...base, id: "g-before", created_at: "2026-03-01T12:00:00.000Z" },
      { ...base, id: "g-null", created_at: null }
    );
    const store = createDaemonStore(daemon.call, OWNER, { newId: makeIds(), now: () => NOW });
    const listGenerations = required(store.listGenerations, "listGenerations");

    const all = await listGenerations({ userId: OWNER, since: exactTs, limit: 10 });
    expect(all.generations.map((g) => g.id)).toEqual(["g-after", "g-exact"]);
    expect(all.next).toBeNull();

    // Multi-page pagination with inclusive `since` does not drop the exact boundary row.
    const page1 = await listGenerations({ userId: OWNER, since: exactTs, limit: 1 });
    expect(page1.generations.map((g) => g.id)).toEqual(["g-after"]);
    expect(page1.next).toBeTruthy();
    const page2 = await listGenerations({ userId: OWNER, since: exactTs, limit: 1, cursor: page1.next ?? undefined });
    expect(page2.generations.map((g) => g.id)).toEqual(["g-exact"]);
    expect(page2.next).toBeNull();
  });

  it("W3P3-6: deleteDocumentGeneric refuses to remove an ID-less replacement file whose hash differs from file_hash", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    const sketchTrackedId = "aaaa1111222233334444555566667777";
    const legacyScriptId = "bbbb1111222233334444555566667777";
    const ownedScriptId = "cccc1111222233334444555566667777";
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Studio",
      kind: "",
      deleted_at: null,
      folder: { path: "/studio", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const originalSketchBytes = new TextEncoder().encode(JSON.stringify({ format: "nodetool.sketch", version: 1 }));
    const originalSketchHash = createHash("sha256").update(originalSketchBytes).digest("hex");
    const droppedPlainOraBytes = new TextEncoder().encode(
      JSON.stringify({ format: "nodetool.sketch", version: 1, replaced: true })
    );
    const droppedPlainOraHash = createHash("sha256").update(droppedPlainOraBytes).digest("hex");

    const legacyScriptBytes = new TextEncoder().encode(
      JSON.stringify({ format: "nodetool.script", version: 1, document: { cast: [], sections: [] } })
    );
    const legacyScriptHash = createHash("sha256").update(legacyScriptBytes).digest("hex");

    const editedOwnedScriptBytes = new TextEncoder().encode(
      JSON.stringify({ format: "nodetool.script", version: 1, id: ownedScriptId, document: { cast: [], sections: [] } })
    );
    const editedOwnedScriptHash = createHash("sha256").update(editedOwnedScriptBytes).digest("hex");

    daemon.objects.set(`image_document:${sketchTrackedId}`, {
      id: sketchTrackedId,
      user_id: OWNER,
      project_id: "p1",
      name: "Tracked Sketch",
      file_path: "Sketches/tracked.sketch.ora",
      file_hash: originalSketchHash,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`script:${legacyScriptId}`, {
      id: legacyScriptId,
      user_id: OWNER,
      project_id: "p1",
      name: "Legacy Script",
      file_path: "Scripts/legacy.script.json",
      file_hash: legacyScriptHash,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set(`script:${ownedScriptId}`, {
      id: ownedScriptId,
      user_id: OWNER,
      project_id: "p1",
      name: "Owned Script",
      file_path: "Scripts/owned.script.json",
      file_hash: "0".repeat(64),
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>([
      ["/studio/Sketches/tracked.sketch.ora", droppedPlainOraBytes],
      ["/studio/Scripts/legacy.script.json", legacyScriptBytes],
      ["/studio/Scripts/owned.script.json", editedOwnedScriptBytes]
    ]);
    daemon.fileHashes.set("/studio/Sketches/tracked.sketch.ora", droppedPlainOraHash);
    daemon.fileHashes.set("/studio/Scripts/legacy.script.json", legacyScriptHash);
    daemon.fileHashes.set("/studio/Scripts/owned.script.json", editedOwnedScriptHash);

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: {
        ...recordingFiles(),
        async readFile(path) {
          const bytes = disk.get(path);
          if (!bytes) throw new Error(`ENOENT: ${path}`);
          return bytes;
        }
      },
      sketchFile: {
        async encode(jsonText) {
          return new TextEncoder().encode(jsonText);
        },
        async decode(bytes) {
          return new TextDecoder().decode(bytes);
        }
      },
      newId: makeIds(),
      now: () => NOW
    });

    // 1. Dropped ID-less replacement file whose hash differs from file_hash: DB row deleted, disk file NOT removed.
    expect(
      await required(store.deleteImageDocument, "deleteImageDocument")({
        userId: OWNER,
        id: sketchTrackedId
      })
    ).toBe(true);
    expect(daemon.objects.has(`image_document:${sketchTrackedId}`)).toBe(false);
    expect(daemon.removedFiles.some((f) => f.remove === "/studio/Sketches/tracked.sketch.ora")).toBe(false);

    // 2. Legacy ID-less file whose hash matches recorded file_hash: DB row deleted AND disk file removed.
    expect(
      await required(store.deleteScript, "deleteScript")({
        userId: OWNER,
        id: legacyScriptId
      })
    ).toBe(true);
    expect(daemon.objects.has(`script:${legacyScriptId}`)).toBe(false);
    expect(daemon.removedFiles).toContainEqual({
      remove: "/studio/Scripts/legacy.script.json",
      expectHash: legacyScriptHash
    });

    // 3. Matching string envelope id === fullId: removed with observed disk hash even after external edits.
    expect(
      await required(store.deleteScript, "deleteScript")({
        userId: OWNER,
        id: ownedScriptId
      })
    ).toBe(true);
    expect(daemon.objects.has(`script:${ownedScriptId}`)).toBe(false);
    expect(daemon.removedFiles).toContainEqual({
      remove: "/studio/Scripts/owned.script.json",
      expectHash: editedOwnedScriptHash
    });
  });

  it("W3P3-7: updateAsset rejects project change on folder-backed assets without assets.unified.v1", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    daemon.objects.set("asset:a1", {
      id: "a1",
      user_id: OWNER,
      project_id: "p1",
      name: "old.png",
      content_type: "image/png",
      workspace_path: "Imported/old.png",
      metadata: {},
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      files: recordingFiles(),
      newId: makeIds(),
      now: () => NOW
    });

    await expect(
      required(store.updateAsset, "updateAsset")({
        userId: OWNER,
        id: "a1",
        projectId: "p2"
      })
    ).rejects.toThrow("no asset file mover is installed");
  });

  it("W3P3-9: legacy updateWorkflow and timeline fallbacks resolve 12-char short IDs before calling documents.save", async () => {
    const wfFullId = "aabbccddeeff00112233445566778899";
    const tlFullId = "112233445566aabbccddeeff99887766";

    // 1. Early legacy path (!store.generic.v1): updateWorkflow, updateTimelineSequence, saveTimelineDocument.
    const legacyDaemon = new FakeDaemon();
    legacyDaemon.objects.set(`workflow:${wfFullId}`, {
      workflow: {
        id: wfFullId,
        name: "Flow",
        graph: { nodes: [], edges: [] },
        updated_at: BASE_TIME
      }
    });
    legacyDaemon.documents.set(`workflow:${wfFullId}`, {
      id: wfFullId,
      name: "Flow",
      updatedAt: BASE_TIME
    });
    legacyDaemon.objects.set(`timeline:${tlFullId}`, {
      id: tlFullId,
      name: "Cut",
      updated_at: BASE_TIME
    });
    legacyDaemon.documents.set(`timeline:${tlFullId}`, {
      id: tlFullId,
      name: "Cut",
      updatedAt: BASE_TIME
    });
    const legacyStore = createDaemonStore(legacyDaemon.call, OWNER, { newId: makeIds(), now: () => NOW });

    const wfUpdated = await required(legacyStore.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: wfFullId.slice(0, 12),
      patch: { name: "Flow Legacy" }
    });
    expect(wfUpdated?.id).toBe(wfFullId);
    expect(legacyDaemon.sent("documents.save").find((c) => c.params.kind === "workflow")?.params.id).toBe(wfFullId);

    const tlSeqUpdated = await required(legacyStore.updateTimelineSequence, "updateTimelineSequence")({
      userId: OWNER,
      id: tlFullId.slice(0, 12),
      sequence: { name: "Cut Legacy" },
      baseUpdatedAt: BASE_TIME
    });
    expect(tlSeqUpdated?.id).toBe(tlFullId);
    const tlSaves = legacyDaemon.sent("documents.save").filter((c) => c.params.kind === "timeline");
    expect(tlSaves[0]?.params.id).toBe(tlFullId);

    const tlDocSaved = await required(legacyStore.saveTimelineDocument, "saveTimelineDocument")({
      userId: OWNER,
      id: tlFullId.slice(0, 12),
      baseUpdatedAt: String(tlSeqUpdated?.updatedAt ?? BASE_TIME),
      document: { tracks: [], clips: [], markers: [] }
    });
    expect(tlDocSaved.ok).toBe(true);
    const tlSavesAfterDoc = legacyDaemon.sent("documents.save").filter((c) => c.params.kind === "timeline");
    expect(tlSavesAfterDoc[1]?.params.id).toBe(tlFullId);

    // 2. Mid-save reconnect downgrade (rows.write throws missing_capability after loadGenericRowById resolved ID):
    //    both updateTimelineSequence and saveTimelineDocument carry the resolved 32-char ID into documents.save.
    const downgradeDaemon = new FakeDaemon();
    downgradeDaemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]); // lacks rows.replace_refs.v1 on rows.write!
    downgradeDaemon.objects.set(`timeline:${tlFullId}`, {
      id: tlFullId,
      user_id: OWNER,
      project_id: "default",
      name: "Cut",
      fps: 30,
      width: 1920,
      height: 1080,
      duration_ms: 0,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] }),
      schema_version: 1,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    downgradeDaemon.documents.set(`timeline:${tlFullId}`, {
      id: tlFullId,
      name: "Cut",
      updatedAt: BASE_TIME
    });
    // Advertise both capabilities to client so generic path runs first, then daemon refuses rows.write with missing_capability.
    const downgradeStore = createDaemonStore(downgradeDaemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      newId: makeIds(),
      now: () => NOW
    });

    const seqDowngraded = await required(downgradeStore.updateTimelineSequence, "updateTimelineSequence")({
      userId: OWNER,
      id: tlFullId.slice(0, 12),
      sequence: { name: "Cut Downgraded" },
      baseUpdatedAt: BASE_TIME
    });
    expect(seqDowngraded?.id).toBe(tlFullId);
    const downgradedSaves1 = downgradeDaemon.sent("documents.save").filter((c) => c.params.kind === "timeline");
    expect(downgradedSaves1[0]?.params.id).toBe(tlFullId);

    const docDowngraded = await required(downgradeStore.saveTimelineDocument, "saveTimelineDocument")({
      userId: OWNER,
      id: tlFullId.slice(0, 12),
      baseUpdatedAt: String(seqDowngraded?.updatedAt ?? BASE_TIME),
      document: { tracks: [], clips: [], markers: [] }
    });
    expect(docDowngraded.ok).toBe(true);
    const downgradedSaves2 = downgradeDaemon.sent("documents.save").filter((c) => c.params.kind === "timeline");
    expect(downgradedSaves2[1]?.params.id).toBe(tlFullId);
  });

  it("W3P3-10: searchAssets scans flat across all folders via generic rows.list, matches and ranks fields, filters contentType, and falls back to recursive folder walk on legacy daemons", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([STORE_GENERIC_CAPABILITY]);
    daemon.objects.set("asset:folder-imported", {
      id: "folder-imported",
      user_id: OWNER,
      project_id: "p1",
      parent_id: null,
      name: "Imported",
      content_type: "folder",
      metadata: null,
      created_at: "2026-03-01T09:00:00.000Z"
    });
    daemon.objects.set("asset:nested-desc", {
      id: "nested-desc",
      user_id: OWNER,
      project_id: "p1",
      parent_id: "folder-imported",
      name: "img_0042.png",
      content_type: "image/png",
      workspace_path: "Imported/img_0042.png",
      metadata: { description: "Sunset lighthouse by the sea", tags: ["coastal"] },
      created_at: "2026-03-01T10:00:00.000Z"
    });
    daemon.objects.set("asset:name-match", {
      id: "name-match",
      user_id: OWNER,
      project_id: "p1",
      parent_id: "folder-imported",
      name: "lighthouse_hero.jpg",
      content_type: "image/jpeg",
      workspace_path: "Imported/lighthouse_hero.jpg",
      metadata: {},
      created_at: "2026-03-01T08:00:00.000Z"
    });
    daemon.objects.set("asset:prompt-match", {
      id: "prompt-match",
      user_id: OWNER,
      project_id: "p1",
      parent_id: null,
      name: "render_01.mp4",
      content_type: "video/mp4",
      metadata: { generation_prompt: "cinematic lighthouse storm", camera: "35mm anamorphic" },
      created_at: "2026-03-01T11:00:00.000Z"
    });
    daemon.objects.set("asset:tag-match", {
      id: "tag-match",
      user_id: OWNER,
      project_id: "p1",
      parent_id: "folder-imported",
      name: "entity_card.png",
      content_type: "image/png",
      metadata: { nodetool_entity: { kind: "location", name: "Beacon", descriptor: "Stone tower", tags: ["lighthouse"] } },
      created_at: "2026-03-01T12:00:00.000Z"
    });
    daemon.objects.set("asset:other-project", {
      id: "other-project",
      user_id: OWNER,
      project_id: "p2",
      parent_id: null,
      name: "lighthouse_other.png",
      content_type: "image/png",
      metadata: null,
      created_at: "2026-03-01T13:00:00.000Z"
    });

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });
    const searchAssets = required(store.searchAssets, "searchAssets");

    // 1. Flat project-wide search ranks name > description > prompt > tags, ignores other projects & folder rows.
    const ranked = await searchAssets({ userId: OWNER, projectId: "p1", query: "lighthouse", limit: 10 });
    expect(ranked.total).toBe(4);
    expect(ranked.assets.map((a) => a.id)).toEqual(["name-match", "nested-desc", "prompt-match", "tag-match"]);
    expect(ranked.matchedFields).toEqual({
      "name-match": "name",
      "nested-desc": "description",
      "prompt-match": "prompt",
      "tag-match": "tags"
    });

    // 2. Limit preserves accurate total and restricts returned slice.
    const limited = await searchAssets({ userId: OWNER, projectId: "p1", query: "lighthouse", limit: 2 });
    expect(limited.total).toBe(4);
    expect(limited.assets.map((a) => a.id)).toEqual(["name-match", "nested-desc"]);

    // 3. contentType prefix ("image/" and "image") filters out video/mp4.
    const imagesOnly = await searchAssets({
      userId: OWNER,
      projectId: "p1",
      query: "lighthouse",
      contentType: "image/",
      limit: 10
    });
    expect(imagesOnly.total).toBe(3);
    expect(imagesOnly.assets.map((a) => a.id)).toEqual(["name-match", "nested-desc", "tag-match"]);

    // 4. Custom metadata field and entity descriptor matches.
    const customMeta = await searchAssets({ userId: OWNER, projectId: "p1", query: "anamorphic" });
    expect(customMeta.assets.map((a) => a.id)).toEqual(["prompt-match"]);
    expect(customMeta.matchedFields).toEqual({ "prompt-match": "camera" });
    const entityDesc = await searchAssets({ userId: OWNER, projectId: "p1", query: "stone tower" });
    expect(entityDesc.assets.map((a) => a.id)).toEqual(["tag-match"]);
    expect(entityDesc.matchedFields).toEqual({ "tag-match": "description" });

    // 5. Empty query excludes folders and orders newest first.
    const allInProject = await searchAssets({ userId: OWNER, projectId: "p1", query: "" });
    expect(allInProject.total).toBe(4);
    expect(allInProject.assets.some((a) => a.content_type === "folder")).toBe(false);
    expect(allInProject.assets[0]?.id).toBe("tag-match");

    // 6. Mid-session reconnect downgrade (missing_capability on generic rows.list) falls back to recursive folder walk.
    const downgradeDaemon = new FakeDaemon();
    downgradeDaemon.capabilities = new Set(); // refuses store.generic.v1 on rows.list!
    for (const [k, v] of daemon.objects.entries()) downgradeDaemon.objects.set(k, v);
    const downgradeStore = createDaemonStore(downgradeDaemon.call, OWNER, {
      capabilities: new Set([STORE_GENERIC_CAPABILITY]),
      newId: makeIds(),
      now: () => NOW
    });
    const downgradedResult = await required(downgradeStore.searchAssets, "searchAssets")({
      userId: OWNER,
      projectId: "p1",
      query: "sunset",
      limit: 10
    });
    expect(downgradedResult.total).toBe(1);
    expect(downgradedResult.assets.map((a) => a.id)).toEqual(["nested-desc"]);
    expect(downgradedResult.matchedFields).toEqual({ "nested-desc": "description" });
  });

  it("W3P4-5: legacy daemon without store.generic.v1 exposes searchAssets with multi-level folder BFS and fails cleanly on cap, cursor cycle, or mid-traversal errors", async () => {
    // Simulate real daemon's listProjectDirectoryAssets: untyped project listing returns ONLY direct
    // children of the requested directory (root when parent_id omitted, nested when parent_id is dir:...)
    // with next: null.
    const dirTree = new Map<string, Row[]>([
      [
        "root",
        [
          { id: "dir:Imported", project_id: "p1", name: "Imported", content_type: "folder", metadata: null, created_at: BASE_TIME },
          { id: "root-file", project_id: "p1", name: "cover.png", content_type: "image/png", metadata: {}, created_at: BASE_TIME }
        ]
      ],
      [
        "dir:Imported",
        [
          { id: "dir:Imported/Deep", project_id: "p1", name: "Deep", content_type: "folder", metadata: null, created_at: BASE_TIME },
          {
            id: "imported-file",
            project_id: "p1",
            name: "clip.mp4",
            content_type: "video/mp4",
            metadata: { description: "Harbor fog at sunrise" },
            created_at: BASE_TIME
          }
        ]
      ],
      [
        "dir:Imported/Deep",
        [
          {
            id: "deep-file",
            project_id: "p1",
            name: "deep_shot.png",
            content_type: "image/png",
            metadata: { description: "Harbor lighthouse close-up" },
            created_at: BASE_TIME
          }
        ]
      ]
    ]);
    const visitedParents: Array<string | null> = [];
    const dirCall: DaemonCall = async (method, params = {}) => {
      expect(method).toBe("rows.list");
      const query = isRecord(params.query) ? params.query : {};
      const parentId = typeof query.parent_id === "string" ? query.parent_id : null;
      visitedParents.push(parentId);
      const rows = dirTree.get(parentId ?? "root") ?? [];
      return { result: {}, payload: { assets: rows, next: null } };
    };
    const legacyStore = createDaemonStore(dirCall, OWNER, { newId: makeIds(), now: () => NOW });
    expect(typeof legacyStore.searchAssets).toBe("function");

    const found = await required(legacyStore.searchAssets, "searchAssets")({
      userId: OWNER,
      projectId: "p1",
      query: "harbor",
      limit: 10
    });
    expect(visitedParents).toEqual([null, "dir:Imported", "dir:Imported/Deep"]);
    expect(found.total).toBe(2);
    expect(found.assets.map((a) => a.id).sort()).toEqual(["deep-file", "imported-file"]);
    expect(found.matchedFields).toEqual({
      "imported-file": "description",
      "deep-file": "description"
    });

    // 1. Untyped directory listing hitting non-paginatable cap (10,000 non-folder rows with next: null) throws code: "incomplete".
    const cappedCall: DaemonCall = async () => ({
      result: {},
      payload: {
        assets: Array.from({ length: 10_000 }, (_, i) => ({
          id: `a-${i}`,
          project_id: "p1",
          name: `file_${i}.png`,
          content_type: "image/png",
          metadata: null,
          created_at: BASE_TIME
        })),
        next: null
      }
    });
    const cappedStore = createDaemonStore(cappedCall, OWNER, { newId: makeIds(), now: () => NOW });
    await expect(
      required(cappedStore.searchAssets, "searchAssets")({ userId: OWNER, projectId: "p1", query: "file" })
    ).rejects.toMatchObject({ code: "incomplete" });

    // 1b. W3P5-7: Paginatable cross-folder content_type query honors next: null even on an exact 10,000-row terminal page.
    const exactTypedPage = await required(cappedStore.searchAssets, "searchAssets")({
      userId: OWNER,
      projectId: "p1",
      contentType: "image/",
      query: "file_9999",
      limit: 5
    });
    expect(exactTypedPage.total).toBe(1);
    expect(exactTypedPage.assets.map((a) => a.id)).toEqual(["a-9999"]);

    // 1c. W3P6-8: Untyped default-project and omitted-project listings use paginatable SQL
    //     (not listProjectDirectoryAssets), so an exact 10,000-row terminal page succeeds.
    const defaultSqlCall: DaemonCall = async () => ({
      result: {},
      payload: {
        assets: Array.from({ length: 10_000 }, (_, i) => ({
          id: `d-${i}`,
          project_id: "default",
          name: `default_${i}.png`,
          content_type: "image/png",
          metadata: null,
          created_at: BASE_TIME
        })),
        next: null
      }
    });
    const defaultSqlStore = createDaemonStore(defaultSqlCall, OWNER, { newId: makeIds(), now: () => NOW });
    const exactDefaultPage = await required(defaultSqlStore.searchAssets, "searchAssets")({
      userId: OWNER,
      projectId: "default",
      query: "default_9999",
      limit: 5
    });
    expect(exactDefaultPage.total).toBe(1);
    expect(exactDefaultPage.assets.map((a) => a.id)).toEqual(["d-9999"]);
    const exactUnscopedPage = await required(defaultSqlStore.searchAssets, "searchAssets")({
      userId: OWNER,
      query: "default_9999",
      limit: 5
    });
    expect(exactUnscopedPage.total).toBe(1);
    expect(exactUnscopedPage.assets.map((a) => a.id)).toEqual(["d-9999"]);

    // 2. Repeated pagination cursor throws code: "incomplete" instead of silently truncating.
    const cycleCall: DaemonCall = async () => ({
      result: {},
      payload: {
        assets: [{ id: "a-1", project_id: "p1", name: "a.png", content_type: "image/png", metadata: null, created_at: BASE_TIME }],
        next: "loop-cursor"
      }
    });
    const cycleStore = createDaemonStore(cycleCall, OWNER, { newId: makeIds(), now: () => NOW });
    await expect(
      required(cycleStore.searchAssets, "searchAssets")({ userId: OWNER, projectId: "p1", query: "a" })
    ).rejects.toMatchObject({ code: "incomplete" });

    // 3. W3P5-6: Mid-traversal error in a nested folder wraps as code: "incomplete" with folder, cursor, and original cause.
    const nestedIoError = Object.assign(new Error("permission denied on Imported"), { code: "io" });
    const failingCall: DaemonCall = async (_method, params = {}) => {
      const query = isRecord(params.query) ? params.query : {};
      if (query.parent_id === "dir:Imported") {
        throw nestedIoError;
      }
      return {
        result: {},
        payload: {
          assets: [
            { id: "dir:Imported", project_id: "p1", name: "Imported", content_type: "folder", metadata: null, created_at: BASE_TIME },
            { id: "root-file", project_id: "p1", name: "harbor.png", content_type: "image/png", metadata: {}, created_at: BASE_TIME }
          ],
          next: null
        }
      };
    };
    const failingStore = createDaemonStore(failingCall, OWNER, { newId: makeIds(), now: () => NOW });
    let caughtNested: unknown;
    try {
      await required(failingStore.searchAssets, "searchAssets")({ userId: OWNER, projectId: "p1", query: "harbor" });
    } catch (err) {
      caughtNested = err;
    }
    expect(caughtNested).toBeInstanceOf(Error);
    expect(caughtNested).toMatchObject({
      code: "incomplete",
      cause: nestedIoError,
      details: { parentId: "dir:Imported", cursor: null, originalCode: "io" }
    });
  });

  it("T13: v2 daemon paths use rows.write + default .sketch.ora codec + sql.v1 cascade with zero deleted v1 RPCs", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set([
      ...DOCUMENT_WRITE_CAPABILITIES,
      "projects.create.v1",
      "sql.v1"
    ]);
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "V2 Studio",
      kind: "",
      deleted_at: null,
      folder: { path: "/v2studio", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>();
    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(daemon.capabilities),
      files: {
        ...recordingFiles(),
        async readFile(path) {
          const bytes = disk.get(path);
          if (!bytes) throw new Error(`ENOENT: ${path}`);
          return bytes;
        },
        async writeStream(target, stream) {
          const chunks: Uint8Array[] = [];
          for await (const c of stream) chunks.push(c);
          const merged = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          disk.set(target, merged);
        },
        async listDir() {
          return [];
        }
      },
      newId: makeIds(),
      now: () => NOW
    });

    // 1. Folder-backed sketch create -> update -> delete on v2 WITHOUT custom sketchFile uses built-in .sketch.ora codec over rows.write.
    const sketch = await required(store.createImageDocument, "createImageDocument")({
      userId: OWNER,
      projectId: "p1",
      name: "V2 Sketch",
      width: 320,
      height: 240,
      document: { sketch: { version: 3, canvas: { width: 320, height: 240 }, layers: [] }, layerBindings: [] }
    });
    const createdSketchId = String(sketch.id);
    const pub1 = daemon.publishedFiles.find((f) => String(f.publish).endsWith(".sketch.ora"));
    expect(pub1).toBeDefined();
    const oraBytes = disk.get(`/staging/${String(pub1?.staged)}`);
    expect(oraBytes).toBeDefined();
    // Simulate daemon moving staged .sketch.ora to published path.
    const pubPath = String(pub1?.publish);
    disk.set(pubPath, oraBytes!);
    const oraHash = createHash("sha256").update(oraBytes!).digest("hex");
    daemon.fileHashes.set(pubPath, oraHash);

    const updatedSketch = await required(store.updateImageDocument, "updateImageDocument")({
      userId: OWNER,
      id: createdSketchId,
      name: "V2 Sketch Renamed"
    });
    expect(updatedSketch?.name).toBe("V2 Sketch Renamed");
    const pub2 = daemon.publishedFiles[daemon.publishedFiles.length - 1];
    const oraBytes2 = disk.get(`/staging/${String(pub2?.staged)}`);
    disk.set(pubPath, oraBytes2!);
    daemon.fileHashes.set(pubPath, createHash("sha256").update(oraBytes2!).digest("hex"));

    expect(await required(store.deleteImageDocument, "deleteImageDocument")({ userId: OWNER, id: createdSketchId })).toBe(true);
    expect(daemon.removedFiles.some((f) => f.remove === pubPath)).toBe(true);
    expect(daemon.sent("documents.create")).toHaveLength(0);
    expect(daemon.sent("documents.save")).toHaveLength(0);
    expect(daemon.sent("documents.remove")).toHaveLength(0);

    // 2. createMessage (ensure_thread + no thread_id) and createHostMessage write via rows.write with zero messages.create calls.
    const ensuredMsg = await required(store.createMessage, "createMessage")({
      userId: OWNER,
      req: { thread_id: "thread_auto_1", role: "user", content: "hello v2" }
    });
    expect(ensuredMsg).toMatchObject({ thread_id: "thread_auto_1", role: "user", content: "hello v2" });
    expect(daemon.objects.has("thread:thread_auto_1")).toBe(true);

    const hostMsg = await required(store.createHostMessage, "createHostMessage")({
      userId: OWNER,
      input: { thread_id: "thread_auto_1", role: "assistant", content: "reply v2" }
    });
    expect(hostMsg).toMatchObject({ thread_id: "thread_auto_1", role: "assistant", content: "reply v2" });
    expect(daemon.sent("messages.create")).toHaveLength(0);

    // 3. createProject uses projects.create when projects.create.v1 is advertised;
    //    T13-4: deleteProject atomically tombstones projects, bumps access_epochs, and cascades all project rows in one sql.tx.*.
    await required(store.createProject, "createProject")({
      userId: OWNER,
      input: { name: "New V2 Project" }
    });
    expect(daemon.sent("projects.create")).toHaveLength(1);

    daemon.seedSql(
      "INSERT INTO projects (id, user_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["p1", OWNER, "V2 Studio", "", BASE_TIME, BASE_TIME]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_workflows (id, user_id, project_id, name) VALUES (?, ?, ?, ?)",
      ["wf1", OWNER, "p1", "Flow"]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_threads (id, user_id, project_id, title) VALUES (?, ?, ?, ?)",
      ["th1", OWNER, "p1", "Thread"]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_messages (id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["msg1", OWNER, "th1", "user", "hi", BASE_TIME]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_jobs (id, user_id, workflow_id, project_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["job1", OWNER, "wf1", "p1", "running", BASE_TIME, BASE_TIME]
    );
    expect(await required(store.deleteProject, "deleteProject")({ userId: OWNER, id: "p1" })).toBe(true);
    expect(daemon.sent("projects.remove")).toHaveLength(0);
    expect(daemon.sent("projects.disposeFolder")).toHaveLength(1);
    expect(daemon.sent("sql.tx.commit").length).toBeGreaterThanOrEqual(1);
    const projState = await daemon.call("sql.query", { sql: "SELECT deleted_at FROM projects WHERE id = ?", params: ["p1"] });
    expect((projState.payload as unknown[][])[0]?.[0]).toBeTruthy();
    const epochState = await daemon.call("sql.query", { sql: "SELECT epoch FROM access_epochs WHERE id = ?", params: ["project:p1"] });
    expect((epochState.payload as unknown[][])[0]?.[0]).toBe(1);
    const wfRemaining = await daemon.call("sql.query", { sql: "SELECT COUNT(*) FROM nodetool_workflows WHERE project_id = ?", params: ["p1"] });
    const thRemaining = await daemon.call("sql.query", { sql: "SELECT COUNT(*) FROM nodetool_threads WHERE project_id = ?", params: ["p1"] });
    const msgRemaining = await daemon.call("sql.query", { sql: "SELECT COUNT(*) FROM nodetool_messages WHERE thread_id = ?", params: ["th1"] });
    const jobRemaining = await daemon.call("sql.query", { sql: "SELECT COUNT(*) FROM nodetool_jobs WHERE project_id = ?", params: ["p1"] });
    expect((wfRemaining.payload as unknown[][])[0]?.[0]).toBe(0);
    expect((thRemaining.payload as unknown[][])[0]?.[0]).toBe(0);
    expect((msgRemaining.payload as unknown[][])[0]?.[0]).toBe(0);
    expect((jobRemaining.payload as unknown[][])[0]?.[0]).toBe(0);
  });

  it("T13-3 & T13-8: sketch-ora codec interoperates with native raster/ntlayer/history/stack.xml layout, validates CRC32 & lengths, and enforces decode budget on stored and deflated entries", async () => {
    const samplePng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const sampleDataUrl = `data:image/png;base64,${Buffer.from(samplePng).toString("base64")}`;
    const envelopeInner = { bounds: { x: 12, y: 24, width: 64, height: 64 }, image: sampleDataUrl };
    const ntlayerData = `ntlayer:${Buffer.from(JSON.stringify(envelopeInner), "utf8").toString("base64")}`;
    const envelopeObj = {
      format: "nodetool.sketch",
      version: 1,
      id: "11223344556677889900aabbccddeeff",
      width: 256,
      height: 128,
      background_color: "#ffffff",
      workflow_id: null,
      document: {
        sketch: {
          version: 3,
          canvas: { width: 256, height: 128 },
          layers: [
            { id: "grp1", name: "Group", type: "group", visible: true, opacity: 1, blendMode: "normal" },
            {
              id: "l1",
              name: "Raster",
              type: "raster",
              parentId: "grp1",
              visible: true,
              opacity: 0.75,
              blendMode: "multiply",
              transform: { x: 4, y: 6 },
              data: sampleDataUrl
            },
            {
              id: "l2",
              name: "Enveloped",
              type: "raster",
              visible: false,
              opacity: 1,
              blendMode: "normal",
              data: ntlayerData
            }
          ],
          history: [{ id: "h1", layerSnapshots: { l1: sampleDataUrl } }]
        },
        layerBindings: []
      }
    };

    const oraBytes = await encodeSketchOra(JSON.stringify(envelopeObj));
    // Verify ZIP text contains real stack.xml layer references & externalized paths (not raw inline base64 in nodetool/sketch.json).
    const rawLatin1 = Buffer.from(oraBytes).toString("latin1");
    expect(rawLatin1).toContain("image/openraster");
    expect(rawLatin1).toContain('src="data/l1.png"');
    expect(rawLatin1).toContain('composite-op="svg:multiply"');
    expect(rawLatin1).toContain("nodetool/history/0/l1.png");
    expect(rawLatin1).not.toContain(sampleDataUrl);

    // Round-trip decode restores raster data URLs, ntlayer envelopes, and history snapshots cleanly.
    const decoded = JSON.parse(await decodeSketchOra(oraBytes)) as typeof envelopeObj;
    expect(decoded.id).toBe(envelopeObj.id);
    expect(decoded.document.sketch.layers[1]?.data).toBe(sampleDataUrl);
    const decodedNtlayer = String(decoded.document.sketch.layers[2]?.data ?? "");
    expect(decodedNtlayer.startsWith("ntlayer:")).toBe(true);
    expect(JSON.parse(Buffer.from(decodedNtlayer.slice("ntlayer:".length), "base64").toString("utf8"))).toEqual(envelopeInner);
    expect(decoded.document.sketch.history[0]?.layerSnapshots.l1).toBe(sampleDataUrl);

    // Interoperate with a native-style archive where nodetool/sketch.json is DEFLATE-compressed (method 8)
    // alongside mergedimage.png / Thumbnails/thumbnail.png and stored data/l1.png.
    const buildZipCustom = (
      entries: Array<{ name: string; raw: Uint8Array; method: 0 | 8; corruptCrc?: boolean; fakeUncompSize?: number }>
    ): Uint8Array => {
      const crc32Local = (data: Uint8Array): number => {
        let c = 0xffffffff;
        for (const b of data) {
          c ^= b;
          for (let bit = 0; bit < 8; bit += 1) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const built = entries.map((e) => {
        const name = Buffer.from(e.name, "utf8");
        const payload = e.method === 8 ? new Uint8Array(deflateRawSync(e.raw)) : e.raw;
        const crc = (crc32Local(e.raw) ^ (e.corruptCrc ? 1 : 0)) >>> 0;
        return { name, payload, crc, method: e.method, uncomp: e.fakeUncompSize ?? e.raw.byteLength, offset: 0 };
      });
      let off = 0;
      let cdSize = 0;
      for (const b of built) {
        b.offset = off;
        off += 30 + b.name.byteLength + b.payload.byteLength;
        cdSize += 46 + b.name.byteLength;
      }
      const out = Buffer.alloc(off + cdSize + 22);
      let pos = 0;
      for (const b of built) {
        out.writeUInt32LE(0x04034b50, pos);
        out.writeUInt16LE(20, pos + 4);
        out.writeUInt16LE(0x0800, pos + 6);
        out.writeUInt16LE(b.method, pos + 8);
        out.writeUInt32LE(b.crc, pos + 14);
        out.writeUInt32LE(b.payload.byteLength, pos + 18);
        out.writeUInt32LE(b.uncomp, pos + 22);
        out.writeUInt16LE(b.name.byteLength, pos + 26);
        b.name.copy(out, pos + 30);
        Buffer.from(b.payload).copy(out, pos + 30 + b.name.byteLength);
        pos += 30 + b.name.byteLength + b.payload.byteLength;
      }
      for (const b of built) {
        out.writeUInt32LE(0x02014b50, pos);
        out.writeUInt16LE(20, pos + 4);
        out.writeUInt16LE(20, pos + 6);
        out.writeUInt16LE(0x0800, pos + 8);
        out.writeUInt16LE(b.method, pos + 10);
        out.writeUInt32LE(b.crc, pos + 16);
        out.writeUInt32LE(b.payload.byteLength, pos + 20);
        out.writeUInt32LE(b.uncomp, pos + 24);
        out.writeUInt16LE(b.name.byteLength, pos + 28);
        out.writeUInt32LE(b.offset, pos + 42);
        b.name.copy(out, pos + 46);
        pos += 46 + b.name.byteLength;
      }
      out.writeUInt32LE(0x06054b50, pos);
      out.writeUInt16LE(built.length, pos + 8);
      out.writeUInt16LE(built.length, pos + 10);
      out.writeUInt32LE(cdSize, pos + 12);
      out.writeUInt32LE(off, pos + 16);
      return new Uint8Array(out);
    };

    const nativeSketchJson = Buffer.from(
      JSON.stringify({
        format: "nodetool.sketch",
        version: 1,
        id: envelopeObj.id,
        width: 256,
        height: 128,
        document: { sketch: { version: 3, layers: [{ id: "l1", type: "raster", data: "data/l1.png" }] }, layerBindings: [] }
      }),
      "utf8"
    );
    const nativeDeflatedOra = buildZipCustom([
      { name: "mimetype", raw: Buffer.from("image/openraster"), method: 0 },
      { name: "mergedimage.png", raw: samplePng, method: 0 },
      { name: "Thumbnails/thumbnail.png", raw: samplePng, method: 0 },
      { name: "data/l1.png", raw: samplePng, method: 0 },
      { name: "nodetool/sketch.json", raw: nativeSketchJson, method: 8 }
    ]);
    const nativeDecoded = JSON.parse(await decodeSketchOra(nativeDeflatedOra)) as typeof envelopeObj;
    expect(nativeDecoded.document.sketch.layers[0]?.data).toBe(sampleDataUrl);

    // T13-8: Bad CRC-32 is rejected.
    const badCrcOra = buildZipCustom([
      { name: "mimetype", raw: Buffer.from("image/openraster"), method: 0 },
      { name: "nodetool/sketch.json", raw: nativeSketchJson, method: 0, corruptCrc: true }
    ]);
    await expect(decodeSketchOra(badCrcOra)).rejects.toThrow(/CRC-32/);

    // T13-8: Oversized STORED entry exceeding budget is rejected.
    const largeStoredOra = buildZipCustom([
      { name: "mimetype", raw: Buffer.from("image/openraster"), method: 0 },
      { name: "data/big.png", raw: new Uint8Array(4096).fill(7), method: 0 },
      { name: "nodetool/sketch.json", raw: nativeSketchJson, method: 0 }
    ]);
    await expect(decodeSketchOra(largeStoredOra, 1024)).rejects.toThrow(/budget/);

    // T13-8: Declared length mismatch on deflated entry is rejected.
    const badLenDeflateOra = buildZipCustom([
      { name: "mimetype", raw: Buffer.from("image/openraster"), method: 0 },
      { name: "nodetool/sketch.json", raw: nativeSketchJson, method: 8, fakeUncompSize: nativeSketchJson.byteLength + 10 }
    ]);
    await expect(decodeSketchOra(badLenDeflateOra)).rejects.toThrow(/expected/);

    // Plain OpenRaster archive with no nodetool/sketch.json returns "" (not mistaken for tracked NodeTool sketch).
    const plainOra = buildZipCustom([
      { name: "mimetype", raw: Buffer.from("image/openraster"), method: 0 },
      { name: "stack.xml", raw: Buffer.from('<image w="10" h="10"><stack/></image>'), method: 0 }
    ]);
    expect(await decodeSketchOra(plainOra)).toBe("");
  });

  it("T13-5: cross-project workflow move merges clean external edits and refuses conflicting/corrupt source edits without deleting source", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Source Proj",
      kind: "",
      deleted_at: null,
      folder: { path: "/srcproj", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set("project:p2", {
      id: "p2",
      user_id: OWNER,
      name: "Dest Proj",
      kind: "",
      deleted_at: null,
      folder: { path: "/dstproj", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const baseGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "base" } }],
      edges: []
    };
    const originalFileText = JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf-move-1",
      description: "base desc",
      tags: ["t1"],
      run_mode: "workflow",
      settings: {},
      graph: baseGraph
    });
    const originalHash = createHash("sha256").update(originalFileText).digest("hex");

    // External edit on disk adds node n2 and changes description (hash differs from stored file_hash!).
    const externallyEditedFileText = JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf-move-1",
      description: "edited externally on disk",
      tags: ["t1"],
      run_mode: "workflow",
      settings: {},
      graph: {
        nodes: [
          { id: "n1", type: "nodetool.constant.String", data: { value: "base" } },
          { id: "n2", type: "nodetool.constant.String", data: { value: "external-node" } }
        ],
        edges: []
      }
    });
    const externalHash = createHash("sha256").update(externallyEditedFileText).digest("hex");

    daemon.objects.set("workflow:wf-move-1", {
      id: "wf-move-1",
      user_id: OWNER,
      project_id: "p1",
      name: "Move Flow",
      description: "base desc",
      tags: ["t1"],
      run_mode: "workflow",
      settings: {},
      graph: baseGraph,
      file_path: "Workflows/Move-Flow.workflow.json",
      file_hash: originalHash,
      schema_version: 1,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>([
      ["/srcproj/Workflows/Move-Flow.workflow.json", new TextEncoder().encode(externallyEditedFileText)]
    ]);
    daemon.fileHashes.set("/srcproj/Workflows/Move-Flow.workflow.json", externalHash);

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: {
        ...recordingFiles(),
        async readFile(path) {
          const bytes = disk.get(path);
          if (!bytes) throw new Error(`ENOENT: ${path}`);
          return bytes;
        },
        async writeStream(target, stream) {
          const chunks: Uint8Array[] = [];
          for await (const c of stream) chunks.push(c);
          const merged = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          disk.set(target, merged);
        },
        async listDir() {
          return [];
        }
      },
      newId: makeIds(),
      now: () => NOW
    });

    // 1. Conflicting patch on description while source disk file also changed description -> rejects with conflict,
    //    publishes nothing and removes nothing!
    await expect(
      required(store.updateWorkflow, "updateWorkflow")({
        userId: OWNER,
        id: "wf-move-1",
        patch: { project_id: "p2", description: "app conflicting description" }
      })
    ).rejects.toMatchObject({ code: "conflict" });
    expect(daemon.publishedFiles).toHaveLength(0);
    expect(daemon.removedFiles).toHaveLength(0);

    // 2. Non-conflicting move (only changing project_id + tags) merges and preserves the external disk edit!
    const moved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf-move-1",
      patch: { project_id: "p2", tags: ["t1", "moved"] }
    });
    expect(moved).toMatchObject({
      id: "wf-move-1",
      project_id: "p2",
      description: "edited externally on disk",
      tags: ["t1", "moved"],
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "n2", data: { value: "external-node" } })
        ])
      }
    });
    const destPub = daemon.publishedFiles.find((f) => String(f.publish).startsWith("/dstproj/Workflows/"));
    expect(destPub).toBeDefined();
    const publishedJson = JSON.parse(new TextDecoder().decode(disk.get(`/staging/${String(destPub?.staged)}`)));
    expect(publishedJson.description).toBe("edited externally on disk");
    expect(publishedJson.graph.nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "n2", data: { value: "external-node" } })])
    );
    expect(daemon.removedFiles).toContainEqual({
      remove: "/srcproj/Workflows/Move-Flow.workflow.json",
      expectHash: externalHash
    });
  });

  it("T13P2-3 & T13P2-7: deleteProject cascades timeline_sequence_versions and commits DB delete before calling projects.disposeFolder", async () => {
    const caps = new Set([
      "rows.read.v1",
      "store.generic.v1",
      "projects.create.v1",
      "sql.v1"
    ]);
    const daemon = new FakeDaemon();
    daemon.capabilities = caps;
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Versioned Studio",
      kind: "",
      workspace_id: "ws1",
      deleted_at: null,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.seedSql(
      "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["p1", OWNER, "Versioned Studio", "", "ws1", BASE_TIME, BASE_TIME]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_workspaces (id, user_id, project_id, path, origin, is_default) VALUES (?, ?, ?, ?, ?, ?)",
      ["ws1", OWNER, "p1", "/tmp/proj-p1", "created", 0]
    );
    daemon.seedSql(
      "INSERT INTO timeline_sequences (id, user_id, project_id, name) VALUES (?, ?, ?, ?)",
      ["tl1", OWNER, "p1", "Main Cut"]
    );
    daemon.seedSql(
      "INSERT INTO timeline_sequence_versions (id, timeline_id, user_id, version) VALUES (?, ?, ?, ?)",
      ["tlv1", "tl1", OWNER, 1]
    );

    // 1. If the atomic DB commit fails, projects.disposeFolder MUST NOT be called.
    let failCommit = true;
    const callOrder: string[] = [];
    let workspaceExistedAtDispose = false;
    const guardedCall: DaemonCall = async (method, params, payload, options) => {
      if (method === "sql.tx.commit" && failCommit) {
        callOrder.push("sql.tx.commit:fail");
        throw Object.assign(new Error("simulated commit failure"), { code: "internal" });
      }
      if (method === "sql.tx.commit" || method === "projects.disposeFolder") {
        callOrder.push(method);
      }
      if (method === "projects.disposeFolder") {
        const ws = await daemon.call("sql.query", {
          sql: "SELECT COUNT(*) FROM nodetool_workspaces WHERE project_id = ?",
          params: ["p1"]
        });
        workspaceExistedAtDispose = (ws.payload as unknown[][])[0]?.[0] === 1;
      }
      return daemon.call(method, params, payload, options);
    };

    const store = createDaemonStore(guardedCall, OWNER, {
      capabilities: caps,
      newId: makeIds(),
      now: () => NOW
    });

    await expect(
      required(store.deleteProject, "deleteProject")({ userId: OWNER, id: "p1" })
    ).rejects.toMatchObject({ code: "internal" });
    expect(daemon.sent("projects.disposeFolder")).toHaveLength(0);
    // Project and workspace rows remain intact after rolled-back DB commit.
    const liveProj = await daemon.call("sql.query", { sql: "SELECT deleted_at FROM projects WHERE id = ?", params: ["p1"] });
    expect((liveProj.payload as unknown[][])[0]?.[0]).toBeNull();
    const liveWs = await daemon.call("sql.query", {
      sql: "SELECT COUNT(*) FROM nodetool_workspaces WHERE project_id = ?",
      params: ["p1"]
    });
    expect((liveWs.payload as unknown[][])[0]?.[0]).toBe(1);

    // 2. When DB commit succeeds, sql.tx.commit runs BEFORE projects.disposeFolder,
    //    nodetool_workspaces is still readable by projects.disposeFolder (which then deletes it),
    //    and timeline_sequences + timeline_sequence_versions are both cascaded to 0.
    failCommit = false;
    callOrder.length = 0;
    expect(await required(store.deleteProject, "deleteProject")({ userId: OWNER, id: "p1" })).toBe(true);
    expect(callOrder).toEqual(["sql.tx.commit", "projects.disposeFolder"]);
    expect(workspaceExistedAtDispose).toBe(true);

    const tlLeft = await daemon.call("sql.query", {
      sql: "SELECT COUNT(*) FROM timeline_sequences WHERE project_id = ?",
      params: ["p1"]
    });
    const tlvLeft = await daemon.call("sql.query", {
      sql: "SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = ?",
      params: ["tl1"]
    });
    const wsLeft = await daemon.call("sql.query", {
      sql: "SELECT COUNT(*) FROM nodetool_workspaces WHERE project_id = ?",
      params: ["p1"]
    });
    expect((tlLeft.payload as unknown[][])[0]?.[0]).toBe(0);
    expect((tlvLeft.payload as unknown[][])[0]?.[0]).toBe(0);
    expect((wsLeft.payload as unknown[][])[0]?.[0]).toBe(0);
  });

  it("T13P2-4: cross-project workflow move with null/empty file_hash treats source as unverified (merges or rejects conflict before removing)", async () => {
    const daemon = new FakeDaemon();
    daemon.capabilities = new Set(DOCUMENT_WRITE_CAPABILITIES);
    daemon.objects.set("project:p1", {
      id: "p1",
      user_id: OWNER,
      name: "Src",
      kind: "",
      deleted_at: null,
      folder: { path: "/srcproj", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });
    daemon.objects.set("project:p2", {
      id: "p2",
      user_id: OWNER,
      name: "Dst",
      kind: "",
      deleted_at: null,
      folder: { path: "/dstproj", is_accessible: true },
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const baseGraph = {
      nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "base" } }],
      edges: []
    };
    const diskEditedText = JSON.stringify({
      format: "nodetool.workflow",
      version: 1,
      id: "wf-unhashed",
      description: "disk edit while file_hash was null",
      tags: ["t1"],
      run_mode: "workflow",
      settings: {},
      graph: {
        nodes: [
          { id: "n1", type: "nodetool.constant.String", data: { value: "base" } },
          { id: "n2", type: "nodetool.constant.String", data: { value: "from-disk" } }
        ],
        edges: []
      }
    });
    const diskEditedHash = createHash("sha256").update(diskEditedText).digest("hex");

    daemon.objects.set("workflow:wf-unhashed", {
      id: "wf-unhashed",
      user_id: OWNER,
      project_id: "p1",
      name: "Unhashed Flow",
      description: "base desc",
      tags: ["t1"],
      run_mode: "workflow",
      settings: {},
      graph: baseGraph,
      file_path: "Workflows/Unhashed-Flow.workflow.json",
      file_hash: null,
      schema_version: 1,
      created_at: BASE_TIME,
      updated_at: BASE_TIME
    });

    const disk = new Map<string, Uint8Array>([
      ["/srcproj/Workflows/Unhashed-Flow.workflow.json", new TextEncoder().encode("{not valid json")]
    ]);

    const store = createDaemonStore(daemon.call, OWNER, {
      capabilities: new Set(DOCUMENT_WRITE_CAPABILITIES),
      files: {
        ...recordingFiles(),
        async readFile(path) {
          const bytes = disk.get(path);
          if (!bytes) throw new Error(`ENOENT: ${path}`);
          return bytes;
        },
        async writeStream(target, stream) {
          const chunks: Uint8Array[] = [];
          for await (const c of stream) chunks.push(c);
          const merged = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          disk.set(target, merged);
        },
        async listDir() {
          return [];
        }
      },
      newId: makeIds(),
      now: () => NOW
    });

    // 1. Corrupt unverified source with null file_hash -> rejects with conflict, no publish/remove.
    await expect(
      required(store.updateWorkflow, "updateWorkflow")({
        userId: OWNER,
        id: "wf-unhashed",
        patch: { project_id: "p2" }
      })
    ).rejects.toMatchObject({ code: "conflict" });
    expect(daemon.publishedFiles).toHaveLength(0);
    expect(daemon.removedFiles).toHaveLength(0);

    // 2. Valid disk file with conflicting description edit + null file_hash -> rejects with conflict.
    disk.set("/srcproj/Workflows/Unhashed-Flow.workflow.json", new TextEncoder().encode(diskEditedText));
    daemon.fileHashes.set("/srcproj/Workflows/Unhashed-Flow.workflow.json", diskEditedHash);
    await expect(
      required(store.updateWorkflow, "updateWorkflow")({
        userId: OWNER,
        id: "wf-unhashed",
        patch: { project_id: "p2", description: "app conflict" }
      })
    ).rejects.toMatchObject({ code: "conflict" });
    expect(daemon.publishedFiles).toHaveLength(0);
    expect(daemon.removedFiles).toHaveLength(0);

    // 3. Clean move with null file_hash merges disk edits and removes source with observed disk hash.
    const moved = await required(store.updateWorkflow, "updateWorkflow")({
      userId: OWNER,
      id: "wf-unhashed",
      patch: { project_id: "p2", tags: ["t1", "moved"] }
    });
    expect(moved).toMatchObject({
      id: "wf-unhashed",
      project_id: "p2",
      description: "disk edit while file_hash was null",
      tags: ["t1", "moved"],
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "n2", data: { value: "from-disk" } })
        ])
      }
    });
    expect(daemon.removedFiles).toContainEqual({
      remove: "/srcproj/Workflows/Unhashed-Flow.workflow.json",
      expectHash: diskEditedHash
    });
  });

  it("T13P2-5: sketch-ora emits valid PNG mergedimage.png and Thumbnails/thumbnail.png while preserving JPEG and WebP layers cleanly", async () => {
    const samplePng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const sampleJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const sampleWebp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const pngUrl = `data:image/png;base64,${Buffer.from(samplePng).toString("base64")}`;
    const jpegUrl = `data:image/jpeg;base64,${Buffer.from(sampleJpeg).toString("base64")}`;
    const webpUrl = `data:image/webp;base64,${Buffer.from(sampleWebp).toString("base64")}`;

    const doc = {
      format: "nodetool.sketch",
      version: 1,
      id: "aabbccddeeff00112233445566778899",
      width: 512,
      height: 256,
      background_color: "#224466",
      workflow_id: null,
      document: {
        sketch: {
          version: 3,
          canvas: { width: 512, height: 256 },
          layers: [
            { id: "png-layer", name: "PNG", type: "raster", visible: true, data: pngUrl },
            { id: "jpg-layer", name: "JPEG", type: "raster", visible: true, data: jpegUrl },
            { id: "webp-layer", name: "WebP", type: "raster", visible: true, data: webpUrl }
          ]
        },
        layerBindings: []
      }
    };

    const zipBytes = await encodeSketchOra(JSON.stringify(doc));
    // Parse stored ZIP entries directly to inspect mergedimage.png, Thumbnails/thumbnail.png, stack.xml, and layer rasters.
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const entries = new Map<string, Uint8Array>();
    let offset = 0;
    while (offset + 30 <= zipBytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
      const compSize = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const name = new TextDecoder().decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));
      const dataStart = offset + 30 + nameLen + extraLen;
      entries.set(name, zipBytes.subarray(dataStart, dataStart + compSize));
      offset = dataStart + compSize;
    }

    const inspectPng = (bytes: Uint8Array | undefined): { width: number; height: number; chunks: string[]; idat: Uint8Array } => {
      expect(bytes).toBeDefined();
      const b = bytes!;
      expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const chunks: string[] = [];
      let pos = 8;
      let width = 0;
      let height = 0;
      let idat = new Uint8Array();
      while (pos + 12 <= b.byteLength) {
        const len = dv.getUint32(pos, false);
        const type = new TextDecoder().decode(b.subarray(pos + 4, pos + 8));
        chunks.push(type);
        const payload = b.subarray(pos + 8, pos + 8 + len);
        if (type === "IHDR") {
          const ihdr = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          width = ihdr.getUint32(0, false);
          height = ihdr.getUint32(4, false);
        } else if (type === "IDAT") {
          idat = payload;
        }
        pos += 12 + len;
      }
      return { width, height, chunks, idat };
    };

    const merged = inspectPng(entries.get("mergedimage.png"));
    expect(merged.width).toBe(512);
    expect(merged.height).toBe(256);
    expect(merged.chunks).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);
    // Verify IDAT is valid zlib-compressed scanlines (256 rows * (1 + 512/8) = 16640 bytes).
    const ds = new DecompressionStream("deflate");
    const w = ds.writable.getWriter();
    const writeDone = w.write(new Uint8Array(merged.idat)).then(() => w.close());
    const r = ds.readable.getReader();
    let inflated = 0;
    while (true) {
      const { done, value } = await r.read();
      if (done) break;
      inflated += value.byteLength;
    }
    await writeDone;
    expect(inflated).toBe(256 * (1 + 512 / 8));

    const thumb = inspectPng(entries.get("Thumbnails/thumbnail.png"));
    expect(thumb.width).toBe(256);
    expect(thumb.height).toBe(128);
    expect(thumb.chunks).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);

    // JPEG and WebP rasters are stored cleanly in the archive, omitted from PNG-only stack.xml,
    // and round-trip losslessly on decodeSketchOra.
    expect(entries.get("data/png-layer.png")).toEqual(samplePng);
    expect(entries.get("data/jpg-layer.jpg")).toEqual(sampleJpeg);
    expect(entries.get("data/webp-layer.webp")).toEqual(sampleWebp);
    const stackXml = new TextDecoder().decode(entries.get("stack.xml"));
    expect(stackXml).toContain('src="data/png-layer.png"');
    expect(stackXml).not.toContain("jpg-layer.jpg");
    expect(stackXml).not.toContain("webp-layer.webp");

    const decoded = JSON.parse(await decodeSketchOra(zipBytes)) as typeof doc;
    expect(decoded.document.sketch.layers[0]?.data).toBe(pngUrl);
    expect(decoded.document.sketch.layers[1]?.data).toBe(jpegUrl);
    expect(decoded.document.sketch.layers[2]?.data).toBe(webpUrl);
  });

  it("ASTRA-DOC-BE-16: sketch-ora clears blobRef on decode and prefers edited inline pixels over stale blobRef on encode", async () => {
    const oldPng = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x01, 0xaa, 0xbb, 0xcc, 0xdd
    ]);
    const newPng = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x01, 0x11, 0x22, 0x33, 0x44
    ]);
    const digestHex = async (bytes: Uint8Array): Promise<string> => {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    };
    const oldSha = await digestHex(oldPng);
    const newSha = await digestHex(newPng);
    const oldRef = `ntlayer:${oldSha}`;
    const newDataUrl = `data:image/png;base64,${Buffer.from(newPng).toString("base64")}`;

    const readLayerBlob = async (sha: string): Promise<Uint8Array | null> =>
      sha === oldSha ? oldPng : null;

    // 1. Encode a blob-backed layer and decode it: blobRef sidecar must be cleared.
    const initialDoc = {
      format: "nodetool.sketch",
      version: 1,
      id: "sk-be16",
      width: 64,
      height: 64,
      background_color: "#ffffff",
      document: {
        sketch: {
          layers: [{ id: "layer-1", name: "Base", type: "raster", blobRef: oldRef, data: oldRef }]
        }
      }
    };
    const ora1 = await encodeSketchOra(JSON.stringify(initialDoc), { readLayerBlob });
    const decoded1 = JSON.parse(await decodeSketchOra(ora1)) as {
      document: { sketch: { layers: Array<Record<string, unknown>> } };
    };
    expect(decoded1.document.sketch.layers[0]?.data).toBe(
      `data:image/png;base64,${Buffer.from(oldPng).toString("base64")}`
    );
    expect(decoded1.document.sketch.layers[0]).not.toHaveProperty("blobRef");

    // 2. Even if an obsolete blobRef remains alongside newly edited inline pixels,
    //    encode must prefer the inline pixels and recompute blobRef.
    const staleSidecarDoc = {
      ...initialDoc,
      document: {
        sketch: {
          layers: [
            {
              id: "layer-1",
              name: "Base",
              type: "raster",
              blobRef: oldRef,
              data: newDataUrl
            }
          ]
        }
      }
    };
    const ora2 = await encodeSketchOra(JSON.stringify(staleSidecarDoc), { readLayerBlob });
    const decoded2 = JSON.parse(await decodeSketchOra(ora2)) as {
      document: { sketch: { layers: Array<Record<string, unknown>> } };
    };
    expect(decoded2.document.sketch.layers[0]?.data).toBe(newDataUrl);
    expect(decoded2.document.sketch.layers[0]).not.toHaveProperty("blobRef");

    // Check stored nodetool/sketch.json inside ora2 carries the recomputed blobRef.
    const view2 = new DataView(ora2.buffer, ora2.byteOffset, ora2.byteLength);
    const entries2 = new Map<string, Uint8Array>();
    let off2 = 0;
    while (off2 + 30 <= ora2.byteLength && view2.getUint32(off2, true) === 0x04034b50) {
      const compSize = view2.getUint32(off2 + 18, true);
      const nameLen = view2.getUint16(off2 + 26, true);
      const extraLen = view2.getUint16(off2 + 28, true);
      const name = new TextDecoder().decode(ora2.subarray(off2 + 30, off2 + 30 + nameLen));
      const dataStart = off2 + 30 + nameLen + extraLen;
      entries2.set(name, ora2.subarray(dataStart, dataStart + compSize));
      off2 = dataStart + compSize;
    }
    const storedJson2 = JSON.parse(
      new TextDecoder().decode(entries2.get("nodetool/sketch.json"))
    ) as { document: { sketch: { layers: Array<Record<string, unknown>> } } };
    expect(storedJson2.document.sketch.layers[0]?.blobRef).toBe(`ntlayer:${newSha}`);
    expect(entries2.get("data/layer-1.png")).toEqual(newPng);
  });
});

describe("regression tests for wire queries, nextIsoAfter, and run trace parents", () => {
  it("findRecastStoryboard sends query.recastOf and hydrates summary rows via documents.load", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    const fullBoard = {
      id: "sb-recast-1",
      projectId: "proj-1",
      name: "Recast Copy",
      document: { templateId: "tpl-1", recastKey: "sku-a", shots: [{ id: "s1" }] },
      updatedAt: "2026-04-01T10:00:00.000Z"
    };
    const call: DaemonCall = async (method, params) => {
      calls.push({ method, params });
      if (method === "rows.list") {
        const query = isRecord(params?.query) ? params.query : {};
        const recastOf = isRecord(query.recastOf) ? query.recastOf : null;
        if (recastOf?.templateId === "tpl-1" && recastOf?.recastKey === "sku-a") {
          return {
            result: {},
            payload: [
              {
                id: fullBoard.id,
                projectId: fullBoard.projectId,
                name: fullBoard.name,
                shotCount: 1,
                updatedAt: fullBoard.updatedAt
              }
            ]
          };
        }
        return { result: {}, payload: [] };
      }
      if (method === "documents.load" && params?.kind === "storyboard" && params?.id === fullBoard.id) {
        return { result: { revision: { updatedAt: fullBoard.updatedAt } }, payload: fullBoard };
      }
      throw new Error(`unexpected call: ${method}`);
    };

    const store = createDaemonStore(call, OWNER);
    const findRecastStoryboard = required(store.findRecastStoryboard, "findRecastStoryboard");

    const found = await findRecastStoryboard({
      userId: OWNER,
      projectId: "proj-1",
      templateId: "tpl-1",
      recastKey: "sku-a"
    });
    expect(found).toEqual(fullBoard);
    expect(calls).toEqual([
      {
        method: "rows.list",
        params: {
          kind: "storyboard",
          query: { projectId: "proj-1", recastOf: { templateId: "tpl-1", recastKey: "sku-a" } }
        }
      },
      {
        method: "documents.load",
        params: { kind: "storyboard", id: fullBoard.id }
      }
    ]);

    const missing = await findRecastStoryboard({
      userId: OWNER,
      projectId: "proj-1",
      templateId: "tpl-1",
      recastKey: "sku-missing"
    });
    expect(missing).toBeNull();
  });

  it("listJobs sends start_key instead of cursor and pageOf reads next_start_key", async () => {
    const sentQueries: Array<Record<string, unknown>> = [];
    const call: DaemonCall = async (method, params) => {
      if (method !== "rows.list" || params?.kind !== "job") {
        throw new Error(`unexpected call: ${method}`);
      }
      const query = isRecord(params.query) ? params.query : {};
      sentQueries.push(query);
      if (!query.start_key) {
        return {
          result: {},
          payload: { jobs: [{ id: "job-1" }], next_start_key: "cursor-page-2" }
        };
      }
      if (query.start_key === "cursor-page-2") {
        return {
          result: {},
          payload: { jobs: [{ id: "job-2" }], next_start_key: null }
        };
      }
      throw new Error(`unexpected start_key: ${String(query.start_key)}`);
    };

    expect(pageOf({ result: {}, payload: { jobs: [{ id: "j1" }], next_start_key: "k2" } })).toEqual({
      rows: [{ id: "j1" }],
      next: "k2"
    });

    const store = createDaemonStore(call, OWNER);
    const listJobs = required(store.listJobs, "listJobs");

    const page1 = await listJobs({ userId: OWNER, projectId: "proj-1", query: { limit: 1 } });
    expect(page1).toEqual({ rows: [{ id: "job-1" }], next: "cursor-page-2" });

    const page2 = await listJobs({
      userId: OWNER,
      projectId: "proj-1",
      query: { limit: 1 },
      cursor: page1.next
    });
    expect(page2).toEqual({ rows: [{ id: "job-2" }], next: null });

    expect(sentQueries).toEqual([
      { project_id: "proj-1", limit: 1 },
      { project_id: "proj-1", limit: 1, start_key: "cursor-page-2" }
    ]);
    expect(sentQueries[1]).not.toHaveProperty("cursor");
  });

  it("listScripts sends camelCase timelineId instead of timeline_id", async () => {
    const sentQueries: Array<Record<string, unknown>> = [];
    const call: DaemonCall = async (method, params) => {
      if (method !== "rows.list" || params?.kind !== "script") {
        throw new Error(`unexpected call: ${method}`);
      }
      sentQueries.push(isRecord(params.query) ? params.query : {});
      return { result: {}, payload: [{ id: "sc-1", name: "Intro" }] };
    };

    const store = createDaemonStore(call, OWNER);
    const listScripts = required(store.listScripts, "listScripts");

    const rows = await listScripts({
      userId: OWNER,
      projectId: "proj-1",
      timelineId: "tl-42",
      limit: 10
    });
    expect(rows).toEqual([{ id: "sc-1", name: "Intro" }]);
    expect(sentQueries).toEqual([{ projectId: "proj-1", limit: 10, timelineId: "tl-42" }]);
    expect(sentQueries[0]).not.toHaveProperty("timeline_id");
  });

  it("nextIsoAfter handles non-ISO timestamps without throwing RangeError or jumping backwards", () => {
    const fixedNow = () => new Date("2026-04-01T10:00:00.250Z");

    expect(nextIsoAfter("legacy", fixedNow)).toBe("2026-04-01T10:00:00.250Z");
    expect(nextIsoAfter("zzz-not-a-date", fixedNow)).toBe("2026-04-01T10:00:00.250Z");
    expect(nextIsoAfter("Thu, 01 Jan 2026 00:00:00 GMT", fixedNow)).toBe("2026-04-01T10:00:00.250Z");
    expect(nextIsoAfter("2026-04-01T10:00:00Z", fixedNow)).toBe("2026-04-01T10:00:01.000Z");
    expect(nextIsoAfter("2026-04-01T10:00:00.250Z", fixedNow)).toBe("2026-04-01T10:00:00.251Z");
  });

  it("registerRunTraceParents updates all rows in a trace atomically inside a sql.tx transaction", async () => {
    const daemon = new FakeDaemon();
    const now = new Date("2026-04-01T10:00:00.000Z");
    let seq = 0;
    const store = createDaemonStore(daemon.call, OWNER, {
      newId: () => (++seq).toString(16).padStart(32, "0"),
      now: () => now,
      capabilities: new Set(["sql.v1"])
    });
    const registerRunTrace = required(store.registerRunTrace, "registerRunTrace");
    const getRunTrace = required(store.getRunTrace, "getRunTrace");
    const registerRunTraceParents = required(store.registerRunTraceParents, "registerRunTraceParents");

    daemon.seedSql(
      "INSERT INTO nodetool_messages (id, user_id, thread_id, role, content, created_at) VALUES (?, ?, ?, 'user', 'hi', ?)",
      ["msg-trace-1", OWNER, "t-trace-1", now.toISOString()]
    );
    daemon.seedSql(
      "INSERT INTO nodetool_jobs (id, user_id, workflow_id, project_id, status, created_at, updated_at) VALUES (?, ?, ?, 'p1', 'running', ?, ?)",
      ["job-trace-1", OWNER, "wf-trace-1", now.toISOString(), now.toISOString()]
    );

    const root = await registerRunTrace({
      userId: OWNER,
      run: {
        kind: "chat",
        sourceId: "msg-trace-1",
        origin: "agent",
        parents: [{ kind: "thread", id: "t-trace-1" }]
      }
    });
    const child = await registerRunTrace({
      userId: OWNER,
      run: {
        kind: "workflow",
        sourceId: "job-trace-1",
        parentRunId: root.id,
        origin: "agent",
        parents: []
      }
    });

    const beforeCallCount = daemon.calls.length;
    await registerRunTraceParents({
      userId: OWNER,
      runId: child.id,
      parents: [
        { kind: "project", id: "p-shared" },
        { kind: "thread", id: "t-trace-1" }
      ]
    });

    const txMethods = daemon.calls.slice(beforeCallCount).map((entry) => entry.method);
    expect(txMethods[0]).toBe("sql.tx.begin");
    expect(txMethods.at(-1)).toBe("sql.tx.commit");
    expect(txMethods).toContain("sql.exec");

    const updatedRoot = await getRunTrace({ userId: OWNER, runId: root.id });
    const updatedChild = await getRunTrace({ userId: OWNER, runId: child.id });
    const expectedParents = expect.arrayContaining([
      { kind: "thread", id: "t-trace-1" },
      { kind: "message", id: "msg-trace-1" },
      { kind: "workflow", id: "wf-trace-1" },
      { kind: "job", id: "job-trace-1" },
      { kind: "project", id: "p-shared" }
    ]);
    expect(updatedRoot?.parents).toEqual(expectedParents);
    expect(updatedChild?.parents).toEqual(expectedParents);
    expect(updatedRoot?.parents).toHaveLength(5);
    expect(updatedChild?.parents).toHaveLength(5);

    // Missing run rolls back the transaction cleanly without throwing.
    const beforeMissingCount = daemon.calls.length;
    await registerRunTraceParents({
      userId: OWNER,
      runId: "f".repeat(32),
      parents: [{ kind: "project", id: "p-missing" }]
    });
    const missingMethods = daemon.calls.slice(beforeMissingCount).map((entry) => entry.method);
    expect(missingMethods).toEqual(["sql.tx.begin", "sql.query", "sql.tx.rollback"]);
  });
});

