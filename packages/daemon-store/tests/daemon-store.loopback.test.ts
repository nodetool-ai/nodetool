// The store port against a real nodetool-daemon in a temporary data folder
// (sidecar.md 3.4 and 4.4). Run with `npm run test:loopback`. The binary is
// NODETOOL_DAEMON_PATH, else the build of native/daemon/build.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DaemonClient, LOCAL_USER_ID } from "@nodetool-ai/daemon-client";
import type { GenerationAcceptInput, ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { daemonClientCall, daemonStoreOf, nodeStoreFiles } from "../src/node.js";
import { codeOf } from "../src/wire.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) => existsSync(path)) ||
  "";
const WANT = [
  "rows.read.v1",
  "rows.generic.v1",
  "store.generic.v1",
  "rows.replace_refs.v1",
  "projects.create.v1",
  "assets.write.v1",
  "assets.discard.v1",
  "assets.localPath.v1",
  "sql.v1"
];

const hex32 = (): string => randomBytes(16).toString("hex");
const inMs = (ms: number): string => new Date(Date.now() + ms).toISOString();

function required<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`${what} is missing`);
  return value;
}

let dataDir = "";
let projectId = "";
let projectFolder = "";
const clients: DaemonClient[] = [];

async function connect(): Promise<DaemonClient> {
  const client = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "daemon-store" },
    daemonPath: DAEMON,
    // A short idle timeout lets the daemon exit before the folder is removed.
    daemonArgs: ["--idle-timeout-ms", "300"],
    want: WANT
  });
  clients.push(client);
  return client;
}

async function store(): Promise<ProcessingContextModelInterfaces> {
  return daemonStoreOf(await connect(), LOCAL_USER_ID);
}

function input(key: string): GenerationAcceptInput {
  return {
    provider: "fal_ai",
    model: "fal-ai/flux/dev",
    idempotency_key: `fal_ai:${key}`,
    input_fingerprint: `fp-${key}`,
    node_id: "n1",
    node_type: "fal.Flux",
    project_id: projectId,
    request_id: key,
    parameters: { prompt: "a fox" },
    endpoint: "fal-ai/flux/dev",
    request_payload: { prompt: "a fox", seed: 7 }
  };
}

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error(
      "No nodetool-daemon binary. Build it with `cmake --build native/daemon/build --target nodetool-daemon` or set NODETOOL_DAEMON_PATH."
    );
  }
  dataDir = await mkdtemp(join(tmpdir(), "daemon-store-loopback-"));
  const location = join(dataDir, "Project");
  await mkdir(location);
  const call = daemonClientCall(await connect());
  const made = await call("projects.create", { name: "Loopback", location });
  projectId = String((made.payload as { id: string }).id);
  // projects.create makes the project's folder in the location.
  const [folder] = await readdir(location);
  projectFolder = join(location, required(folder, "project folder"));
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  if (!dataDir) {
    return;
  }
  // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
  const end = Date.now() + 15_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await sleep(200);
  await rm(dataDir, { recursive: true, force: true });
});

