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

import { daemonClientCall, daemonStoreOf } from "../src/node.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) => existsSync(path)) ||
  "";
const WANT = ["rows.generic.v1", "documents.core.v1", "documents.lifecycle.v1", "projects.write.v1", "assets.write.v1"];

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
    await daemonClientCall(client)("settings.update", {}, { settings: { LOOPBACK_SETTING: "on" } });
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    expect(await required(port.getSetting, "getSetting")({ userId: LOCAL_USER_ID, key: "LOOPBACK_SETTING" })).toBe("on");
    expect(await required(port.listSettings, "listSettings")({ userId: LOCAL_USER_ID, keys: ["LOOPBACK_SETTING", "LOOPBACK_UNSET"] })).toEqual([
      { key: "LOOPBACK_SETTING", value: "on", description: "", updated_at: null }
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
    await call("projects.remove", { id: gone });
    expect(await owns({ userId: LOCAL_USER_ID, projectId: gone })).toBe(false);
  });

  it("saves chat messages, finds a protected tool in a thread and lists its generations", async () => {
    const port = await store();
    const thread = await required(port.createThread, "createThread")({ userId: LOCAL_USER_ID, projectId, input: { title: "Chat" } });
    const create = required(port.createChatMessage, "createChatMessage");
    const id = hex32();
    const asked = await create({ userId: LOCAL_USER_ID, message: { id, thread_id: thread.id, role: "user", content: "send it", turn_context: [{ key: "k", text: "t" }] } });
    expect(asked).toMatchObject({ id, thread_id: thread.id, role: "user", content: "send it", turn_context: null });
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
    const call = daemonClientCall(client);
    const port = daemonStoreOf(client, LOCAL_USER_ID);
    const id = hex32();
    await call("documents.create", { kind: "timeline", projectId }, { id, name: "Cut" });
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
});
