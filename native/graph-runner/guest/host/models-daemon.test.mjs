// The daemon model service against a recorded daemon: each model method makes
// the daemon calls of daemon.md section 10 and answers the shapes the local
// repository answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DAEMON_MODEL_CALLS, DAEMON_MODEL_GAPS, createDaemonModels } from "./models-daemon.mjs";

// models.mjs opens SQLite through guest-only imports, so its method list is read as text.
const listed = readFileSync(new URL("./models.mjs", import.meta.url), "utf8")
  .match(/export const MODEL_METHODS = Object\.freeze\(\[([\s\S]*?)\]\)/);
const MODEL_METHOD_NAMES = [...(listed?.[1] ?? "").matchAll(/'(\w+)'/g)].map((match) => match[1]);

// The store methods of the daemon beyond the local model methods: the
// durable generation records, staged imports, the timeline attachment and
// the stored secrets (sidecar.md 3.4).
const DAEMON_ONLY_METHODS = [
  "acceptGeneration", "getGeneration", "claimGenerationLease", "renewGenerationLease", "bindGenerationRequest",
  "transitionGeneration", "settleGenerationAttachments", "getGenerationAttempt", "claimAttemptLease",
  "renewAttemptLease", "bindAttemptRequest", "transitionAttempt", "listDueGenerationAttempts",
  "recordGenerationOutput", "listGenerationOutputs", "saveGenerationOutput", "confirmGenerationOutput",
  "trackGenerationAttachment", "transitionGenerationAttachment", "listGenerationAttachments",
  "recordGenerationAttempt", "importStagedAsset", "loadTimelineDocument", "saveTimelineDocument",
  "getSecret", "createGenerationRecord", "updateGenerationRecord", "listGenerationsByRequestIds",
  "requestGenerationCancellation", "listGenerationsToReconcile", "listInterruptedGenerations",
  "createChatMessage", "getRunnableWorkflow", "getThreadProject", "listThreadGenerations",
  "ownsProject", "threadUsesTools"
];

const USER = "1";
const refusal = (code) => Object.assign(new Error(code), { code });

/** A daemon with rows by "kind:id" that records every call. */
function fakeDaemon(rows = {}) {
  const calls = [];
  let saves = 0;
  const call = async (method, params = {}, body) => {
    calls.push({ method, params, body });
    if (method === "rows.get") return { result: { cursor: {} }, payload: rows[`${params.kind}:${params.id}`] ?? null };
    if (method === "rows.list") {
      const found = Object.entries(rows).filter(([key]) => key.startsWith(`${params.kind}:`)).map(([, row]) => row)
        .filter((row) => params.query.parent_id === undefined || row.parent_id === params.query.parent_id);
      return { result: { nextCursor: "", hasMore: false }, payload: { [`${params.kind}s`]: found, next: null } };
    }
    if (method === "documents.load") {
      const row = rows[`${params.kind}:${params.id}`];
      if (!row) throw refusal("not_found");
      return { result: { revision: { updatedAt: row.updatedAt } }, payload: row };
    }
    if (method === "documents.save") {
      const key = `${params.kind}:${params.id}`;
      const current = rows[key];
      if (!current) throw refusal("not_found");
      const stamp = current.updatedAt ?? current.updated_at;
      if (params.base.updatedAt !== stamp) throw refusal("conflict");
      saves += 1;
      const next = `2026-01-01T00:00:0${saves}.000Z`;
      rows[key] = { ...current, ...body, updatedAt: next, updated_at: next };
      return { result: { revision: { updatedAt: next } }, payload: null };
    }
    if (method === "settings.get") {
      const map = { FONT_PATH: "/fonts", OPENAI_API_KEY: null };
      const settings = Object.fromEntries((body?.keys ?? []).filter((key) => key in map).map((key) => [key, map[key]]));
      return { result: {}, payload: { settings } };
    }
    if (method === "settings.list") {
      return { result: {}, payload: { settings: [
        { env_var: "FONT_PATH", value: "/fonts", description: "Fonts", is_secret: false },
        { env_var: "OPENAI_API_KEY", value: "****", description: "Key", is_secret: true }] } };
    }
    if (method === "threads.update" || method === "threads.remove" || method === "entities.remove") {
      if (!rows[`${method.startsWith("threads") ? "thread" : "asset"}:${body.id}`]) throw refusal("not_found");
      return { result: {}, payload: { id: body.id, title: body.title } };
    }
    if (method === "projects.create") throw refusal("unsupported");
    return { result: {}, payload: { id: "new", ...body } };
  };
  return { call, calls, rows };
}

