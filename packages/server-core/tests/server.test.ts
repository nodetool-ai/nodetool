import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, TokenType } from "@nodetool-ai/auth";
import { resolveResourceId, type Repository, type ResourceDocument, type ResourceKind } from "@nodetool-ai/models-core";
import { pack, unpack } from "msgpackr";
import { createServerCore } from "../src/index.js";
class TestAuth extends AuthProvider {
  async verifyToken(token: string) {
    if (token === "guest-session") {
      return { ok: true, userId: "guest-1", tokenType: TokenType.GUEST };
    }
    if (token === "static-token") {
      return { ok: true, userId: "alice", tokenType: TokenType.STATIC };
    }
    return {
      ok: token === "alice" || token === "bob" || token === "app-session",
      userId: token,
      tokenType: token === "app-session" ? TokenType.APP_SESSION : TokenType.USER
    };
  }
}
function memoryRepository(): Repository {
  const records = new Map<ResourceKind, ResourceDocument[]>();
  return {
    async put(kind, userId, document) {
      const rows = records.get(kind) ?? [];
      const value = { ...document, id: document.id ?? randomBytes(16).toString("hex"), user_id: userId, created_at: "now", updated_at: "now" };
      records.set(kind, [...rows.filter(row => row.id !== value.id), value]);
      return value;
    },
    async get(kind, userId, id) { return resolveResourceId((records.get(kind) ?? []).filter(row => row.user_id === userId), id); },
    async list(kind, userId) { return (records.get(kind) ?? []).filter(row => row.user_id === userId); },
    async delete(kind, userId, id) {
      const found = await this.get(kind, userId, id);
      if (!found) return false;
      records.set(kind, (records.get(kind) ?? []).filter(row => row.id !== found.id));
      return true;
    },
    close() {}
  };
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map(action => action())); });
async function fixture(diagnostics: readonly unknown[] = []) {
  const directory = await mkdtemp(join(tmpdir(), "nodetool-host-"));
  const repository = memoryRepository();
  const app = await createServerCore({ repository, auth: new TestAuth(), assetDirectory: directory, executor: { validate: () => diagnostics, run: async () => ({ result: "ok" }) } });
  cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return { app, repository };
}
describe("authenticated lean host", () => {
  it("bounds socket output and replay while allowing disconnected work to finish", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-backpressure-"));
    const repository = memoryRepository();
    const workflow = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const app = await createServerCore({ repository, auth: new TestAuth(), assetDirectory: directory, executor: { validate: () => [], run: async ({ emit }) => {
      emit({ type: "chunk", content: "x".repeat(1024 * 1024) });
      return { result: "kept" };
    } } });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
    await app.ready();
    const socket = await app.injectWS("/ws?api_key=alice");
    const closed = new Promise<number>(resolve => socket.once("close", resolve));
    const jobId = "backpressure-fixture";
    socket.send(pack({ command: "run_job", data: { job_id: jobId, workflow_id: workflow.id } }));
    expect(await closed).toBe(1013);
    let job = await repository.get("jobs", "alice", jobId);
    for (let attempt = 0; job?.status === "running" && attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1));
      job = await repository.get("jobs", "alice", jobId);
    }
    expect(job?.status).toBe("completed");
    const reconnect = await app.injectWS("/ws?api_key=alice");
    const header = new Promise<Record<string, unknown>>(resolve => reconnect.on("message", bytes => { const frame = unpack(bytes); if (frame.type === "job_resumed") resolve(frame); }));
    reconnect.send(pack({ command: "reconnect_job", data: { job_id: jobId, last_seq: 0 } }));
    expect(await header).toMatchObject({ status: "finished", replay_incomplete: true, replay_count: 1 });
    reconnect.close();
  });
  it("preserves client job identity and replays owner scoped reconnects", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-reconnect-"));
    const repository = memoryRepository();
    const workflow = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const app = await createServerCore({ repository, auth: new TestAuth(), assetDirectory: directory, executor: { validate: () => [], run: async ({ signal, emit }) => {
      emit({ type: "node_update", node_id: "fixture", status: "running" });
      return new Promise(resolve => signal.addEventListener("abort", () => resolve({ cancelled: true }), { once: true }));
    } } });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
    await app.ready();
    const first = await app.injectWS("/ws?api_key=alice");
    const waitFor = (socket: typeof first, predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { socket.removeListener("message", receive); reject(new Error("Missing expected frame")); }, 3000);
      const receive = (bytes: Buffer): void => { const frame = unpack(bytes); if (predicate(frame)) { clearTimeout(timeout); socket.removeListener("message", receive); resolve(frame); } };
      socket.on("message", receive);
    });
    const jobId = "0123456789abcdef0123456789abcdef";
    const running = waitFor(first, frame => frame.type === "node_update");
    first.send(pack({ command: "run_job", data: { job_id: jobId, workflow_id: workflow.id } }));
    const initial = await running;
    expect(initial).toMatchObject({ job_id: jobId, workflow_id: workflow.id });
    expect(initial.job_seq).toBe(2);
    const duplicate = waitFor(first, frame => frame.type === "job_update" && frame.status === "failed");
    first.send(pack({ command: "run_job", data: { job_id: jobId, workflow_id: workflow.id } }));
    expect(await duplicate).toMatchObject({ job_id: jobId, workflow_id: workflow.id, status: "failed", error: "Job ID already exists" });
    expect(await repository.list("jobs", "alice")).toHaveLength(1);
    first.close();
    const other = await app.injectWS("/ws?api_key=bob");
    const denied = waitFor(other, frame => frame.type === "job_update");
    other.send(pack({ command: "reconnect_job", data: { job_id: jobId, workflow_id: workflow.id, last_seq: 0 } }));
    expect(await denied).toMatchObject({ status: "failed", error: "Job not found" });
    other.send(pack({ command: "cancel_job", data: { job_id: jobId } }));
    const resumed = await app.injectWS("/ws?api_key=alice");
    const header = waitFor(resumed, frame => frame.type === "job_resumed");
    const replay = waitFor(resumed, frame => frame.type === "node_update");
    resumed.send(pack({ command: "reconnect_job", data: { job_id: jobId, workflow_id: workflow.id, last_seq: 1 } }));
    expect(await header).toMatchObject({ job_id: jobId, workflow_id: workflow.id, status: "running", replay_count: 1 });
    expect((await replay).job_seq).toBe(2);
    const terminal = waitFor(resumed, frame => frame.status === "cancelled");
    resumed.send(pack({ command: "cancel_job", data: { job_id: jobId } }));
    const ended = await terminal;
    expect(ended).toMatchObject({ job_id: jobId, workflow_id: workflow.id, result: { cancelled: true } });
    const finishedHeader = waitFor(resumed, frame => frame.type === "job_resumed");
    const finished = waitFor(resumed, frame => frame.status === "cancelled");
    resumed.send(pack({ command: "reconnect_job", data: { job_id: jobId, last_seq: 2 } }));
    expect(await finishedHeader).toMatchObject({ status: "finished", replay_count: 1 });
    expect((await finished).result).toEqual({ cancelled: true });
    other.close(); resumed.close();
  });

  it("paginates tenant workflows with mode and project filters", async () => {
    const { app, repository } = await fixture();
    const graph = { nodes: [], edges: [] };
    await repository.put("workflows", "alice", { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", graph, project_id: "one", run_mode: "workflow" });
    await repository.put("workflows", "alice", { id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", graph, project_id: "one", run_mode: "workflow" });
    await repository.put("workflows", "alice", { graph, project_id: "two", run_mode: "workflow" });
    await repository.put("workflows", "alice", { graph, project_id: "one", run_mode: "chat" });
    await repository.put("workflows", "bob", { graph, project_id: "one", run_mode: "workflow" });
    const headers = { authorization: "Bearer alice" };
    const first = (await app.inject({ method: "GET", url: "/api/workflows?limit=1&project_id=one", headers })).json();
    expect(first.workflows.map((row: { id: string }) => row.id)).toEqual(["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]);
    expect(first.next).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const second = (await app.inject({ method: "GET", url: `/api/workflows?limit=1&project_id=one&cursor=${first.next}`, headers })).json();
    expect(second.workflows.map((row: { id: string }) => row.id)).toEqual(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    expect(second.next).toBeNull();
    const chat = (await app.inject({ method: "GET", url: "/api/workflows?run_mode=chat", headers })).json();
    expect(chat.workflows).toHaveLength(1);
  });
  it("returns not found when running a missing or another tenant's workflow", async () => {
    const { app, repository } = await fixture();
    const saved = await repository.put("workflows", "bob", { graph: { nodes: [], edges: [] } });
    for (const id of ["missing", saved.id]) {
      const response = await app.inject({ method: "POST", url: `/api/workflows/${id}/run`, headers: { authorization: "Bearer alice" }, payload: {} });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Workflow not found" });
    }
  });

  it("contains terminal persistence failures and emits a sanitized failure", async () => {
    const { app, repository } = await fixture();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const originalPut = repository.put;
    repository.put = async (kind, userId, document) => {
      if (kind === "jobs" && document.status !== "running") {
        throw new Error("SQLITE_FULL: private database path");
      }
      return originalPut(kind, userId, document);
    };
    const log = vi.spyOn(app.log, "error");
    await app.ready();
    const socket = await app.injectWS("/ws?api_key=alice");
    const failed = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No persistence failure event")), 3000);
      socket.on("message", bytes => {
        const event = unpack(bytes);
        if (event.status === "failed") { clearTimeout(timeout); resolve(event); }
      });
    });
    socket.send(pack({ command: "run_job", data: { workflow_id: saved.id } }));
    expect(await failed).toMatchObject({ status: "failed", error: "Saving job status failed" });
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("private database path");
    const serverSocket = [...app.websocketServer.clients][0];
    if (!serverSocket) { throw new Error("Missing server socket"); }
    vi.spyOn(serverSocket, "send").mockImplementation(() => { throw new Error("Socket closed during emit"); });
    socket.send(pack({ command: "run_job", data: { workflow_id: saved.id } }));
    await vi.waitFor(() => expect(log.mock.calls.some(call => call[1] === "Sending job failure event failed")).toBe(true));
    socket.close();
  });
  it("accepts existing multipart file and metadata fields without decoding", async () => {
    const { app } = await fixture();
    const boundary = "nodetool-fixture";
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="asset"\r\n\r\n{"name":"stored binary"}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="fixture.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      Buffer.from([0, 255, 128, 4]), Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const result = await app.inject({ method: "POST", url: "/api/assets", headers: { authorization: "Bearer alice", "content-type": `multipart/form-data; boundary=${boundary}` }, payload });
    expect(result.statusCode).toBe(200);
    expect(result.json().name).toBe("stored binary");
    expect(result.json().size).toBe(4);
  });
  it("requires bearer headers on HTTP and rejects application-scoped sessions", async () => {
    const { app } = await fixture();
    expect((await app.inject({ url: "/api/workflows?api_key=alice" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/workflows", headers: { cookie: "api_key=alice" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/workflows", headers: { authorization: "Bearer app-session" } })).statusCode).toBe(401);
  });
  it.each(["FEATURE_NOT_INSTALLED", "FEATURE_NOT_CONFIGURED", "FEATURE_INITIALIZATION_FAILED"])("preserves %s recovery in HTTP and MsgPack without changing saved graphs", async code => {
    const recovery = [{featureId:"automation",packId:"automation",packageName:"@nodetool-ai/automation-nodes",installCommand:"nodetool packs add automation --yes",configuration:"Configure openBrowser with isolatedBrowserService(browser).",restart:"Restart the configured server and retry.",authorizationRequired:true}];
    const issue = { nodeType: "lib.browser.Screenshot", code, featureIds: ["automation"], recovery };
    const { app, repository } = await fixture([issue]);
    const graph = { nodes: [], edges: [] };
    const saved = await repository.put("workflows", "alice", { graph });
    const response = await app.inject({ method: "POST", url: `/api/workflows/${saved.id}/run`, headers: { authorization: "Bearer alice" }, payload: {} });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code, validation_issues: [issue] });
    expect((await repository.get("workflows", "alice", saved.id))?.graph).toEqual(graph);
    await app.ready();
    const socket = await app.injectWS("/ws?api_key=alice");
    const failed = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No validation event")), 3000);
      socket.once("message", bytes => { clearTimeout(timeout); resolve(unpack(bytes)); });
    });
    socket.send(pack({ command: "run_job", data: { workflow_id: saved.id } }));
    expect(await failed).toMatchObject({ status: "failed", code, validation_issues: [issue] });
    socket.close();
  });
  it("streams MsgPack terminal events and cancels a tenant owned run", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-cancel-"));
    const repository = memoryRepository();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const app = await createServerCore({ repository, auth: new TestAuth(), assetDirectory: directory,
      executor: { validate: () => [], run: async ({ signal }) => new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ cancelled: true }), { once: true });
      }) } });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
    await app.ready();
    const socket = await app.injectWS("/ws?api_key=alice");
    const terminal = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No cancellation terminal event")), 3000);
      socket.on("message", bytes => {
        const event = unpack(bytes);
        if (event.status === "running") socket.send(pack({ command: "cancel_job", data: { job_id: event.job_id } }));
        if (event.status === "cancelled") { clearTimeout(timeout); resolve(event); }
      });
    });
    socket.send(pack({ command: "run_job", data: { workflow_id: saved.id } }));
    expect((await terminal).status).toBe("cancelled");
    socket.close();
  });
  it("keeps unknown node properties and enforces tenant ownership with short IDs", async () => {
    const { app } = await fixture();
    expect((await app.inject({ method: "GET", url: "/api/workflows" })).statusCode).toBe(401);
    const graph = { nodes: [{ id: "n", type: "uninstalled.Node", data: { value: "keep me" } }], edges: [] };
    const created = await app.inject({ method: "POST", url: "/api/workflows", headers: { authorization: "Bearer alice" }, payload: { name: "stored", graph } });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    const loaded = await app.inject({ method: "GET", url: `/api/workflows/${id.slice(0, 12)}`, headers: { authorization: "Bearer alice" } });
    expect(loaded.json().graph).toEqual(graph);
    expect((await app.inject({ method: "GET", url: `/api/workflows/${id}`, headers: { authorization: "Bearer bob" } })).statusCode).toBe(404);
  });
  it("forwards binary assets intact and isolates downloads", async () => {
    const { app } = await fixture();
    const bytes = Buffer.from([0, 255, 14, 33, 0, 128]);
    const upload = await app.inject({ method: "POST", url: "/api/assets", headers: { authorization: "Bearer alice", "content-type": "application/octet-stream" }, payload: bytes });
    expect(upload.statusCode).toBe(200);
    const id = upload.json().id;
    const metadata = await app.inject({ method: "GET", url: `/api/assets/${id.slice(0, 12)}`, headers: { authorization: "Bearer alice" } });
    expect(metadata.json()).toMatchObject({ id, size: bytes.length });
    const download = await app.inject({ method: "GET", url: `/api/storage/${id}`, headers: { authorization: "Bearer alice" } });
    expect(download.rawPayload).toEqual(bytes);
    expect((await app.inject({ method: "GET", url: `/api/storage/${id}`, headers: { authorization: "Bearer bob" } })).statusCode).toBe(404);
  });
  it("returns 400 when POST /api/workflows/:id/run receives an invalid or null graph", async () => {
    const { app, repository } = await fixture();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const invalid = await app.inject({
      method: "POST",
      url: `/api/workflows/${saved.id}/run`,
      headers: { authorization: "Bearer alice" },
      payload: { graph: { nodes: "bad" } }
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ error: "Invalid request" });
    expect(Array.isArray(invalid.json().issues)).toBe(true);

    const nullGraph = await app.inject({
      method: "POST",
      url: `/api/workflows/${saved.id}/run`,
      headers: { authorization: "Bearer alice" },
      payload: { graph: null }
    });
    expect(nullGraph.statusCode).toBe(400);
    expect(nullGraph.json()).toMatchObject({ error: "Invalid request" });
  });

  it("NEW2 & P2-NEW3: PUT /api/workflows/:id binds updated_at to its read snapshot and returns 409 with current revision details on stale PUT/DELETE", async () => {
    const { app, repository } = await fixture();
    const saved = await repository.put("workflows", "alice", {
      name: "Initial",
      graph: { nodes: [], edges: [] }
    });
    const originalUpdatedAt = saved.updated_at;
    const newerUpdatedAt = "2099-01-01T00:00:00.000Z";

    // P2-NEW3: PUT must pass existing.updated_at (not body-supplied updated_at) to repository.put,
    // and NEW2: a conflict error carrying statusCode=409, code="CONFLICT", and data returns HTTP 409 with details.
    const seenPutDocs: Array<Record<string, unknown>> = [];
    const originalPut = repository.put.bind(repository);
    repository.put = async (kind, userId, document) => {
      if (kind === "workflows") {
        seenPutDocs.push({ ...document });
        const conflict = Object.assign(new Error("Workflow revision conflict"), {
          statusCode: 409,
          code: "CONFLICT",
          data: { actual: { updated_at: newerUpdatedAt } }
        });
        throw conflict;
      }
      return originalPut(kind, userId, document);
    };

    const putRes = await app.inject({
      method: "PUT",
      url: `/api/workflows/${saved.id}`,
      headers: { authorization: "Bearer alice" },
      payload: { name: "Stale Edit", updated_at: "2099-12-31T23:59:59.000Z" }
    });
    expect(seenPutDocs).toHaveLength(1);
    expect(seenPutDocs[0]?.updated_at).toBe(originalUpdatedAt);
    expect(putRes.statusCode).toBe(409);
    expect(putRes.json()).toEqual({
      error: "Workflow revision conflict",
      code: "CONFLICT",
      details: { actual: { updated_at: newerUpdatedAt } }
    });

    // NEW2: stale DELETE returning daemon conflict also maps to HTTP 409 with revision details.
    repository.delete = async () => {
      const conflict = Object.assign(new Error("Workflow delete revision conflict"), {
        statusCode: 409,
        code: "CONFLICT",
        data: { actual: { updated_at: newerUpdatedAt } }
      });
      throw conflict;
    };
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/api/workflows/${saved.id}`,
      headers: { authorization: "Bearer alice" }
    });
    expect(deleteRes.statusCode).toBe(409);
    expect(deleteRes.json()).toEqual({
      error: "Workflow delete revision conflict",
      code: "CONFLICT",
      details: { actual: { updated_at: newerUpdatedAt } }
    });
  });

  it("P3-NEW2: POST /api/workflows strips caller-supplied updated_at and created_at so create timestamps stay server-owned", async () => {
    const { app, repository } = await fixture();
    const seenPutDocs: Array<Record<string, unknown>> = [];
    const originalPut = repository.put.bind(repository);
    repository.put = async (kind, userId, document) => {
      if (kind === "workflows") {
        seenPutDocs.push({ ...document });
      }
      return originalPut(kind, userId, document);
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/workflows",
      headers: { authorization: "Bearer alice" },
      payload: {
        name: "Created Flow",
        graph: { nodes: [], edges: [] },
        updated_at: "legacy",
        created_at: "legacy-created"
      }
    });
    expect(res.statusCode).toBe(200);
    expect(seenPutDocs).toHaveLength(1);
    expect(seenPutDocs[0]).not.toHaveProperty("updated_at");
    expect(seenPutDocs[0]).not.toHaveProperty("created_at");
    expect(res.json().updated_at).not.toBe("legacy");
  });

  it("rejects TokenType.GUEST on HTTP and WebSocket while allowing USER and STATIC tokens", async () => {
    const { app } = await fixture();
    expect((await app.inject({ url: "/api/workflows", headers: { authorization: "Bearer guest-session" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/ws?api_key=guest-session", headers: { upgrade: "websocket" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/workflows", headers: { authorization: "Bearer static-token" } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/workflows", headers: { authorization: "Bearer alice" } })).statusCode).toBe(200);
  });

  it("redacts plaintext value and encrypted_value on GET/POST /api/secrets", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-secrets-"));
    const storedSecrets = new Map<string, ResourceDocument>();
    const repository: Repository = {
      async list(kind, userId) {
        if (kind !== "secrets") return [];
        return [...storedSecrets.values()].filter(row => row.user_id === userId);
      },
      async get(kind, userId, id) {
        if (kind !== "secrets") return null;
        const found = storedSecrets.get(id);
        return found && found.user_id === userId ? found : null;
      },
      async put(kind, userId, document) {
        if (kind !== "secrets") throw new Error("Unexpected kind");
        const key = String(document.key);
        const value = typeof document.value === "string" ? document.value : String(document.encrypted_value ?? "");
        const row: ResourceDocument = {
          id: key,
          user_id: userId,
          key,
          value,
          encrypted_value: "",
          description: typeof document.description === "string" ? document.description : "",
          created_at: "now",
          updated_at: "now"
        };
        storedSecrets.set(key, row);
        return row;
      },
      async delete() { return false; },
      close() {}
    };
    const app = await createServerCore({
      repository,
      auth: new TestAuth(),
      assetDirectory: directory,
      executor: { validate: () => [], run: async () => ({}) },
      secrets: {
        encrypt: (_userId, value) => value,
        decrypt: (_userId, value) => value
      }
    });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });

    const created = await app.inject({
      method: "POST",
      url: "/api/secrets",
      headers: { authorization: "Bearer alice" },
      payload: { key: "OPENAI_API_KEY", value: "sk-initial-secret", description: "first" }
    });
    expect(created.statusCode).toBe(200);
    expect(created.body).not.toContain("sk-initial-secret");
    expect(created.json()).not.toHaveProperty("value");
    expect(created.json()).not.toHaveProperty("encrypted_value");

    const updated = await app.inject({
      method: "POST",
      url: "/api/secrets",
      headers: { authorization: "Bearer alice" },
      payload: { key: "OPENAI_API_KEY", value: "sk-rotated-secret", description: "rotated" }
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.body).not.toContain("sk-rotated-secret");
    expect(updated.json()).not.toHaveProperty("value");
    expect(storedSecrets.get("OPENAI_API_KEY")?.value).toBe("sk-rotated-secret");

    const listed = await app.inject({
      method: "GET",
      url: "/api/secrets",
      headers: { authorization: "Bearer alice" }
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain("sk-rotated-secret");
    expect(listed.json()).toEqual([
      expect.objectContaining({ id: "OPENAI_API_KEY", key: "OPENAI_API_KEY", description: "rotated" })
    ]);
    expect(listed.json()[0]).not.toHaveProperty("value");
    expect(listed.json()[0]).not.toHaveProperty("encrypted_value");
  });

  it("strips server-owned paths and timestamps from POST /api/assets metadata", async () => {
    const { app, repository } = await fixture();
    const seenPutDocs: Array<Record<string, unknown>> = [];
    const originalPut = repository.put.bind(repository);
    repository.put = async (kind, userId, document) => {
      if (kind === "assets") {
        seenPutDocs.push({ ...document });
      }
      return originalPut(kind, userId, document);
    };

    const boundary = "nodetool-mass-assign";
    const metaJson = JSON.stringify({
      name: "safe.bin",
      parent_id: "folder-1",
      metadata: { tag: "v1" },
      external_path: "/etc/passwd",
      workspace_path: "../../secret.txt",
      content_hash: "forged-hash",
      file_id: "forged-file-id",
      user_id: "bob",
      created_at: "2000-01-01T00:00:00.000Z",
      updated_at: "2099-01-01T00:00:00.000Z"
    });
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="json"\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="orig.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      Buffer.from([1, 2, 3]),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/api/assets",
      headers: { authorization: "Bearer alice", "content-type": `multipart/form-data; boundary=${boundary}` },
      payload
    });
    expect(res.statusCode).toBe(200);
    expect(seenPutDocs).toHaveLength(1);
    const written = seenPutDocs[0];
    expect(written).toMatchObject({ name: "safe.bin", parent_id: "folder-1", metadata: { tag: "v1" }, size: 3 });
    expect(written).not.toHaveProperty("external_path");
    expect(written).not.toHaveProperty("workspace_path");
    expect(written).not.toHaveProperty("content_hash");
    expect(written).not.toHaveProperty("file_id");
    expect(written).not.toHaveProperty("user_id");
    expect(written).not.toHaveProperty("created_at");
    expect(written).not.toHaveProperty("updated_at");
  });

  it("isolates publish listener errors so completed DB jobs are not corrupted to failed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-publish-isolation-"));
    const repository = memoryRepository();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const app = await createServerCore({
      repository,
      auth: new TestAuth(),
      assetDirectory: directory,
      executor: {
        validate: () => [],
        run: async ({ emit }) => {
          emit({ type: "node_update", node_id: "n1", status: "completed" });
          return { answer: 42 };
        }
      }
    });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
    await app.ready();

    const socket = await app.injectWS("/ws?api_key=alice");
    const serverSocket = [...app.websocketServer.clients][0];
    if (!serverSocket) throw new Error("Missing server socket");
    vi.spyOn(serverSocket, "send").mockImplementation(() => {
      throw new Error("Socket broken during publish");
    });

    const jobId = "publish-isolation-job";
    socket.send(pack({ command: "run_job", data: { job_id: jobId, workflow_id: saved.id } }));

    await vi.waitFor(async () => {
      const row = await repository.get("jobs", "alice", jobId);
      expect(row?.status).toBe("completed");
    });
    const finalRow = await repository.get("jobs", "alice", jobId);
    expect(finalRow?.status).toBe("completed");
    expect(finalRow?.metadata_json).toMatchObject({ result: { answer: 42 } });
    expect(finalRow?.error_message).toBeUndefined();

    const reconnect = await app.injectWS("/ws?api_key=alice");
    const replayedTerminal = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Missing replayed completed frame")), 3000);
      reconnect.on("message", bytes => {
        const frame = unpack(bytes);
        if (frame.type === "job_update" && frame.status === "completed") {
          clearTimeout(timeout);
          resolve(frame);
        }
      });
    });
    reconnect.send(pack({ command: "reconnect_job", data: { job_id: jobId, last_seq: 0 } }));
    expect(await replayedTerminal).toMatchObject({ job_id: jobId, status: "completed", result: { answer: 42 } });
    socket.close();
    reconnect.close();
  });

  it("does not leak DB errors or overwrite job to failed when only the completed DB write fails", async () => {
    const { app, repository } = await fixture();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const putStatuses: string[] = [];
    const originalPut = repository.put.bind(repository);
    repository.put = async (kind, userId, document) => {
      if (kind === "jobs") {
        putStatuses.push(String(document.status));
        if (document.status === "completed") {
          throw new Error("SQLITE_IOERR: /var/private/db.sqlite");
        }
      }
      return originalPut(kind, userId, document);
    };

    await app.ready();
    const socket = await app.injectWS("/ws?api_key=alice");
    const failed = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Missing sanitized failure frame")), 3000);
      socket.on("message", bytes => {
        const frame = unpack(bytes);
        if (frame.status === "failed") {
          clearTimeout(timeout);
          resolve(frame);
        }
      });
    });
    socket.send(pack({ command: "run_job", data: { workflow_id: saved.id } }));
    const event = await failed;
    expect(event).toMatchObject({ status: "failed", error: "Saving job status failed" });
    expect(JSON.stringify(event)).not.toContain("/var/private/db.sqlite");
    expect(putStatuses).toEqual(["running", "completed"]);
    socket.close();
  });

  it("evicts finished sessions in completion order and after recording persistence failure events", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nodetool-eviction-"));
    const repository = memoryRepository();
    const saved = await repository.put("workflows", "alice", { graph: { nodes: [], edges: [] } });
    const gates = new Map<string, () => void>();
    const originalPut = repository.put.bind(repository);
    repository.put = async (kind, userId, document) => {
      if (kind === "jobs" && document.id === "slow-persist-fail" && document.status === "completed") {
        throw new Error("Simulated persistence failure");
      }
      return originalPut(kind, userId, document);
    };
    const app = await createServerCore({
      repository,
      auth: new TestAuth(),
      assetDirectory: directory,
      executor: {
        validate: () => [],
        run: async ({ jobId }) => {
          if (jobId.startsWith("slow-")) {
            await new Promise<void>(resolve => { gates.set(jobId, resolve); });
          }
          return { jobId };
        }
      }
    });
    cleanup.push(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
    await app.ready();

    const waitForFrame = (socket: Awaited<ReturnType<typeof app.injectWS>>, predicate: (frame: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(() => { socket.removeListener("message", onMsg); reject(new Error("Missing expected frame")); }, 3000);
        const onMsg = (bytes: Buffer): void => {
          const frame = unpack(bytes);
          if (predicate(frame)) {
            clearTimeout(timeout);
            socket.removeListener("message", onMsg);
            resolve(frame);
          }
        };
        socket.on("message", onMsg);
      });

    // Start two slow jobs FIRST (before 32 fast jobs).
    const slowSuccessRes = await app.inject({
      method: "POST",
      url: `/api/workflows/${saved.id}/run`,
      headers: { authorization: "Bearer alice" },
      payload: { job_id: "slow-success" }
    });
    expect(slowSuccessRes.statusCode).toBe(202);
    const slowPersistFailRes = await app.inject({
      method: "POST",
      url: `/api/workflows/${saved.id}/run`,
      headers: { authorization: "Bearer alice" },
      payload: { job_id: "slow-persist-fail" }
    });
    expect(slowPersistFailRes.statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(gates.has("slow-success")).toBe(true);
      expect(gates.has("slow-persist-fail")).toBe(true);
    });

    // Run and complete 32 fast jobs while the slow jobs are still running.
    for (let i = 0; i < 32; i++) {
      const fastId = `fast-${i}`;
      const res = await app.inject({
        method: "POST",
        url: `/api/workflows/${saved.id}/run`,
        headers: { authorization: "Bearer alice" },
        payload: { job_id: fastId }
      });
      expect(res.statusCode).toBe(202);
      await vi.waitFor(async () => {
        expect((await repository.get("jobs", "alice", fastId))?.status).toBe("completed");
      });
    }

    // Now finish both slow jobs (they started earliest, finished latest).
    gates.get("slow-success")?.();
    await vi.waitFor(async () => {
      expect((await repository.get("jobs", "alice", "slow-success"))?.status).toBe("completed");
    });
    gates.get("slow-persist-fail")?.();
    // Wait until slow-persist-fail has completed its finalization and replay frame is recorded.
    const ws = await app.injectWS("/ws?api_key=alice");
    await vi.waitFor(async () => {
      const resumedPromise = waitForFrame(ws, frame => frame.type === "job_resumed" && frame.job_id === "slow-persist-fail");
      ws.send(pack({ command: "reconnect_job", data: { job_id: "slow-persist-fail", last_seq: 0 } }));
      const resumed = await resumedPromise;
      expect(resumed).toMatchObject({ job_id: "slow-persist-fail", status: "finished" });
    });

    // Reconnect to slow-persist-fail: session must still exist and replay the sanitized failure frame.
    const persistFailHeader = waitForFrame(ws, frame => frame.type === "job_resumed" && frame.job_id === "slow-persist-fail");
    const persistFailEvent = waitForFrame(ws, frame => frame.type === "job_update" && frame.job_id === "slow-persist-fail" && frame.status === "failed");
    ws.send(pack({ command: "reconnect_job", data: { job_id: "slow-persist-fail", last_seq: 0 } }));
    expect(await persistFailHeader).toMatchObject({ job_id: "slow-persist-fail", status: "finished" });
    expect(await persistFailEvent).toMatchObject({ job_id: "slow-persist-fail", status: "failed", error: "Saving job status failed" });

    // Reconnect to slow-success: session must NOT have been evicted.
    const slowSuccessHeader = waitForFrame(ws, frame => frame.type === "job_resumed" && frame.job_id === "slow-success");
    const slowSuccessEvent = waitForFrame(ws, frame => frame.type === "job_update" && frame.job_id === "slow-success" && frame.status === "completed");
    ws.send(pack({ command: "reconnect_job", data: { job_id: "slow-success", last_seq: 0 } }));
    expect(await slowSuccessHeader).toMatchObject({ job_id: "slow-success", status: "finished" });
    expect(await slowSuccessEvent).toMatchObject({ job_id: "slow-success", status: "completed", result: { jobId: "slow-success" } });

    // Reconnect to fast-0 (earliest completed): its session was evicted, so it returns DB snapshot job_update directly.
    const evictedFrame = waitForFrame(ws, frame => frame.job_id === "fast-0");
    ws.send(pack({ command: "reconnect_job", data: { job_id: "fast-0", last_seq: 0 } }));
    expect(await evictedFrame).toMatchObject({ type: "job_update", job_id: "fast-0", status: "completed", result: { jobId: "fast-0" } });

    ws.close();
  });
});