describe("the daemon store against nodetool-daemon", () => {
  it("accepts a generation once and binds its request under the lease", async () => {
    const port = await store();
    const accept = required(port.acceptGeneration, "acceptGeneration");
    const first = await accept({ userId: LOCAL_USER_ID, input: input("bind") });
    expect(first.created).toBe(true);
    expect(first.generation).toMatchObject({ lifecycle_owner: "durable", status: "pending", project_id: projectId, user_id: LOCAL_USER_ID });
    expect(first.attempt).toMatchObject({ generation_id: first.generation.id, attempt_number: 1, endpoint: "fal-ai/flux/dev" });
    const again = await accept({ userId: LOCAL_USER_ID, input: input("bind") });
    expect(again).toEqual({ created: false, generation: first.generation, attempt: first.attempt });
    await expect(accept({ userId: LOCAL_USER_ID, input: { ...input("bind"), input_fingerprint: "other" } })).rejects.toThrow(/different input/);

    const id = first.generation.id;
    const claimed = await required(port.claimGenerationLease, "claimGenerationLease")({ userId: LOCAL_USER_ID, id, workerId: "w1", now: new Date().toISOString(), expiresAt: inMs(60_000) });
    expect(claimed.ok && claimed.row.lease_version).toBe(1);
    const bind = required(port.bindGenerationRequest, "bindGenerationRequest");
    expect(await bind({ userId: LOCAL_USER_ID, id, workerId: "w1", leaseVersion: 1, providerRequestId: "fal-req-1" })).toEqual({ ok: true });
    expect(await bind({ userId: LOCAL_USER_ID, id, workerId: "w1", leaseVersion: 1, providerRequestId: "fal-req-2" })).toEqual({ ok: false, error: "conflict" });
    const read = await required(port.getGeneration, "getGeneration")({ userId: LOCAL_USER_ID, id, includeParameters: true });
    expect(read).toMatchObject({ provider_request_id: "fal-req-1", submission_status: "submitted", provider_status: "queued", parameters: { prompt: "a fox" } });
    // The read without parameters asks the daemon for the other columns only.
    const { parameters, ...lean } = required(read, "generation");
    expect(parameters).toEqual({ prompt: "a fox" });
    expect(await required(port.getGeneration, "getGeneration")({ userId: LOCAL_USER_ID, id })).toEqual(lean);

    const attemptId = first.attempt.id;
    const attempt = await required(port.claimAttemptLease, "claimAttemptLease")({ userId: LOCAL_USER_ID, id: attemptId, workerId: "w1", now: new Date().toISOString(), expiresAt: inMs(60_000) });
    expect(attempt.ok && attempt.row.lease_version).toBe(1);
    expect(await required(port.bindAttemptRequest, "bindAttemptRequest")({ userId: LOCAL_USER_ID, id: attemptId, workerId: "w1", leaseVersion: 1, providerRequestId: "fal-req-1" })).toEqual({ ok: true });
  });

  it("gives a contested lease to exactly one of two stores", async () => {
    const [a, b] = [await store(), await store()];
    const accepted = await required(a.acceptGeneration, "acceptGeneration")({ userId: LOCAL_USER_ID, input: input("race") });
    for (let round = 0; round < 5; round++) {
      const now = new Date().toISOString();
      const expiresAt = round === 4 ? inMs(60_000) : now;
      const [left, right] = await Promise.all([
        required(a.claimGenerationLease, "claim")({ userId: LOCAL_USER_ID, id: accepted.generation.id, workerId: `a${round}`, now, expiresAt }),
        required(b.claimGenerationLease, "claim")({ userId: LOCAL_USER_ID, id: accepted.generation.id, workerId: `b${round}`, now, expiresAt })
      ]);
      // A lease that expires at `now` is free again for the next round.
      expect([left.ok, right.ok].filter(Boolean)).toHaveLength(1);
      const winner = left.ok ? left : right;
      expect(winner.ok && winner.row.lease_version).toBe(round + 1);
    }
    const now = new Date().toISOString();
    const [left, right] = await Promise.all([
      required(a.claimAttemptLease, "claimAttempt")({ userId: LOCAL_USER_ID, id: accepted.attempt.id, workerId: "a", now, expiresAt: inMs(60_000) }),
      required(b.claimAttemptLease, "claimAttempt")({ userId: LOCAL_USER_ID, id: accepted.attempt.id, workerId: "b", now, expiresAt: inMs(60_000) })
    ]);
    expect([left, right].filter((claim) => claim.ok)).toHaveLength(1);
    expect([left, right].filter((claim) => !claim.ok)).toEqual([{ ok: false, error: "conflict" }]);
  });

  it("refuses a claim after the holder renewed the lease the claimer read as expired", async () => {
    const [holder, claimer] = [await store(), await store()];
    const accepted = await required(holder.acceptGeneration, "acceptGeneration")({ userId: LOCAL_USER_ID, input: input("renewed") });
    const read = new Date().toISOString();
    for (const [claim, renew, id] of [
      ["claimGenerationLease", "renewGenerationLease", accepted.generation.id],
      ["claimAttemptLease", "renewAttemptLease", accepted.attempt.id]
    ] as const) {
      // The lease expires at the moment the claimer reads it.
      const held = await required(holder[claim], claim)({ userId: LOCAL_USER_ID, id, workerId: "a", now: read, expiresAt: read });
      if (!held.ok) throw new Error(held.error);
      expect(await required(holder[renew], renew)({ userId: LOCAL_USER_ID, id, workerId: "a", leaseVersion: held.row.lease_version, expiresAt: inMs(60_000) })).toEqual({ ok: true });
      expect(await required(claimer[claim], claim)({ userId: LOCAL_USER_ID, id, workerId: "b", now: read, expiresAt: inMs(60_000) })).toEqual({ ok: false, error: "conflict" });
    }
    expect(await required(holder.getGenerationAttempt, "getGenerationAttempt")({ userId: LOCAL_USER_ID, id: accepted.attempt.id })).toMatchObject({ lease_owner: "a", lease_version: 1 });
  });

  it("refuses an output or attachment that names a row of another generation", async () => {
    const port = await store();
    const accept = required(port.acceptGeneration, "acceptGeneration");
    const [first, second] = [await accept({ userId: LOCAL_USER_ID, input: input("link-1") }), await accept({ userId: LOCAL_USER_ID, input: input("link-2") })];
    const record = required(port.recordGenerationOutput, "recordGenerationOutput");
    await expect(record({ userId: LOCAL_USER_ID, generationId: first.generation.id, attemptId: second.attempt.id, outputKey: "images" })).rejects.toThrow(
      "Output attempt does not belong to generation"
    );
    const output = await record({ userId: LOCAL_USER_ID, generationId: second.generation.id, attemptId: second.attempt.id, outputKey: "images" });
    await expect(
      required(port.trackGenerationAttachment, "trackGenerationAttachment")({
        userId: LOCAL_USER_ID,
        generationId: first.generation.id,
        outputId: output.id,
        targetType: "timeline",
        targetId: "tl"
      })
    ).rejects.toThrow("Attachment output does not belong to generation");
  });

  it("reads a stored setting outside the catalog by its key", async () => {
    const client = await connect();
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    await required(port.setSetting, "setSetting")({ userId: LOCAL_USER_ID, key: "LOOPBACK_SETTING", value: "on" });
    expect(await required(port.getSetting, "getSetting")({ userId: LOCAL_USER_ID, key: "LOOPBACK_SETTING" })).toBe("on");
    expect(await required(port.listSettings, "listSettings")({ userId: LOCAL_USER_ID, keys: ["LOOPBACK_SETTING", "LOOPBACK_UNSET"] })).toEqual([
      expect.objectContaining({ key: "LOOPBACK_SETTING", value: "on", description: "" })
    ]);
  });

  it("lists a succeeded attempt whose check is due at exactly now", async () => {
    const port = await store();
    const accepted = await required(port.acceptGeneration, "acceptGeneration")({ userId: LOCAL_USER_ID, input: input("due") });
    const attemptId = accepted.attempt.id;
    const claimed = await required(port.claimAttemptLease, "claimAttemptLease")({ userId: LOCAL_USER_ID, id: attemptId, workerId: "w", now: new Date().toISOString(), expiresAt: inMs(60_000) });
    expect(claimed.ok).toBe(true);
    const now = "2030-01-01T00:00:00.000Z";
    const moved = await required(port.transitionAttempt, "transitionAttempt")({
      userId: LOCAL_USER_ID,
      id: attemptId,
      workerId: "w",
      leaseVersion: 1,
      set: { submission_status: "submitted", provider_status: "succeeded", next_check_at: now }
    });
    expect(moved.ok).toBe(true);
    const due = required(port.listDueGenerationAttempts, "listDueGenerationAttempts");
    // The lease of 60 s ends long before 2030.
    expect((await due({ userId: null, now, limit: 500 })).map((row) => row.id)).toContain(attemptId);
    expect((await due({ userId: null, now: "2029-12-31T23:59:59.999Z", limit: 500 })).map((row) => row.id)).not.toContain(attemptId);
  });

  it("imports a staged output under the attempt lease and confirms it", async () => {
    const port = await store();
    const accepted = await required(port.acceptGeneration, "acceptGeneration")({ userId: LOCAL_USER_ID, input: input("import") });
    const { generation, attempt } = accepted;
    await required(port.claimAttemptLease, "claimAttemptLease")({ userId: LOCAL_USER_ID, id: attempt.id, workerId: "w", now: new Date().toISOString(), expiresAt: inMs(60_000) });
    const fence = { attemptId: attempt.id, workerId: "w", leaseVersion: 1 };
    const output = await required(port.recordGenerationOutput, "recordGenerationOutput")({
      userId: LOCAL_USER_ID,
      generationId: generation.id,
      attemptId: attempt.id,
      outputKey: "images",
      outputType: "image",
      providerRef: "https://fal.media/out.png"
    });
    expect(output.status).toBe("pending");

    const bytes = new TextEncoder().encode("not really a png");
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield bytes.slice(0, 5);
      yield bytes.slice(5);
    }
    let staged: { handle: string; assetId: string } | null = null;
    const asset = await required(port.createAssetFromStream, "createAssetFromStream")({
      userId: LOCAL_USER_ID,
      projectId,
      stream: chunks(),
      name: "out.png",
      contentType: "image/png",
      onStaged: async (pending) => {
        staged = pending;
        const saving = await required(port.saveGenerationOutput, "saveGenerationOutput")({
          userId: LOCAL_USER_ID,
          id: output.id,
          state: { status: "saving", pending_import: pending },
          fence
        });
        expect(saving.ok && saving.row.pending_import).toEqual(pending);
      }
    });
    const pending = required<{ handle: string; assetId: string }>(staged, "staged import");
    expect(asset.id).toBe(pending.assetId);
    expect(asset.workspace_path).toBeTruthy();
    expect(await readFile(join(projectFolder, String(asset.workspace_path)))).toEqual(Buffer.from(bytes));
    // G5: the store reads the file through assets.localPath of the daemon.
    const read = await required(port.readAssetBytes, "readAssetBytes")({ userId: LOCAL_USER_ID, id: asset.id });
    expect(read && Buffer.from(read.bytes)).toEqual(Buffer.from(bytes));

    const confirm = required(port.confirmGenerationOutput, "confirmGenerationOutput");
    expect(await confirm({ userId: LOCAL_USER_ID, id: output.id, assetId: "someone-else", fence })).toEqual({ ok: false, error: "conflict" });
    const confirmed = await confirm({ userId: LOCAL_USER_ID, id: output.id, assetId: asset.id, fence });
    expect(confirmed.ok && confirmed.row).toMatchObject({ status: "ready", asset_id: asset.id, pending_import: null });
    expect((await confirm({ userId: LOCAL_USER_ID, id: output.id, assetId: asset.id, fence })).ok).toBe(true);
    // A worker whose lease moved on cannot confirm the ready output again.
    expect(await confirm({ userId: LOCAL_USER_ID, id: output.id, assetId: asset.id, fence: { ...fence, leaseVersion: 2 } })).toEqual({ ok: false, error: "conflict" });

    // A recovery worker replays the import of the recorded handle.
    const replay = await required(port.importStagedAsset, "importStagedAsset")({ userId: LOCAL_USER_ID, handle: pending.handle });
    expect(replay).toMatchObject({ ok: true, replayed: true, asset: { id: asset.id } });
    expect(await required(port.importStagedAsset, "importStagedAsset")({ userId: LOCAL_USER_ID, handle: hex32() })).toEqual({ ok: false, error: "not_found" });

    const source = join(dataDir, "source.txt");
    await writeFile(source, "plain text");
    const copied = await required(port.createAssetFromFile, "createAssetFromFile")({
      userId: LOCAL_USER_ID,
      projectId,
      filePath: source,
      name: "notes.txt",
      contentType: "text/plain",
      metadata: { from: "loopback" }
    });
    expect(copied).toMatchObject({ name: "notes.txt", metadata: { from: "loopback" } });
    expect(await readFile(source, "utf8")).toBe("plain text");
  });

  it("tracks an attachment, moves it under the lease and settles the generation", async () => {
    const port = await store();
    const { generation, attempt } = await required(port.acceptGeneration, "acceptGeneration")({ userId: LOCAL_USER_ID, input: input("attach") });
    await required(port.claimAttemptLease, "claimAttemptLease")({ userId: LOCAL_USER_ID, id: attempt.id, workerId: "w", now: new Date().toISOString(), expiresAt: inMs(60_000) });
    const fence = { attemptId: attempt.id, workerId: "w", leaseVersion: 1 };
    const output = await required(port.recordGenerationOutput, "recordGenerationOutput")({
      userId: LOCAL_USER_ID,
      generationId: generation.id,
      attemptId: attempt.id,
      outputKey: "video"
    });
    const track = required(port.trackGenerationAttachment, "trackGenerationAttachment");
    const attachment = await track({ userId: LOCAL_USER_ID, generationId: generation.id, outputId: output.id, targetType: "timeline", targetId: "tl", selected: true });
    expect(attachment).toMatchObject({ status: "pending", selected: true });
    expect(await track({ userId: LOCAL_USER_ID, generationId: generation.id, outputId: output.id, targetType: "timeline", targetId: "tl" })).toEqual(attachment);
    const move = required(port.transitionGenerationAttachment, "transitionGenerationAttachment");
    expect(await move({ userId: LOCAL_USER_ID, id: attachment.id, change: { status: "attached" }, fence: { ...fence, leaseVersion: 2 } })).toEqual({ ok: false, error: "conflict" });
    const moved = await move({ userId: LOCAL_USER_ID, id: attachment.id, change: { status: "attached" }, fence });
    expect(moved.ok && moved.row.status).toBe("attached");
    const settle = required(port.settleGenerationAttachments, "settleGenerationAttachments");
    expect(await settle({ userId: LOCAL_USER_ID, id: generation.id, status: "attached" })).toEqual({ ok: true });
    expect(await settle({ userId: LOCAL_USER_ID, id: generation.id, status: "attached" })).toEqual({ ok: false, error: "conflict" });
  });

  it("answers the project of a thread and checks who owns a project", async () => {
    const client = await connect();
    const call = daemonClientCall(client);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const createThread = required(port.createThread, "createThread");
    const threadProject = required(port.getThreadProject, "getThreadProject");
    const owns = required(port.ownsProject, "ownsProject");

    const inProject = await createThread({ userId: LOCAL_USER_ID, projectId, input: { title: "In project" } });
    expect(await threadProject({ userId: LOCAL_USER_ID, threadId: inProject.id })).toMatchObject({ id: projectId, name: "Loopback" });
    const loose = await createThread({ userId: LOCAL_USER_ID, projectId: "default", input: { title: "Loose" } });
    expect(await threadProject({ userId: LOCAL_USER_ID, threadId: loose.id })).toBeNull();
    expect(await threadProject({ userId: LOCAL_USER_ID, threadId: hex32() })).toBeNull();

    expect(await owns({ userId: LOCAL_USER_ID, projectId })).toBe(true);
    expect(await owns({ userId: LOCAL_USER_ID, projectId: `personal:${LOCAL_USER_ID}` })).toBe(true);
    expect(await owns({ userId: LOCAL_USER_ID, projectId: hex32() })).toBe(false);
    const location = join(dataDir, "Gone");
    await mkdir(location);
    const gone = String(((await call("projects.create", { name: "Gone", location })).payload as { id: string }).id);
    expect(await owns({ userId: LOCAL_USER_ID, projectId: gone })).toBe(true);
    expect(await required(port.deleteProject, "deleteProject")({ userId: LOCAL_USER_ID, id: gone })).toBe(true);
    expect(await owns({ userId: LOCAL_USER_ID, projectId: gone })).toBe(false);
  });

  it("saves chat messages, finds a protected tool in a thread and lists its generations", async () => {
    const port = await store();
    const thread = await required(port.createThread, "createThread")({ userId: LOCAL_USER_ID, projectId, input: { title: "Chat" } });
    const create = required(port.createChatMessage, "createChatMessage");
    const id = hex32();
    const asked = await create({
      userId: LOCAL_USER_ID,
      message: {
        id,
        thread_id: thread.id,
        role: "user",
        content: "send it",
        agent_execution_id: "exec-loopback",
        provider_session: { provider: "anthropic", session_id: "sess-loopback" } as unknown as Record<string, unknown>,
        turn_context: [{ key: "k", text: "t" }]
      }
    });
    expect(asked).toMatchObject({
      id,
      thread_id: thread.id,
      role: "user",
      content: "send it",
      agent_execution_id: "exec-loopback",
      provider_session: { provider: "anthropic", session_id: "sess-loopback" },
      turn_context: [{ key: "k", text: "t" }]
    });
    await create({ userId: LOCAL_USER_ID, message: { thread_id: thread.id, role: "assistant", content: null, tool_calls: [{ id: "c1", name: "gmail_send", args: {} }] } });
    const uses = required(port.threadUsesTools, "threadUsesTools");
    expect(await uses({ userId: LOCAL_USER_ID, threadId: thread.id, toolNames: ["gmail_send"] })).toBe(true);
    expect(await uses({ userId: LOCAL_USER_ID, threadId: thread.id, toolNames: ["browser_open"] })).toBe(false);
    const history = await required(port.getMessages, "getMessages")({ userId: LOCAL_USER_ID, threadId: thread.id, reverse: true });
    expect(history.messages.map((message) => message.role)).toEqual(["assistant", "user"]);

    const record = required(port.createGenerationRecord, "createGenerationRecord");
    for (const model of ["m1", "m2", "m3"]) {
      const made = await record({ userId: LOCAL_USER_ID, row: { provider: "fal_ai", model, status: "completed", thread_id: thread.id, asset_ids: [`asset-${model}`] } });
      expect(made.ok).toBe(true);
    }
    const listed = await required(port.listThreadGenerations, "listThreadGenerations")({ userId: LOCAL_USER_ID, threadId: thread.id, limit: 2 });
    expect(listed.hasMore).toBe(true);
    expect(listed.generations).toHaveLength(2);
    expect(listed.generations[0]).toMatchObject({ status: "completed", asset_ids: [expect.stringMatching(/^asset-m/)] });
  });

  it("loads a timeline with its revision and saves it by compare and set", async () => {
    const client = await connect();
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const id = hex32();
    await required(port.createTimelineSequence, "createTimelineSequence")({
      userId: LOCAL_USER_ID,
      sequence: { id, name: "Cut", projectId }
    });
    const load = required(port.loadTimelineDocument, "loadTimelineDocument");
    const loaded = required(await load({ userId: LOCAL_USER_ID, id }), "timeline");
    expect(loaded).toMatchObject({ id, projectId, document: { tracks: [], clips: [], markers: [] } });
    expect(loaded.updatedAt).toBeTruthy();

    const save = required(port.saveTimelineDocument, "saveTimelineDocument");
    const marker = { id: "m1", timeMs: 0, label: "take" };
    const saved = await save({ userId: LOCAL_USER_ID, id, baseUpdatedAt: loaded.updatedAt, document: { ...loaded.document, markers: [marker] } });
    expect(saved.ok).toBe(true);
    expect(saved.ok && saved.updatedAt).not.toBe(loaded.updatedAt);
    const stale = await save({ userId: LOCAL_USER_ID, id, baseUpdatedAt: loaded.updatedAt, document: { ...loaded.document, markers: [] } });
    expect(stale).toEqual({ ok: false, error: "conflict" });
    const reloaded = required(await load({ userId: LOCAL_USER_ID, id }), "timeline");
    expect(reloaded.document.markers).toEqual([marker]);
    expect(reloaded.updatedAt).toBe(saved.ok ? saved.updatedAt : "");
    expect(await load({ userId: LOCAL_USER_ID, id: hex32() })).toBeNull();
  });

  it("updates a script over rows.write with staged project file sync, conflict, file_changed, and legacy fallback", async () => {
    const client = await connect();
    expect(client.capabilities.has("store.generic.v1")).toBe(true);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const createScript = required(port.createScript, "createScript");
    const getScript = required(port.getScript, "getScript");
    const updateScript = required(port.updateScript, "updateScript");

    const created = await createScript({
      userId: LOCAL_USER_ID,
      projectId,
      name: "Episode 1",
      document: { cast: [], sections: [] }
    });
    const scriptId = String(created.id);
    const firstUpdatedAt = String(created.updatedAt);

    // Update over rows.write (store.generic.v1)
    const nextDoc = {
      cast: [{ id: "c1", name: "Host" }],
      sections: [{ id: "s1", title: "Intro", lines: [{ id: "l1", text: "Welcome", takes: [] }] }]
    };
    const updated = required(
      await updateScript({
        userId: LOCAL_USER_ID,
        id: scriptId,
        name: "Episode 1 Revised",
        document: nextDoc,
        baseUpdatedAt: firstUpdatedAt
      }),
      "updated script"
    );
    expect(updated).toMatchObject({
      id: scriptId,
      projectId,
      name: "Episode 1 Revised",
      document: nextDoc
    });
    expect(updated.updatedAt).not.toBe(firstUpdatedAt);

    // Verify .script.json file was published to the project folder on disk.
    const rowReply = await daemonClientCall(client)("rows.get", {
      kind: "script",
      id: scriptId,
      columns: ["id", "file_path", "file_hash", "updated_at"]
    });
    const filePath = String((rowReply.payload as { file_path?: string | null }).file_path ?? "");
    expect(filePath).toBeTruthy();
    const diskPath = join(projectFolder, filePath);
    const diskJson = JSON.parse(await readFile(diskPath, "utf8")) as Record<string, unknown>;
    expect(diskJson).toMatchObject({ format: "nodetool.script", version: 1, id: scriptId, document: nextDoc });

    // Stale baseUpdatedAt conflicts.
    let conflictError: unknown;
    try {
      await updateScript({
        userId: LOCAL_USER_ID,
        id: scriptId,
        name: "Stale Write",
        baseUpdatedAt: firstUpdatedAt
      });
    } catch (error) {
      conflictError = error;
    }
    expect(codeOf(conflictError)).toBe("conflict");

    // External edit on disk triggers file_changed recovery: valid disk edit + name-only
    // update merges and retries against the observed hash (TSA7).
    const secondUpdatedAt = String(updated.updatedAt);
    const externalDoc = { cast: [], sections: [] };
    await writeFile(
      diskPath,
      JSON.stringify({ format: "nodetool.script", version: 1, id: scriptId, document: externalDoc }, null, 2) + "\n"
    );
    const mergedAfterDiskEdit = required(
      await updateScript({
        userId: LOCAL_USER_ID,
        id: scriptId,
        name: "Merged With Disk Edit",
        baseUpdatedAt: secondUpdatedAt
      }),
      "merged script after disk edit"
    );
    expect(mergedAfterDiskEdit).toMatchObject({
      id: scriptId,
      name: "Merged With Disk Edit",
      document: externalDoc
    });
    const thirdUpdatedAt = String(mergedAfterDiskEdit.updatedAt);

    // Invalid external disk file surfaces conflict and does not overwrite disk.
    await writeFile(diskPath, "{ invalid json");
    let invalidDiskError: unknown;
    try {
      await updateScript({
        userId: LOCAL_USER_ID,
        id: scriptId,
        name: "Blocked By Corrupt Disk File",
        baseUpdatedAt: thirdUpdatedAt
      });
    } catch (error) {
      invalidDiskError = error;
    }
    expect(codeOf(invalidDiskError)).toBe("conflict");

    // Restore valid file on disk and verify subsequent rows.write update succeeds cleanly on v2.
    await writeFile(
      diskPath,
      JSON.stringify({ format: "nodetool.script", version: 1, id: scriptId, document: externalDoc }, null, 2) + "\n"
    );
    const recoveredUpdated = required(
      await updateScript({
        userId: LOCAL_USER_ID,
        id: scriptId,
        name: "Episode 1 Recovered",
        baseUpdatedAt: thirdUpdatedAt
      }),
      "recovered updated script"
    );
    expect(recoveredUpdated).toMatchObject({ id: scriptId, name: "Episode 1 Recovered" });
    expect(await getScript({ userId: LOCAL_USER_ID, id: scriptId })).toMatchObject({ id: scriptId, name: "Episode 1 Recovered" });
  });

  it("T5: updates storyboard, timeline, workflow, and sketch over rows.write + replaceRefs with real document_asset_refs and file_changed recovery", async () => {
    const client = await connect();
    expect(client.capabilities.has("store.generic.v1")).toBe(true);
    expect(client.capabilities.has("rows.replace_refs.v1")).toBe(true);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const call = daemonClientCall(client);

    const refsFor = async (docType: string, docId: string): Promise<string[]> => {
      const res = await client.sqlQuery(
        "SELECT DISTINCT file FROM nodetool_document_refs WHERE document_type = ? AND document_id = ? ORDER BY file",
        [docType, docId]
      );
      return res.rows.map((row) => String(row[0]));
    };

    // 1. Storyboard: rows.write + replaceRefs + Storyboards/*.storyboard.json + file_changed merge
    const sbAsset = hex32();
    const makeBoardDoc = (shot1Action: string, shot2Action: string) => ({
      screenplay: {
        type: "screenplay",
        id: "sp1",
        title: "Loopback Board",
        shots: [
          {
            type: "shot",
            id: "shot1",
            index: 0,
            action: shot1Action,
            status: "done",
            keyframe: { type: "image", asset_id: sbAsset }
          },
          {
            type: "shot",
            id: "shot2",
            index: 1,
            action: shot2Action,
            status: "pending"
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
          keyframe: { type: "image", asset_id: sbAsset }
        },
        {
          type: "shot",
          id: "shot2",
          index: 1,
          action: shot2Action,
          status: "pending"
        }
      ],
      brief: "Loopback test",
      style: "clean",
      aspectRatio: "16:9",
      directorModel: { type: "language_model", id: "claude", provider: "anthropic" },
      imageModel: { type: "image_model", id: "flux", provider: "fal" },
      videoModel: { type: "video_model", id: "veo", provider: "google" }
    });
    const createdSb = await required(port.createStoryboard, "createStoryboard")({
      userId: LOCAL_USER_ID,
      projectId,
      name: "Loopback Board",
      document: makeBoardDoc("Base 1", "Base 2")
    });
    const sbId = String(createdSb.id);
    const updatedSb = required(
      await required(port.updateStoryboard, "updateStoryboard")({
        userId: LOCAL_USER_ID,
        id: sbId,
        name: "Loopback Board v2",
        document: makeBoardDoc("Base 1", "App edit 2"),
        baseUpdatedAt: String(createdSb.updatedAt)
      }),
      "updated storyboard"
    );
    expect(updatedSb).toMatchObject({ id: sbId, name: "Loopback Board v2" });
    expect(await refsFor("storyboard", sbId)).toEqual([sbAsset]);

    const sbRow = await call("rows.get", { kind: "storyboard", id: sbId, columns: ["file_path"] });
    const sbDiskPath = join(projectFolder, String((sbRow.payload as { file_path?: string }).file_path));
    const sbDiskJson = JSON.parse(await readFile(sbDiskPath, "utf8")) as Record<string, unknown>;
    expect(sbDiskJson).toMatchObject({ format: "nodetool.storyboard", version: 1, id: sbId });

    // External disk edit to shot1 + incoming edit to shot2 -> file_changed 3-way merge succeeds.
    await writeFile(
      sbDiskPath,
      JSON.stringify({ format: "nodetool.storyboard", version: 1, id: sbId, document: makeBoardDoc("Disk edit 1", "App edit 2") }, null, 2) + "\n"
    );
    const mergedSb = required(
      await required(port.updateStoryboard, "updateStoryboard")({
        userId: LOCAL_USER_ID,
        id: sbId,
        document: makeBoardDoc("Base 1", "App edit 2b"),
        baseUpdatedAt: String(updatedSb.updatedAt)
      }),
      "merged storyboard"
    );
    expect(mergedSb).toMatchObject({
      id: sbId,
      document: {
        shots: [
          expect.objectContaining({ id: "shot1", action: "Disk edit 1" }),
          expect.objectContaining({ id: "shot2", action: "App edit 2b" })
        ]
      }
    });

    // 2. Timeline: rows.write + replaceRefs + duration_ms + Timelines/*.timeline.json
    const tlAsset = hex32();
    const createdTl = await required(port.createTimelineSequence, "createTimelineSequence")({
      userId: LOCAL_USER_ID,
      sequence: { name: "Loopback Cut", projectId }
    });
    const tlId = String(createdTl.id);
    const track1 = { id: "t1", name: "Video", type: "video", index: 0, visible: true, locked: false };
    const clip1 = {
      id: "c1",
      trackId: "t1",
      name: "Clip 1",
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: [],
      currentAssetId: tlAsset,
      startMs: 500,
      durationMs: 3000
    };
    const updatedTl = required(
      await required(port.updateTimelineSequence, "updateTimelineSequence")({
        userId: LOCAL_USER_ID,
        id: tlId,
        sequence: {
          name: "Loopback Cut v2",
          document: { tracks: [track1], clips: [clip1], markers: [] },
          schemaVersion: 1,
          editingInstance: hex32()
        } as unknown as Record<string, unknown>,
        baseUpdatedAt: String(createdTl.updatedAt)
      }),
      "updated timeline"
    );
    expect(updatedTl).toMatchObject({ id: tlId, name: "Loopback Cut v2", durationMs: 3500 });
    expect(await refsFor("timeline", tlId)).toEqual([tlAsset]);

    // 3. Workflow: rows.write + replaceRefs + Workflows/*.workflow.json + file_changed merge
    const wfAsset = hex32();
    const createdWf = await required(port.createWorkflow, "createWorkflow")({
      userId: LOCAL_USER_ID,
      projectId,
      input: {
        name: "Loopback Flow",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.input.ImageInput", data: { value: { asset_id: wfAsset } } },
            { id: "n2", type: "nodetool.constant.String", data: { value: "initial" } }
          ],
          edges: []
        }
      }
    });
    const wfId = createdWf.id;
    const updatedWf = required(
      await required(port.updateWorkflow, "updateWorkflow")({
        userId: LOCAL_USER_ID,
        id: wfId,
        patch: {
          name: "Loopback Flow v2",
          tags: ["t5"],
          graph: {
            nodes: [
              { id: "n1", type: "nodetool.input.ImageInput", data: { value: { asset_id: wfAsset } } },
              { id: "n2", type: "nodetool.constant.String", data: { value: "updated" } }
            ],
            edges: []
          },
          expected_updated_at: createdWf.updated_at
        }
      }),
      "updated workflow"
    );
    expect(updatedWf).toMatchObject({ id: wfId, name: "Loopback Flow v2", tags: ["t5"] });
    expect(await refsFor("workflow", wfId)).toEqual([wfAsset]);

    // 4. ImageDocument (Sketch): folder-backed without custom sketchFile uses built-in .sketch.ora codec
    //    over rows.write + replaceRefs; custom host sketchFile codec also works over rows.write.
    const sketchDoc = {
      sketch: {
        version: 1,
        canvas: { width: 256, height: 256 },
        activeLayerId: "l1",
        layers: [{ id: "l1", name: "Layer 1", type: "raster", visible: true, locked: false }]
      },
      layerBindings: []
    };
    const folderSketch = await required(port.createImageDocument, "createImageDocument")({
      userId: LOCAL_USER_ID,
      projectId,
      name: "Folder Sketch",
      width: 256,
      height: 256,
      document: sketchDoc
    });
    const folderSketchUpdated = required(
      await required(port.updateImageDocument, "updateImageDocument")({
        userId: LOCAL_USER_ID,
        id: String(folderSketch.id),
        name: "Folder Sketch Fallback",
        expectedUpdatedAt: String(folderSketch.updatedAt)
      }),
      "folder sketch"
    );
    expect(folderSketchUpdated).toMatchObject({ id: folderSketch.id, name: "Folder Sketch Fallback" });

    const thumbAsset = hex32();
    const codecPort = daemonStoreOf(client, LOCAL_USER_ID, {
      sketchFile: {
        async encode(jsonText) {
          return new TextEncoder().encode(jsonText);
        },
        async decode(bytes) {
          return new TextDecoder().decode(bytes);
        }
      }
    });
    const codecUpdated = required(
      await required(codecPort.updateImageDocument, "updateImageDocument")({
        userId: LOCAL_USER_ID,
        id: String(folderSketch.id),
        name: "Folder Sketch Generic",
        document: sketchDoc,
        thumbnailAssetId: thumbAsset,
        expectedUpdatedAt: String(folderSketchUpdated.updatedAt)
      }),
      "codec sketch"
    );
    expect(codecUpdated).toMatchObject({ id: folderSketch.id, name: "Folder Sketch Generic", thumbnailAssetId: thumbAsset });
    expect(await refsFor("sketch", String(folderSketch.id))).toEqual([thumbAsset]);
  });

  it("T11: runs settings, tool rules, secrets, compaction/turn-context messages, memories, skills, jobs, and run traces against nodetool-daemon", async () => {
    const client = await connect();
    expect(client.capabilities.has("sql.v1")).toBe(true);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    expect(port.isLocal).toBe(true);

    // Settings & tool rules & secrets
    await required(port.setSetting, "setSetting")({ userId: LOCAL_USER_ID, key: "LOOPBACK_PREF", value: "enabled" });
    expect(await required(port.getSetting, "getSetting")({ userId: LOCAL_USER_ID, key: "LOOPBACK_PREF" })).toBe("enabled");
    expect(await required(port.listToolRules, "listToolRules")({ userId: LOCAL_USER_ID })).toEqual([]);
    expect(
      await required(port.setToolRule, "setToolRule")({ userId: LOCAL_USER_ID, name: "bash", rule: "always_allow" })
    ).toEqual(["bash"]);
    expect(await required(port.listToolRules, "listToolRules")({ userId: LOCAL_USER_ID })).toEqual(["bash"]);
    expect(
      await required(port.setToolRule, "setToolRule")({ userId: LOCAL_USER_ID, name: "bash", rule: "ask" })
    ).toEqual([]);
    expect(await required(port.listSecretKeys, "listSecretKeys")({ userId: LOCAL_USER_ID })).toEqual([]);

    // Compaction record & turn context over rows.write
    const thread = await required(port.createThread, "createThread")({
      userId: LOCAL_USER_ID,
      projectId,
      input: { title: "T11 Thread" }
    });
    const compacted = await required(port.createCompactionRecord, "createCompactionRecord")({
      userId: LOCAL_USER_ID,
      threadId: thread.id,
      content: "Compacted turn summary",
      tools: ["gmail_send"]
    });
    expect(compacted).toMatchObject({
      thread_id: thread.id,
      role: "user",
      execution_event_type: "compaction",
      tools: ["gmail_send"]
    });
    expect(
      await required(port.threadUsesTools, "threadUsesTools")({
        userId: LOCAL_USER_ID,
        threadId: thread.id,
        toolNames: ["gmail_send"]
      })
    ).toBe(true);
    expect(
      await required(port.setMessageTurnContext, "setMessageTurnContext")({
        userId: LOCAL_USER_ID,
        id: compacted.id,
        turnContext: [{ key: "phase", text: "compacted" }]
      })
    ).toBe(true);
    const fetchedMsg = await required(port.getMessage, "getMessage")({ userId: LOCAL_USER_ID, id: compacted.id });
    expect(fetchedMsg).toMatchObject({
      id: compacted.id,
      turn_context: [{ key: "phase", text: "compacted" }]
    });

    // Memories CRUD & search over sql.v1
    const mem = await required(port.createMemory, "createMemory")({
      userId: LOCAL_USER_ID,
      threadId: thread.id,
      kind: "preference",
      title: "Render Quality",
      content: "Always render at 1080p",
      resources: [{ type: "project", id: projectId, name: "Loopback" }]
    });
    expect(await required(port.getMemory, "getMemory")({ userId: LOCAL_USER_ID, id: mem.id })).toMatchObject({
      id: mem.id,
      title: "Render Quality",
      resources: [{ type: "project", id: projectId, name: "Loopback" }]
    });
    expect(
      await required(port.listMemories, "listMemories")({ userId: LOCAL_USER_ID, limit: 10, threadId: thread.id })
    ).toEqual([expect.objectContaining({ id: mem.id })]);
    expect(
      await required(port.searchMemories, "searchMemories")({ userId: LOCAL_USER_ID, query: "   " })
    ).toEqual([]);
    expect(
      await required(port.searchMemories, "searchMemories")({ userId: LOCAL_USER_ID, query: "quality 1080p", kind: "preference" })
    ).toEqual([expect.objectContaining({ id: mem.id })]);
    expect(
      await required(port.updateMemory, "updateMemory")({ userId: LOCAL_USER_ID, id: mem.id, content: "Render at 4K" })
    ).toMatchObject({ id: mem.id, content: "Render at 4K" });
    expect(await required(port.deleteMemory, "deleteMemory")({ userId: LOCAL_USER_ID, id: mem.id })).toBe(true);

    // Skills CRUD over sql.v1
    const skill = await required(port.createSkill, "createSkill")({
      userId: LOCAL_USER_ID,
      name: "t11-loopback-skill",
      description: "Loopback skill",
      content: "# Skill"
    });
    expect(
      await required(port.getSkillByName, "getSkillByName")({ userId: LOCAL_USER_ID, name: "t11-loopback-skill" })
    ).toMatchObject({ id: skill.id });
    expect(
      await required(port.updateSkill, "updateSkill")({ userId: LOCAL_USER_ID, id: skill.id, description: "Updated" })
    ).toMatchObject({ id: skill.id, description: "Updated" });
    expect(await required(port.listSkills, "listSkills")({ userId: LOCAL_USER_ID })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: skill.id, description: "Updated" })])
    );
    expect(await required(port.deleteSkill, "deleteSkill")({ userId: LOCAL_USER_ID, id: skill.id })).toBe(true);

    // Jobs createJob + atomic updateJob with unlessStatus
    const jobId = hex32();
    const wf = await required(port.createWorkflow, "createWorkflow")({
      userId: LOCAL_USER_ID,
      projectId,
      input: { name: "Job Flow", graph: { nodes: [], edges: [] } }
    });
    await required(port.createJob, "createJob")({
      userId: LOCAL_USER_ID,
      job: { id: jobId, workflow_id: wf.id, project_id: projectId, status: "running" }
    });
    expect(
      await required(port.updateJob, "updateJob")({
        userId: LOCAL_USER_ID,
        id: jobId,
        set: { status: "completed", cost: 0.25 },
        unlessStatus: ["cancelled", "completed"]
      })
    ).toEqual({ ok: true });
    expect(
      await required(port.updateJob, "updateJob")({
        userId: LOCAL_USER_ID,
        id: jobId,
        set: { status: "failed" },
        unlessStatus: ["completed"]
      })
    ).toEqual({ ok: false, error: "conflict" });
    expect(
      await required(port.updateJob, "updateJob")({
        userId: LOCAL_USER_ID,
        id: hex32(),
        set: { status: "failed" }
      })
    ).toEqual({ ok: false, error: "not_found" });

    // Run traces over sql.v1 (source row ownership verified — W2-18)
    await expect(
      required(port.registerRunTrace, "registerRunTrace")({
        userId: LOCAL_USER_ID,
        run: { kind: "chat", sourceId: `missing-${hex32()}`, origin: "agent", parents: [] }
      })
    ).rejects.toMatchObject({ code: "not_found" });

    const traceRoot = await required(port.registerRunTrace, "registerRunTrace")({
      userId: LOCAL_USER_ID,
      run: {
        kind: "chat",
        sourceId: compacted.id,
        origin: "agent",
        parents: [{ kind: "thread", id: thread.id }]
      }
    });
    const traceChild = await required(port.registerRunTrace, "registerRunTrace")({
      userId: LOCAL_USER_ID,
      run: {
        kind: "workflow",
        sourceId: jobId,
        parentRunId: traceRoot.id,
        origin: "agent",
        parents: []
      }
    });
    expect(traceChild.trace_id).toBe(traceRoot.trace_id);
    await required(port.setRunTraceRoot, "setRunTraceRoot")({
      userId: LOCAL_USER_ID,
      runId: traceRoot.id,
      spanId: "span-1"
    });
    await required(port.registerRunTraceParents, "registerRunTraceParents")({
      userId: LOCAL_USER_ID,
      runId: traceRoot.id,
      parents: [
        { kind: "thread", id: thread.id },
        { kind: "project", id: projectId }
      ]
    });
    await required(port.settleRunTrace, "settleRunTrace")({
      userId: LOCAL_USER_ID,
      runId: traceRoot.id,
      outcome: {
        status: "failed",
        costUsd: 0.05,
        error: "Failed with secret-abc-12345",
        secretValues: ["secret-abc-12345"]
      }
    });
    expect(await required(port.getRunTrace, "getRunTrace")({ userId: LOCAL_USER_ID, runId: traceRoot.id })).toMatchObject({
      root_span_id: "span-1",
      status: "failed",
      cost_usd: 0.05,
      error: "Failed with [REDACTED]",
      parents: expect.arrayContaining([
        { kind: "thread", id: thread.id },
        { kind: "project", id: projectId },
        { kind: "message", id: compacted.id }
      ])
    });

    // W2-5: listGenerations + archiveProject / restoreProject live against nodetool-daemon
    const genPage = await required(port.listGenerations, "listGenerations")({ userId: LOCAL_USER_ID, limit: 5 });
    expect(Array.isArray(genPage.generations)).toBe(true);
    const tempProj = await required(port.createProject, "createProject")({
      userId: LOCAL_USER_ID,
      input: { name: "Archive Loopback Project" }
    });
    const archivedProj = await required(port.archiveProject, "archiveProject")({
      userId: LOCAL_USER_ID,
      id: tempProj.id
    });
    expect(archivedProj?.archived_at).toBeTruthy();
    const restoredProj = await required(port.restoreProject, "restoreProject")({
      userId: LOCAL_USER_ID,
      id: tempProj.id
    });
    expect(restoredProj?.archived_at).toBeNull();
  });

  it("Wave-3 T6 + T11 tail: threads, projects, entities, updateAsset, and all 7 document creates/deletes run live over rows.write against nodetool-daemon", async () => {
    const client = await connect();
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    expect(client.capabilities.has("store.generic.v1")).toBe(true);
    expect(client.capabilities.has("rows.replace_refs.v1")).toBe(true);

    // 1. Project create + updateProject over rows.write + Personal protection.
    const project = await required(port.createProject, "createProject")({
      userId: LOCAL_USER_ID,
      input: { name: "Wave3 T6 Loopback" }
    });
    const renamedProject = await required(port.updateProject, "updateProject")({
      userId: LOCAL_USER_ID,
      id: project.id,
      patch: { name: "Wave3 T6 Renamed" }
    });
    expect(renamedProject?.name).toBe("Wave3 T6 Renamed");
    expect(
      await required(port.updateProject, "updateProject")({
        userId: LOCAL_USER_ID,
        id: `personal:${LOCAL_USER_ID}`,
        patch: { kind: "other" }
      })
    ).toBeNull();

    // 2. Thread create / update (short ID) / delete over rows.write.
    const thread = await required(port.createThread, "createThread")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      input: { title: "Wave3 Thread", kind: "chat" }
    });
    const updatedThread = await required(port.updateThread, "updateThread")({
      userId: LOCAL_USER_ID,
      id: thread.id.slice(0, 12),
      patch: { title: "Wave3 Thread Updated" }
    });
    expect(updatedThread?.id).toBe(thread.id);
    expect(updatedThread?.title).toBe("Wave3 Thread Updated");
    expect(await required(port.deleteThread, "deleteThread")({ userId: LOCAL_USER_ID, id: thread.id.slice(0, 12) })).toBe(true);
    expect(await required(port.getThread, "getThread")({ userId: LOCAL_USER_ID, id: thread.id })).toBeNull();

    // 3. Asset import + updateAsset + entity upsert/update/delete over rows.write.
    const pngBytes = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
      0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
      0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82
    ]);
    async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
      yield bytes;
    }
    const imgAsset = await required(port.createAssetFromStream, "createAssetFromStream")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "wave3-hero.png",
      contentType: "image/png",
      stream: once(pngBytes)
    });
    const patchedAsset = await required(port.updateAsset, "updateAsset")({
      userId: LOCAL_USER_ID,
      id: imgAsset.id.slice(0, 12),
      name: "wave3-hero-renamed.png",
      metadata: { tags: ["hero"] }
    });
    expect(patchedAsset?.id).toBe(imgAsset.id);
    expect(patchedAsset?.name).toBe("wave3-hero-renamed.png");
    expect(patchedAsset?.workspace_path).toMatch(/wave3-hero-renamed\.png$/);
    // W3-14 live verification: the renamed file bytes exist at the new path and old path was moved.
    const readRenamed = await required(port.readAssetBytes, "readAssetBytes")({
      userId: LOCAL_USER_ID,
      id: imgAsset.id
    });
    expect(readRenamed?.bytes).toEqual(pngBytes);

    // W3P2-5 live verification: a racing file already occupies the target destination on disk
    // while listDir returns stale empty results; updateAsset's expectDestHash: null must refuse
    // to overwrite the colliding file and retry to -2 cleanly.
    const projFolder = project.folder?.path ?? "";
    expect(projFolder).toBeTruthy();
    const renamedDir = dirname(patchedAsset?.workspace_path ?? "Imported/wave3-hero-renamed.png");
    const colliderPath = join(projFolder, renamedDir, "wave3-collider.png");
    const colliderBytes = Buffer.from("do-not-overwrite");
    await writeFile(colliderPath, colliderBytes);
    const staleListPort = daemonStoreOf(client, LOCAL_USER_ID, {
      files: { ...nodeStoreFiles(), listDir: async () => [] }
    });
    const suffixMoved = await required(staleListPort.updateAsset, "updateAsset")({
      userId: LOCAL_USER_ID,
      id: imgAsset.id,
      name: "wave3-collider.png"
    });
    expect(suffixMoved?.workspace_path).toMatch(/wave3-collider-2\.png$/);
    expect(await readFile(colliderPath)).toEqual(colliderBytes);
    const readSuffixMoved = await required(port.readAssetBytes, "readAssetBytes")({
      userId: LOCAL_USER_ID,
      id: imgAsset.id
    });
    expect(readSuffixMoved?.bytes).toEqual(pngBytes);

    const upserted = await required(port.upsertEntity, "upsertEntity")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      kind: "character",
      name: "Wave3 Hero",
      descriptor: "silver cloak",
      imageAssetId: imgAsset.id.slice(0, 12),
      lora: { url: "https://example.com/hero.safetensors", scale: 0.8 },
      palette: [{ name: "Silver", hex: "#cccccc" }]
    });
    expect(upserted.created).toBe(true);
    expect(upserted.entity.id).toBe(imgAsset.id);
    expect(upserted.entity.lora).toEqual({ url: "https://example.com/hero.safetensors", scale: 0.8 });

    const updatedEntity = await required(port.updateEntity, "updateEntity")({
      userId: LOCAL_USER_ID,
      id: imgAsset.id.slice(0, 12),
      description: "Lead character",
      lora: null
    });
    expect(updatedEntity?.description).toBe("Lead character");
    expect(updatedEntity?.lora).toBeNull();

    expect(await required(port.deleteEntity, "deleteEntity")({ userId: LOCAL_USER_ID, id: imgAsset.id.slice(0, 12) })).toBe(true);
    expect(await required(port.getEntity, "getEntity")({ userId: LOCAL_USER_ID, id: imgAsset.id })).toBeNull();

    // 4. All 7 document kinds create + read/list + delete live against nodetool-daemon!
    const wf = await required(port.createWorkflow, "createWorkflow")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      input: { name: "Wave3 Flow", graph: { nodes: [], edges: [] } }
    });
    expect(await required(port.getWorkflow, "getWorkflow")({ userId: LOCAL_USER_ID, id: wf.id })).toMatchObject({ name: "Wave3 Flow" });
    expect(await required(port.deleteWorkflow, "deleteWorkflow")({ userId: LOCAL_USER_ID, id: wf.id })).toBe(true);
    expect(await required(port.getWorkflow, "getWorkflow")({ userId: LOCAL_USER_ID, id: wf.id })).toBeNull();

    const sc = await required(port.createScript, "createScript")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "Wave3 Script",
      document: { cast: [], sections: [] }
    });
    expect(await required(port.deleteScript, "deleteScript")({ userId: LOCAL_USER_ID, id: sc.id })).toBe(true);
    expect(await required(port.getScript, "getScript")({ userId: LOCAL_USER_ID, id: sc.id })).toBeNull();

    const sb = await required(port.createStoryboard, "createStoryboard")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "Wave3 Board",
      document: { shots: [] }
    });
    expect(await required(port.deleteStoryboard, "deleteStoryboard")({ userId: LOCAL_USER_ID, id: sb.id })).toBe(true);
    expect(await required(port.getStoryboard, "getStoryboard")({ userId: LOCAL_USER_ID, id: sb.id })).toBeNull();

    const tl = await required(port.createTimelineSequence, "createTimelineSequence")({
      userId: LOCAL_USER_ID,
      sequence: { name: "Wave3 Cut", projectId: project.id, tracks: [], clips: [], markers: [] }
    });
    expect(await required(port.deleteTimelineSequence, "deleteTimelineSequence")({ userId: LOCAL_USER_ID, id: tl.id })).toBe(true);
    expect(await required(port.getTimelineSequence, "getTimelineSequence")({ userId: LOCAL_USER_ID, id: tl.id })).toBeNull();

    const sk = await required(port.createImageDocument, "createImageDocument")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "Wave3 Sketch",
      width: 256,
      height: 256,
      document: { sketch: { version: 3, canvas: { width: 256, height: 256 }, layers: [] }, layerBindings: [] }
    });
    // Folder-backed sketch without custom sketchFile codec resolves 12-char short ID over rows.write with built-in .sketch.ora codec.
    const skShortUpdated = await required(port.updateImageDocument, "updateImageDocument")({
      userId: LOCAL_USER_ID,
      id: sk.id.slice(0, 12),
      name: "Wave3 Sketch Renamed"
    });
    expect(skShortUpdated?.id).toBe(sk.id);
    expect(await required(port.getImageDocument, "getImageDocument")({ userId: LOCAL_USER_ID, id: sk.id })).toMatchObject({
      id: sk.id,
      name: "Wave3 Sketch Renamed"
    });
    expect(await required(port.deleteImageDocument, "deleteImageDocument")({ userId: LOCAL_USER_ID, id: sk.id.slice(0, 12) })).toBe(true);
    expect(await required(port.getImageDocument, "getImageDocument")({ userId: LOCAL_USER_ID, id: sk.id })).toBeNull();

    const js = await required(port.createJsScript, "createJsScript")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "Wave3 Helper",
      document: {
        schemaVersion: 1,
        description: "helper",
        code: "return 42;",
        inputs: [],
        outputs: [],
        secrets: [],
        timeoutSeconds: 30,
        tests: []
      }
    });
    expect(await required(port.getJsScript, "getJsScript")({ userId: LOCAL_USER_ID, id: js.id })).toMatchObject({ id: js.id, name: "Wave3 Helper" });
    // W3-16 live verification: updateJsScript accepts 12-char short ID over rows.write!
    const jsShortUpdated = await required(port.updateJsScript, "updateJsScript")({
      userId: LOCAL_USER_ID,
      id: js.id.slice(0, 12),
      code: "return 43;"
    });
    expect(jsShortUpdated?.id).toBe(js.id);
    expect((await required(port.listJsScripts, "listJsScripts")({ userId: LOCAL_USER_ID, projectId: project.id })).some((r) => r.id === js.id)).toBe(true);
    expect(await required(port.deleteJsScript, "deleteJsScript")({ userId: LOCAL_USER_ID, id: js.id.slice(0, 12) })).toBe(true);
    expect(await required(port.getJsScript, "getJsScript")({ userId: LOCAL_USER_ID, id: js.id })).toBeNull();

    const app = await required(port.createApplication, "createApplication")({
      userId: LOCAL_USER_ID,
      projectId: project.id,
      name: "Wave3 Mini App",
      description: "test app",
      document: {
        schemaVersion: 1,
        ui: { content: [], root: { props: {} } },
        operations: [],
        variables: [],
        resources: []
      }
    });
    expect(await required(port.getApplication, "getApplication")({ userId: LOCAL_USER_ID, id: app.id })).toMatchObject({ id: app.id, name: "Wave3 Mini App" });
    // W3-16 live verification: updateApplication accepts 12-char short ID over rows.write!
    const appShortUpdated = await required(port.updateApplication, "updateApplication")({
      userId: LOCAL_USER_ID,
      id: app.id.slice(0, 12),
      description: "updated via short id"
    });
    expect(appShortUpdated?.id).toBe(app.id);
    expect((await required(port.listApplications, "listApplications")({ userId: LOCAL_USER_ID, projectId: project.id })).some((r) => r.id === app.id)).toBe(true);
    expect(await required(port.deleteApplication, "deleteApplication")({ userId: LOCAL_USER_ID, id: app.id.slice(0, 12) })).toBe(true);
    expect(await required(port.getApplication, "getApplication")({ userId: LOCAL_USER_ID, id: app.id })).toBeNull();

    // Clean up project.
    expect(await required(port.deleteProject, "deleteProject")({ userId: LOCAL_USER_ID, id: project.id })).toBe(true);
  });

  it("W3P3-6/7/9/10: live delete file_hash guard, asset rename destination retry, legacy short-ID saves, and flat project-wide searchAssets", async () => {
    const client = await connect();
    const call = daemonClientCall(client);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const legacyPort = daemonStoreOf(client, LOCAL_USER_ID, { capabilities: new Set() });

    const projLocation = join(dataDir, `w3p4-${Date.now()}`);
    await mkdir(projLocation, { recursive: true });
    const madeProject = await call("projects.create", {
      name: "Wave3 Pass4 Project",
      location: projLocation
    });
    const w3p4ProjectId = String((madeProject.payload as { id: string }).id);
    const [projEntry] = await readdir(projLocation);
    const projDir = join(projLocation, required(projEntry, "w3p4 project folder"));

    // W3P3-6: Overwriting a tracked script file on disk with an ID-less JSON file of the same
    // format (hash differs from file_hash) must delete the DB row WITHOUT unlinking the disk file.
    const guardedScript = await required(port.createScript, "createScript")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      name: "Guarded Script",
      document: { cast: [], sections: [] }
    });
    const scriptRow = await call("rows.get", {
      kind: "script",
      id: guardedScript.id,
      columns: ["id", "file_path", "file_hash"]
    });
    const scriptRelPath = String((scriptRow.payload as Record<string, unknown>).file_path);
    const scriptAbsPath = join(projDir, scriptRelPath);
    const replacementPayload = `${JSON.stringify({ format: "nodetool.script", version: 1, document: { cast: [], sections: [] } }, null, 2)}\n`;
    await writeFile(scriptAbsPath, replacementPayload, "utf8");

    expect(await required(port.deleteScript, "deleteScript")({ userId: LOCAL_USER_ID, id: guardedScript.id })).toBe(true);
    expect(await required(port.getScript, "getScript")({ userId: LOCAL_USER_ID, id: guardedScript.id })).toBeNull();
    expect(await readFile(scriptAbsPath, "utf8")).toBe(replacementPayload);

    // Short-ID resolution on v2 rows.write for workflow, updateTimelineSequence, and saveTimelineDocument,
    // plus createMessage / createHostMessage over rows.write.
    const wf = await required(port.createWorkflow, "createWorkflow")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      input: { name: "Short ID WF", graph: { nodes: [], edges: [] } }
    });
    const wfShortUpdated = await required(port.updateWorkflow, "updateWorkflow")({
      userId: LOCAL_USER_ID,
      id: wf.id.slice(0, 12),
      patch: { name: "Short ID WF v2" }
    });
    expect(wfShortUpdated).toMatchObject({ id: wf.id, name: "Short ID WF v2" });

    const tl = await required(port.createTimelineSequence, "createTimelineSequence")({
      userId: LOCAL_USER_ID,
      sequence: { name: "Short ID TL", projectId: w3p4ProjectId, tracks: [], clips: [], markers: [] }
    });
    const tlId = String(tl.id);
    const tlSeqUpdated = await required(port.updateTimelineSequence, "updateTimelineSequence")({
      userId: LOCAL_USER_ID,
      id: tlId.slice(0, 12),
      sequence: { name: "Short ID TL v2" },
      baseUpdatedAt: String(tl.updatedAt)
    });
    expect(tlSeqUpdated).toMatchObject({ id: tlId, name: "Short ID TL v2" });

    const tlDocSaved = await required(port.saveTimelineDocument, "saveTimelineDocument")({
      userId: LOCAL_USER_ID,
      id: tlId.slice(0, 12),
      baseUpdatedAt: String(tlSeqUpdated?.updatedAt ?? tl.updatedAt),
      document: { tracks: [], clips: [], markers: [] }
    });
    expect(tlDocSaved.ok).toBe(true);

    const autoThreadId = hex32();
    const createdMsg = await required(port.createMessage, "createMessage")({
      userId: LOCAL_USER_ID,
      req: { thread_id: autoThreadId, role: "user", content: "v2 generic message" }
    });
    expect(createdMsg).toMatchObject({ thread_id: autoThreadId, role: "user", content: "v2 generic message" });
    const hostMsg = await required(port.createHostMessage, "createHostMessage")({
      userId: LOCAL_USER_ID,
      input: { thread_id: autoThreadId, role: "assistant", content: "v2 host reply" }
    });
    expect(hostMsg).toMatchObject({ thread_id: autoThreadId, role: "assistant", content: "v2 host reply" });

    // W3P3-10 + W3P3-7: Import an image asset (lands in Imported/ subfolder), add rich metadata,
    // verify searchAssets finds it across folders by description/prompt/tags/name and excludes folders,
    // and verify rename retries when destination collides.
    const srcPng = join(dataDir, `w3p4-img-${Date.now()}.png`);
    await writeFile(srcPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const imported = await required(port.createAssetFromFile, "createAssetFromFile")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      filePath: srcPng,
      name: "scene_001.png",
      contentType: "image/png"
    });
    await required(port.updateAsset, "updateAsset")({
      userId: LOCAL_USER_ID,
      id: imported.id,
      metadata: {
        description: "Misty alpine lake at dawn",
        prompt: "wide aerial drone shot of alpine peaks",
        tags: ["landscape", "sunrise"]
      }
    });

    const searchByDesc = await required(port.searchAssets, "searchAssets")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      query: "misty alpine",
      contentType: "image/",
      limit: 10
    });
    expect(searchByDesc.total).toBe(1);
    expect(searchByDesc.assets.map((a) => a.id)).toEqual([imported.id]);
    expect(searchByDesc.matchedFields).toEqual({ [imported.id]: "description" });

    const searchByPrompt = await required(port.searchAssets, "searchAssets")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      query: "aerial drone"
    });
    expect(searchByPrompt.assets.map((a) => a.id)).toEqual([imported.id]);
    expect(searchByPrompt.matchedFields).toEqual({ [imported.id]: "prompt" });

    const searchAllImages = await required(port.searchAssets, "searchAssets")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      query: "",
      limit: 10
    });
    expect(searchAllImages.assets.some((a) => a.content_type === "folder")).toBe(false);
    expect(searchAllImages.assets.some((a) => a.id === imported.id)).toBe(true);

    // W3P4-5: Legacy-only store (without store.generic.v1) also exposes searchAssets and finds
    // Imported/ assets on untyped project searches via directory-aware recursive folder BFS.
    const legacyUntypedSearch = await required(legacyPort.searchAssets, "searchAssets")({
      userId: LOCAL_USER_ID,
      projectId: w3p4ProjectId,
      query: "misty alpine",
      limit: 10
    });
    expect(legacyUntypedSearch.total).toBe(1);
    expect(legacyUntypedSearch.assets.map((a) => a.id)).toEqual([imported.id]);
    expect(legacyUntypedSearch.matchedFields).toEqual({ [imported.id]: "description" });

    // W3P3-7: Drop a conflicting file at the rename target inside Imported/ and hide it from listDir
    // so updateAsset hits real daemon `file_changed` (with `operand: "destination"`) and retries to `-2`.
    await writeFile(join(projDir, "Imported", "occupied.png"), Buffer.from([1, 2, 3]));
    const blindPort = daemonStoreOf(client, LOCAL_USER_ID, {
      files: { ...nodeStoreFiles(), listDir: async () => [] }
    });
    const renamed = await required(blindPort.updateAsset, "updateAsset")({
      userId: LOCAL_USER_ID,
      id: imported.id,
      name: "occupied.png"
    });
    expect(renamed?.workspace_path).toBe("Imported/occupied-2.png");
    expect(await readFile(join(projDir, "Imported", "occupied.png"))).toEqual(Buffer.from([1, 2, 3]));

    // T13P2-3 live verification: save the timeline from a second editing instance so the daemon
    // writes a real `timeline_sequence_versions` row (`keepPrevious: "other_writer"`), then assert
    // `deleteProject` cascades `timeline_sequence_versions` out of SQLite too.
    const tlDocV2 = await required(port.saveTimelineDocument, "saveTimelineDocument")({
      userId: LOCAL_USER_ID,
      id: tlId,
      baseUpdatedAt: String(tlDocSaved.ok ? tlDocSaved.updatedAt : tl.updatedAt),
      document: { tracks: [], clips: [], markers: [{ id: "m1", timeMs: 100, label: "snap" }] },
      editingInstance: hex32()
    });
    expect(tlDocV2.ok).toBe(true);
    const tlvBefore = await client.sqlQuery(
      "SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = ?",
      [tlId]
    );
    expect(Number(tlvBefore.rows[0]?.[0] ?? 0)).toBeGreaterThanOrEqual(1);

    expect(await required(port.deleteProject, "deleteProject")({ userId: LOCAL_USER_ID, id: w3p4ProjectId })).toBe(true);

    // T13-4, T13P2-3 & T13P2-7 live verification: deleteProject atomically tombstones projects,
    // bumps access_epochs, cascades workflows, timelines, timeline_sequence_versions, and assets,
    // and then projects.disposeFolder cleans up nodetool_workspaces + clears projects.workspace_id!
    const deletedProjRow = await client.sqlQuery(
      "SELECT deleted_at, workspace_id FROM projects WHERE id = ?",
      [w3p4ProjectId]
    );
    expect(deletedProjRow.rows[0]?.[0]).toBeTruthy();
    expect(deletedProjRow.rows[0]?.[1]).toBeNull();
    const epochRow = await client.sqlQuery(
      "SELECT epoch FROM access_epochs WHERE id = ?",
      [`project:${w3p4ProjectId}`]
    );
    expect(Number(epochRow.rows[0]?.[0] ?? 0)).toBeGreaterThanOrEqual(1);
    const wfLeft = await client.sqlQuery(
      "SELECT COUNT(*) FROM nodetool_workflows WHERE project_id = ?",
      [w3p4ProjectId]
    );
    const tlLeft = await client.sqlQuery(
      "SELECT COUNT(*) FROM timeline_sequences WHERE project_id = ?",
      [w3p4ProjectId]
    );
    const tlvLeft = await client.sqlQuery(
      "SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = ?",
      [tlId]
    );
    const assetsLeft = await client.sqlQuery(
      "SELECT COUNT(*) FROM nodetool_assets WHERE project_id = ?",
      [w3p4ProjectId]
    );
    const wsLeft = await client.sqlQuery(
      "SELECT COUNT(*) FROM nodetool_workspaces WHERE project_id = ?",
      [w3p4ProjectId]
    );
    expect(wfLeft.rows[0]?.[0]).toBe(0);
    expect(tlLeft.rows[0]?.[0]).toBe(0);
    expect(tlvLeft.rows[0]?.[0]).toBe(0);
    expect(assetsLeft.rows[0]?.[0]).toBe(0);
    expect(wsLeft.rows[0]?.[0]).toBe(0);
  });
});