function models(daemon, extra = {}) {
  let n = 0;
  return createDaemonModels({ userId: USER, call: daemon.call, localPath: null,
    mutationId: () => String(++n).padStart(32, "0"), ...extra }).interfaces;
}

test("every model method has a daemon call and an implementation, or is a named gap", () => {
  const daemon = fakeDaemon();
  const interfaces = models(daemon);
  assert.ok(MODEL_METHOD_NAMES.length > 50);
  const served = [...MODEL_METHOD_NAMES.filter((name) => !DAEMON_MODEL_GAPS.includes(name)), ...DAEMON_ONLY_METHODS];
  for (const name of served) {
    assert.equal(typeof interfaces[name], "function", `${name} is implemented`);
    assert.equal(typeof DAEMON_MODEL_CALLS[name], "string", `${name} names its daemon method`);
  }
  assert.deepEqual(Object.keys(interfaces).sort(), [...served].sort());
  assert.deepEqual(Object.keys(DAEMON_MODEL_CALLS).sort(), [...served].sort());
});

test("a method refuses another owner before any daemon call", () => {
  const daemon = fakeDaemon();
  assert.throws(() => models(daemon).getThread({ userId: "2", id: "t" }), /not authorized/);
  assert.equal(daemon.calls.length, 0);
});

test("thread and message methods are rows.write.v1 calls", async () => {
  const daemon = fakeDaemon({ "thread:t1": { id: "t1", title: "Old" } });
  const m = models(daemon);
  assert.deepEqual(await m.getThread({ userId: USER, id: "t1" }), { id: "t1", title: "Old" });
  assert.equal(await m.getThread({ userId: USER, id: "none" }), null);
  await m.createThread({ userId: USER, projectId: "p1", input: { title: "T" } });
  assert.deepEqual(daemon.calls.at(-1), { method: "threads.create", params: {},
    body: { project_id: "p1", workflow_id: null, title: "T", kind: "chat" } });
  assert.deepEqual(await m.createThread({ userId: USER, input: { id: "t1" } }), { id: "t1", title: "Old" });
  assert.equal(await m.updateThread({ userId: USER, id: "none", patch: { title: "x" } }), null);
  assert.equal(await m.deleteThread({ userId: USER, id: "none" }), false);
  assert.equal(await m.deleteThread({ userId: USER, id: "t1" }), true);
  assert.equal(daemon.calls.at(-1).method, "threads.remove");
  await m.createMessage({ userId: USER, req: { thread_id: "t1", role: "user", content: "hi" } });
  assert.deepEqual(daemon.calls.at(-1), { method: "messages.create", params: {},
    body: { thread_id: "t1", role: "user", content: "hi", ensure_thread: true } });
  const page = await m.listMessages({ userId: USER, query: { thread_id: "t1" }, cursor: "c" });
  assert.deepEqual(page, { rows: [], next: null });
  assert.deepEqual(daemon.calls.at(-1).params, { kind: "message", query: { thread_id: "t1", cursor: "c" } });
});

test("a timeline update is documents.save on the caller's base, and a stale base is a conflict", async () => {
  const daemon = fakeDaemon({ "timeline:tl": { id: "tl", name: "A", updatedAt: "2026-01-01T00:00:00.000Z" } });
  const m = models(daemon);
  const saved = await m.updateTimelineSequence({ userId: USER, id: "tl", sequence: { name: "B" },
    baseUpdatedAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(saved.name, "B");
  const save = daemon.calls.find((entry) => entry.method === "documents.save");
  assert.deepEqual(save.params, { kind: "timeline", id: "tl", mutationId: "00000000000000000000000000000001",
    base: { updatedAt: "2026-01-01T00:00:00.000Z" } });
  await assert.rejects(m.updateTimelineSequence({ userId: USER, id: "tl", sequence: { name: "C" },
    baseUpdatedAt: "2026-01-01T00:00:00.000Z" }), (error) => error.code === "conflict");
  assert.equal(daemon.rows["timeline:tl"].name, "B");
  assert.equal(await m.getTimelineSequence({ userId: USER, id: "none" }), null);
});

test("entity methods read asset rows and write through entities.*", async () => {
  const marker = { nodetool_entity: { kind: "prop", name: "Cube", descriptor: "red" } };
  const daemon = fakeDaemon({
    "asset:a1": { id: "a1", content_type: "image/png", project_id: "default", metadata: marker },
    "asset:a2": { id: "a2", content_type: "image/png", project_id: "default", metadata: null }
  });
  const m = models(daemon);
  const entity = await m.getEntity({ userId: USER, id: "a1" });
  assert.equal(entity.id, "a1");
  assert.equal(entity.name, "Cube");
  assert.equal(await m.getEntity({ userId: USER, id: "a2" }), null);
  assert.deepEqual((await m.listEntities({ userId: USER, kind: "prop" })).map((item) => item.id), ["a1"]);
  await m.upsertEntity({ userId: USER, kind: "prop", name: "Cube", descriptor: "blue", imageAssetId: "a2" });
  assert.deepEqual(daemon.calls.at(-1), { method: "entities.upsert", params: {},
    body: { kind: "prop", name: "Cube", descriptor: "blue", imageAssetId: "a2" } });
  assert.equal(await m.deleteEntity({ userId: USER, id: "none" }), false);
  assert.equal(await m.deleteEntity({ userId: USER, id: "a1" }), true);
});

test("settings come from settings.list and a secret has no value", async () => {
  const m = models(fakeDaemon());
  assert.equal(await m.getSetting({ userId: USER, key: "FONT_PATH" }), "/fonts");
  assert.equal(await m.getSetting({ userId: USER, key: "OPENAI_API_KEY" }), null);
  assert.deepEqual((await m.listSettings({ userId: USER })).map((row) => row.key), ["FONT_PATH", "OPENAI_API_KEY"]);
});

test("a refusal of the daemon rejects with its code", async () => {
  const m = models(fakeDaemon());
  await assert.rejects(m.createProject({ userId: USER, input: { name: "P" } }), (error) => error.code === "unsupported");
});

test("a workflow read unwraps the row from the role wrapper of rows.get, and an update saves on its revision", async () => {
  const stored = { id: "w1", name: "Old", graph: { nodes: [], edges: [] }, updated_at: "2026-01-01T00:00:00.000Z" };
  const daemon = fakeDaemon({ "workflow:w1": { workflow: stored, role: "owner" } });
  // documents.save writes the stored row, which rows.get wraps.
  const call = async (method, params, body) => {
    if (method !== "documents.save") return daemon.call(method, params, body);
    daemon.calls.push({ method, params, body });
    const current = daemon.rows["workflow:w1"].workflow;
    if (params.base.updatedAt !== current.updated_at) throw refusal("validation");
    daemon.rows["workflow:w1"] = { workflow: { ...current, ...body, updated_at: "2026-01-01T00:00:01.000Z" }, role: "owner" };
    return { result: {}, payload: null };
  };
  const m = models({ ...daemon, call });
  assert.deepEqual(await m.getWorkflow({ userId: USER, id: "w1" }), stored);
  assert.equal(await m.getWorkflow({ userId: USER, id: "none" }), null);
  const updated = await m.updateWorkflow({ userId: USER, id: "w1", patch: { name: "New" } });
  assert.equal(updated.name, "New");
  assert.equal(updated.id, "w1");
  const save = daemon.calls.find((entry) => entry.method === "documents.save");
  assert.deepEqual(save.params.base, { updatedAt: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual(save.body, { name: "New", graph: { nodes: [], edges: [] } });
  assert.equal(await m.updateWorkflow({ userId: USER, id: "none", patch: { name: "x" } }), null);
});

test("the projects.* methods send their input as params and no payload", async () => {
  const daemon = fakeDaemon();
  const call = (method, params, body) => daemon.call(method === "projects.create" ? "projects.create.ok" : method, params, body);
  const m = models({ ...daemon, call });
  await m.createProject({ userId: USER, input: { name: "P" } });
  await m.updateProject({ userId: USER, id: "p1", patch: { name: "Q" } });
  await m.deleteProject({ userId: USER, id: "p1" });
  assert.deepEqual(daemon.calls.map((entry) => [entry.method, entry.params, entry.body]), [
    ["projects.create.ok", { name: "P" }, undefined],
    ["projects.update", { id: "p1", patch: { name: "Q" } }, undefined],
    ["projects.remove", { id: "p1" }, undefined]
  ]);
});

test("a list names the project in the field its read takes", async () => {
  const daemon = fakeDaemon();
  const m = models(daemon);
  const queryOf = () => daemon.calls.at(-1).params;
  await m.listTimelineSequences({ userId: USER, projectId: "p1" });
  assert.deepEqual(queryOf(), { kind: "timeline", query: { limit: 50, projectId: "p1" } });
  await m.listScripts({ userId: USER, projectId: "p1" });
  assert.deepEqual(queryOf(), { kind: "script", query: { limit: 50, projectId: "p1" } });
  await m.listImageDocuments({ userId: USER, projectId: "p1" });
  assert.deepEqual(queryOf(), { kind: "image_document", query: { limit: 50, projectId: "p1" } });
  await m.findRecastStoryboard({ userId: USER, projectId: "p1", templateId: "t", recastKey: "k" });
  assert.deepEqual(queryOf(), { kind: "storyboard", query: { limit: 1000, projectId: "p1" } });
  for (const [method, kind] of [["listAssets", "asset"], ["listWorkflows", "workflow"], ["listJobs", "job"], ["listThreads", "thread"]]) {
    await m[method]({ userId: USER, projectId: "p1" });
    assert.deepEqual(queryOf(), { kind, query: { project_id: "p1" } });
  }
  await m.listTimelineSequences({ userId: USER, projectId: "default" });
  assert.deepEqual(queryOf(), { kind: "timeline", query: { limit: 50 } });
});

test("createAsset stages, writes bytes, imports, and returns the asset row", async () => {
  const written = new Map();
  const daemon = fakeDaemon();
  const call = async (method, params, body) => {
    daemon.calls.push({ method, params, body });
    if (method === "assets.stage") {
      return { result: { handle: "h1", assetId: "h1", path: "/staging/h1.part" }, payload: null };
    }
    if (method === "assets.import") {
      return {
        result: { replayed: false },
        payload: {
          id: params.handle,
          name: "hero.png",
          content_type: "image/png",
          project_id: "p1",
          metadata: params.metadata ?? null
        }
      };
    }
    return daemon.call(method, params, body);
  };
  const m = models({ ...daemon, call }, {
    files: {
      writeFile: async (path, bytes) => { written.set(path, new Uint8Array(bytes)); },
      unlink: async () => {}
    }
  });
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const created = await m.createAsset({
    userId: USER,
    name: "hero.png",
    contentType: "image/png",
    content: bytes,
    projectId: "p1",
    parentId: "f1",
    metadata: { origin: "test" },
    workflowId: "w1",
    jobId: "j1"
  });
  assert.equal(created.id, "h1");
  assert.deepEqual(written.get("/staging/h1.part"), bytes);
  assert.deepEqual(daemon.calls.map((c) => [c.method, c.params]), [
    ["assets.stage", { name: "hero.png", contentType: "image/png", projectId: "p1" }],
    ["assets.import", { handle: "h1", parentId: "f1", metadata: { origin: "test" }, workflowId: "w1", jobId: "j1" }]
  ]);
  assert.throws(() => m.createAsset({ userId: "2", name: "x.png", content: bytes }), /not authorized/);
  await assert.rejects(m.createAsset({ userId: USER, name: "x.png", content: "not-bytes" }), TypeError);
});

test("createAsset discards staged handle on write error and falls back to source on EACCES", async () => {
  const daemon = fakeDaemon();
  const call = async (method, params, body) => {
    daemon.calls.push({ method, params, body });
    if (method === "assets.stage") {
      return { result: { handle: "h2", assetId: "h2", path: "/outside/h2.part" }, payload: null };
    }
    if (method === "assets.discard") return { result: {}, payload: null };
    if (method === "assets.import") {
      return { result: { replayed: false }, payload: { id: "h2", name: "a.bin", content_type: "application/octet-stream", metadata: null } };
    }
    return daemon.call(method, params, body);
  };
  const failing = models({ ...daemon, call }, {
    files: {
      writeFile: async () => { throw new Error("disk full"); },
      unlink: async () => {}
    }
  });
  await assert.rejects(failing.createAsset({ userId: USER, name: "a.bin", content: new Uint8Array([9]) }), /disk full/);
  assert.deepEqual(daemon.calls.map((c) => c.method), ["assets.stage", "assets.discard"]);

  daemon.calls.length = 0;
  const written = new Map();
  const unlinked = [];
  const fallback = models({ ...daemon, call }, {
    files: {
      tempDir: () => "/workspace",
      writeFile: async (path, bytes) => {
        if (path.startsWith("/outside/")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        written.set(path, new Uint8Array(bytes));
      },
      unlink: async (path) => { unlinked.push(path); }
    }
  });
  const imported = await fallback.createAsset({ userId: USER, name: "a.bin", content: new Uint8Array([7, 8]) });
  assert.equal(imported.id, "h2");
  assert.deepEqual(written.get("/workspace/nodetool-stage-h2.bin"), new Uint8Array([7, 8]));
  assert.deepEqual(unlinked, ["/workspace/nodetool-stage-h2.bin"]);
  assert.deepEqual(daemon.calls.at(-1), {
    method: "assets.import",
    params: { handle: "h2", source: "/workspace/nodetool-stage-h2.bin" },
    body: undefined
  });
});

test("updateAssetBytes stages, writes bytes, replaces via assets.replaceBytes, and discards on failure", async () => {
  const existing = { id: "a1", name: "note.txt", content_type: "text/plain", project_id: "p1", metadata: { v: 1 } };
  const daemon = fakeDaemon({ "asset:a1": existing });
  const written = new Map();
  const call = async (method, params, body) => {
    if (method === "assets.stage") {
      daemon.calls.push({ method, params, body });
      return { result: { handle: "h3", assetId: "h3", path: "/staging/h3.part" }, payload: null };
    }
    if (method === "assets.replaceBytes") {
      daemon.calls.push({ method, params, body });
      if (params.id === "fail") throw refusal("internal");
      return {
        result: {},
        payload: { id: params.id, name: "note.txt", content_type: "text/plain", metadata: { v: 2 } }
      };
    }
    if (method === "assets.discard") {
      daemon.calls.push({ method, params, body });
      return { result: {}, payload: null };
    }
    return daemon.call(method, params, body);
  };
  const m = models({ ...daemon, call }, {
    files: {
      writeFile: async (path, bytes) => { written.set(path, new Uint8Array(bytes)); },
      unlink: async () => {}
    }
  });
  assert.equal(await m.updateAssetBytes({ userId: USER, assetId: "missing", content: new Uint8Array([1]) }), null);
  assert.deepEqual(daemon.calls.map((c) => c.method), ["rows.get"]);

  daemon.calls.length = 0;
  const updated = await m.updateAssetBytes({
    userId: USER,
    assetId: "asset://a1.txt",
    content: new Uint8Array([4, 5, 6])
  });
  assert.deepEqual(updated, { id: "a1", name: "note.txt", content_type: "text/plain", metadata: { v: 2 } });
  assert.deepEqual(written.get("/staging/h3.part"), new Uint8Array([4, 5, 6]));
  assert.deepEqual(daemon.calls.map((c) => [c.method, c.params]), [
    ["rows.get", { kind: "asset", id: "a1" }],
    ["assets.stage", { name: "note.txt", contentType: "text/plain", projectId: "p1" }],
    ["assets.replaceBytes", { id: "a1", handle: "h3" }]
  ]);

  daemon.rows["asset:fail"] = { id: "fail", name: "bad.txt", content_type: "text/plain", project_id: "p1" };
  daemon.calls.length = 0;
  await assert.rejects(
    m.updateAssetBytes({ userId: USER, assetId: "fail", content: new Uint8Array([1]) }),
    (error) => error.code === "internal"
  );
  assert.deepEqual(daemon.calls.map((c) => c.method), ["rows.get", "assets.stage", "assets.replaceBytes", "assets.discard"]);
  assert.throws(() => m.updateAssetBytes({ userId: "2", assetId: "a1", content: new Uint8Array([1]) }), /not authorized/);
});
