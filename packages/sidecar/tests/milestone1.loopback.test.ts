// Milestone 1 of docs/plans/native-apps/sidecar.md (section 4.5) on the real
// processes: dist/sidecar.mjs and nodetool-daemon, with a fake fal queue on a
// loopback port. Each case drives the clip edit of section 3.4 over /ws as
// the native GenerationTransport does, stops the sidecar with SIGKILL at one
// boundary of the 4.5 table, starts it again on the same folders and checks
// the persisted result. Run `npm run bundle`, then `npm run test:loopback`.
// Time between the stop and the restart is simulated: the test moves the
// lease expiry and the next check of the generation rows into the past.
//
// The daemon binary is NODETOOL_DAEMON_PATH, else the build of
// native/daemon/build. The FAL key is a daemon secret under SECRETS_MASTER_KEY,
// so no case reads the keychain.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as connectSocket, createServer as createSocketServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";

import {
  boundsAfterWelcome,
  DaemonClient,
  endpointFor,
  FrameDecoder,
  FrameType,
  LOCAL_USER_ID
} from "@nodetool-ai/daemon-client";
import { daemonClientCall, daemonStoreOf } from "@nodetool-ai/daemon-store/node";
import type { DaemonCall } from "@nodetool-ai/daemon-store";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PACKAGE_DIR, "../..");
const BUNDLE = join(PACKAGE_DIR, "dist", "sidecar.mjs");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";
const TOKEN = randomBytes(32).toString("hex");
const MASTER_KEY = randomBytes(32).toString("base64");
const FAL_KEY = `fal-test-${randomBytes(8).toString("hex")}`;
/** A fal model whose manifest entry has the video_to_video task. */
const ENDPOINT = "fal-ai/ltx-2-19b/video-to-video";
const APPLICATION = "fal-ai/ltx-2-19b";
const FAL_REQUEST_ID = "fal-request-1";
/** Before every lease and check the cases write: the instant "after a while" moves them to. */
const LONG_AGO = "2000-01-01T00:00:00.000Z";

type Row = Record<string, unknown>;

let scratch = "";
/** A real two-second H.264 file: the source clip, and what the fake fal returns. */
let video = new Uint8Array();

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  }
  if (!existsSync(BUNDLE)) {
    throw new Error("No dist/sidecar.mjs. Run `npm run bundle --workspace=packages/sidecar` first.");
  }
  scratch = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-m1-")));
  const source = join(scratch, "testsrc.mp4");
  await generateMedia({
    outPath: source,
    video: { source: "testsrc2=size=64x48:rate=24:duration=2" },
    muxerOptions: { movflags: "+faststart" }
  });
  video = new Uint8Array(await readFile(source));
});

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The fake fal: the storage upload of the source, the queue and the result file.

interface FakeFal {
  readonly origin: string;
  /** The paid POSTs: queue submissions. */
  submits: number;
  uploads: number;
  mediaReads: number;
  /** Runs once at the next submission, before the fake answers it. */
  onSubmit: (() => Promise<void>) | null;
  /** Runs once at the next status read, before the fake answers it. */
  onStatus: (() => Promise<void>) | null;
  close(): Promise<void>;
}

async function startFakeFal(): Promise<FakeFal> {
  let origin = "";
  const fal: Omit<FakeFal, "origin" | "close"> = { submits: 0, uploads: 0, mediaReads: 0, onSubmit: null, onStatus: null };
  const json = (res: ServerResponse, body: unknown): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://loopback").pathname;
    // Read the body first, so an early answer never cuts off an upload.
    for await (const _chunk of req) {
      // The body is not needed.
    }
    if (req.method === "POST" && path === "/storage/upload/initiate") {
      fal.uploads += 1;
      json(res, { upload_url: `${origin}/upload/${fal.uploads}`, file_url: `${origin}/files/source-${fal.uploads}.mp4` });
      return;
    }
    if (req.method === "PUT" && path.startsWith("/upload/")) {
      res.writeHead(200).end();
      return;
    }
    if (req.method === "GET" && path === "/media/edit.mp4") {
      fal.mediaReads += 1;
      res.writeHead(200, { "content-type": "video/mp4", "content-length": String(video.byteLength) });
      res.end(Buffer.from(video));
      return;
    }
    if (req.method === "POST" && path === `/${ENDPOINT}`) {
      fal.submits += 1;
      const hook = fal.onSubmit;
      fal.onSubmit = null;
      await hook?.();
      const base = `${origin}/${APPLICATION}/requests/${FAL_REQUEST_ID}`;
      json(res, { request_id: FAL_REQUEST_ID, status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel` });
      return;
    }
    if (req.method === "GET" && path.endsWith(`/requests/${FAL_REQUEST_ID}/status`)) {
      const hook = fal.onStatus;
      fal.onStatus = null;
      await hook?.();
      json(res, { status: "COMPLETED", request_id: FAL_REQUEST_ID });
      return;
    }
    if (req.method === "GET" && path.endsWith(`/requests/${FAL_REQUEST_ID}`)) {
      json(res, { video: { url: `${origin}/media/edit.mp4`, content_type: "video/mp4" } });
      return;
    }
    res.writeHead(404).end();
  };
  const server: Server = createHttpServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(fal, {
    origin,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      })
  });
}

// ---------------------------------------------------------------------------
// The sidecar process.

async function freePort(): Promise<number> {
  const server = createSocketServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

class SidecarProcess {
  logs = "";
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  private constructor(
    readonly child: ChildProcess,
    readonly port: number
  ) {
    child.stdout?.on("data", (chunk: Buffer) => {
      this.logs += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.logs += chunk.toString("utf8");
    });
    this.exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  }

  static async start(f: Fixture): Promise<SidecarProcess> {
    const port = await freePort();
    const child = spawn(process.execPath, [BUNDLE, "--data-dir", f.dataDir], {
      env: {
        ...process.env,
        PORT: String(port),
        NODETOOL_SIDECAR_TOKEN: TOKEN,
        NODETOOL_DAEMON_PATH: DAEMON,
        NODETOOL_SIDECAR_FAL_ORIGIN: f.fal.origin,
        // The fake's result file is on a loopback address, which the checked fetch refuses otherwise.
        NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH: "1",
        PROJECTS_DIR: f.projectsDir,
        SECRETS_MASTER_KEY: MASTER_KEY
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const sidecar = new SidecarProcess(child, port);
    f.sidecars.push(sidecar);
    const end = Date.now() + 30_000;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > end) {
        throw new Error(`The sidecar did not become healthy. Its log:\n${sidecar.logs}`);
      }
      const status = await fetch(`http://127.0.0.1:${port}/health`)
        .then(async (response) => {
          await response.arrayBuffer();
          return response.status;
        })
        .catch(() => 0);
      if (status === 200) return sidecar;
      await sleep(50);
    }
  }

  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  /** SIGKILL, as a crash or a force quit ends it. */
  async kill(): Promise<void> {
    if (this.running) this.child.kill("SIGKILL");
    await this.exited;
  }
}

// ---------------------------------------------------------------------------
// The client of /ws, as native/timeline/src/ai/GenerationTransport.cpp speaks.

class Transport {
  readonly frames: Row[] = [];

  private constructor(readonly socket: WebSocket) {
    socket.on("message", (raw: RawData, isBinary: boolean) => {
      if (isBinary) return;
      this.frames.push(JSON.parse(String(raw)) as Row);
    });
  }

  static async open(sidecar: SidecarProcess): Promise<Transport> {
    const socket = new WebSocket(`ws://127.0.0.1:${sidecar.port}/ws`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    await new Promise<void>((done, fail) => {
      socket.once("open", () => done());
      socket.once("error", fail);
    });
    // The transport's first frame. It sends nothing else before the acknowledgment.
    socket.on("error", () => undefined);
    const transport = new Transport(socket);
    socket.send(JSON.stringify({ command: "set_mode", data: { mode: "text" } }));
    await transport.next((frame) => frame.message === "Mode set to text");
    return transport;
  }

  send(command: string, data: Row, requestId: string): void {
    this.socket.send(JSON.stringify({ command, request_id: requestId, data }));
  }

  async next(match: (frame: Row) => boolean, timeoutMs = 15_000): Promise<Row> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find(match);
      if (found) return found;
      if (Date.now() > end) throw new Error(`No matching frame in ${JSON.stringify(this.frames)}`);
      await sleep(20);
    }
  }

  close(): void {
    this.socket.terminate();
  }
}

// ---------------------------------------------------------------------------
// A proxy of the daemon socket that stops the sidecar when the daemon answers
// assets.import, before the answer reaches it. The sidecar finds the proxy at
// the endpoint of its data folder; the daemon listens on a renamed socket.

interface ImportStop {
  /** Resolves once the proxy held back an assets.import answer. */
  readonly stopped: Promise<void>;
  close(): Promise<void>;
}

async function stopAtImportAnswer(dataDir: string, onAnswer: () => Promise<void>): Promise<ImportStop> {
  const endpoint = await endpointFor(dataDir);
  const real = `${endpoint.socket}.real`;
  await rename(endpoint.socket, real);
  const open = new Set<Socket>();
  let resolveStopped!: () => void;
  const stopped = new Promise<void>((done) => {
    resolveStopped = done;
  });
  let fired = false;
  const server = createSocketServer((client) => {
    const daemon = connectSocket({ path: real });
    open.add(client);
    open.add(daemon);
    const imports = new Set<unknown>();
    const fromClient = new FrameDecoder(boundsAfterWelcome());
    const fromDaemon = new FrameDecoder(boundsAfterWelcome());
    const end = (): void => {
      client.destroy();
      daemon.destroy();
    };
    client.on("data", (chunk: Buffer) => {
      for (const frame of fromClient.feed(chunk)) {
        if (frame.type === FrameType.request && frame.header.method === "assets.import") imports.add(frame.header.id);
      }
      daemon.write(chunk);
    });
    daemon.on("data", (chunk: Buffer) => {
      const frames = fromDaemon.feed(chunk);
      const answer = frames.some((frame) => frame.type === FrameType.response && imports.has(frame.header.id));
      if (answer && !fired) {
        fired = true;
        void onAnswer().finally(() => {
          end();
          resolveStopped();
        });
        return;
      }
      if (!fired) client.write(chunk);
    });
    client.on("close", end);
    daemon.on("close", end);
    client.on("error", end);
    daemon.on("error", end);
  });
  await new Promise<void>((done) => server.listen(endpoint.socket, done));
  return {
    stopped,
    async close() {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      await unlink(endpoint.socket).catch(() => undefined);
      await rename(real, endpoint.socket);
    }
  };
}

// ---------------------------------------------------------------------------
// One fresh daemon folder, project, source clip and fake fal per case.

interface Fixture {
  dataDir: string;
  projectsDir: string;
  projectFolder: string;
  projectId: string;
  sourceAssetId: string;
  sequenceId: string;
  clip: Row;
  /** A daemon client of the test, held for the whole case so the daemon stays up between sidecars. */
  client: DaemonClient;
  call: DaemonCall;
  fal: FakeFal;
  sidecars: SidecarProcess[];
  transports: Transport[];
}

const fixtures: Fixture[] = [];

afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    for (const transport of f.transports) transport.close();
    for (const sidecar of f.sidecars) await sidecar.kill();
    await f.client.close();
    await f.fal.close();
    // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
    const end = Date.now() + 15_000;
    while (existsSync(join(f.dataDir, "daemon.json")) && Date.now() < end) await sleep(50);
    await sleep(200);
    await rm(f.dataDir, { recursive: true, force: true });
    await rm(f.projectsDir, { recursive: true, force: true });
  }
});

function payloadOf(reply: { payload?: unknown }): Row {
  const body = reply.payload;
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("the daemon answered no row");
  return body as Row;
}

async function fixture(): Promise<Fixture> {
  const dataDir = realpathSync(await mkdtemp(join(scratch, "data-")));
  // Outside the data folder, as ~/NodeTool is in an app.
  const projectsDir = realpathSync(await mkdtemp(join(scratch, "projects-")));
  // The daemon this client starts inherits the key, so it reads no keychain.
  process.env.SECRETS_MASTER_KEY = MASTER_KEY;
  const client = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "milestone1-test" },
    want: ["rows.generic.v1"],
    daemonPath: DAEMON,
    daemonArgs: ["--idle-timeout-ms", "300"]
  });
  const call = daemonClientCall(client);
  const fal = await startFakeFal();
  const f: Partial<Fixture> = { dataDir, projectsDir, client, call, fal, sidecars: [], transports: [] };
  fixtures.push(f as Fixture);

  await call("secrets.set", { name: "FAL_API_KEY", value: FAL_KEY });
  const project = payloadOf(await call("projects.create", { name: "Film", location: projectsDir }));
  const projectId = String(project.id);
  const projectFolder = join(projectsDir, "Film");
  expect(existsSync(join(projectFolder, ".nodetool", "project.json"))).toBe(true);

  const sourceFile = join(scratch, `source-${randomBytes(4).toString("hex")}.mp4`);
  await writeFile(sourceFile, video);
  const staged = (await call("assets.stage", { name: "source.mp4", contentType: "video/mp4", projectId })).result as Row;
  const sourceAsset = payloadOf(await call("assets.import", { handle: staged.handle, source: sourceFile }));
  const sourceAssetId = String(sourceAsset.id);

  // A timeline with one video clip that shows the whole source.
  const sequenceId = randomBytes(16).toString("hex");
  await call("documents.create", { kind: "timeline", projectId }, { id: sequenceId, name: "Cut" });
  const store = daemonStoreOf(client, LOCAL_USER_ID);
  const loaded = await store.loadTimelineDocument?.({ userId: LOCAL_USER_ID, id: sequenceId });
  if (!loaded) throw new Error("the timeline was not created");
  const clip: Row = {
    id: "clip-1",
    trackId: "track-1",
    name: "source",
    startMs: 0,
    durationMs: 2000,
    inPointMs: 0,
    outPointMs: 2000,
    currentAssetId: sourceAssetId,
    mediaType: "video",
    sourceType: "imported",
    status: "generated",
    locked: false,
    versions: []
  };
  const document = {
    ...loaded.document,
    tracks: [{ id: "track-1", name: "Video 1", type: "video", index: 0, locked: false, visible: true }],
    clips: [clip],
    markers: []
  };
  const saved = await store.saveTimelineDocument?.({
    userId: LOCAL_USER_ID,
    id: sequenceId,
    baseUpdatedAt: loaded.updatedAt,
    document: document as unknown as typeof loaded.document
  });
  if (!saved?.ok) throw new Error(`the timeline was not saved: ${JSON.stringify(saved)}`);
  return Object.assign(f, { projectFolder, projectId, sourceAssetId, sequenceId, clip }) as Fixture;
}

/** The `generate_media` data of `GenerationController::submitMediaEdit` (ai/ClipRequests.cpp, mediaEditRequest). */
function mediaEditData(f: Fixture): Row {
  const clip = f.clip;
  const durationMs = Number(clip.durationMs);
  return {
    mode: "video_edit",
    provider: "fal_ai",
    model: ENDPOINT,
    prompt: "night",
    source_asset_id: clip.currentAssetId,
    source_context: {
      sequence_id: f.sequenceId,
      clip_id: clip.id,
      source_asset_id: clip.currentAssetId,
      source_start_ms: clip.inPointMs,
      source_end_ms: clip.outPointMs,
      timeline_start_ms: clip.startMs,
      timeline_duration_ms: durationMs,
      speed_multiplier: 1
    },
    duration: Math.round(durationMs / 1000),
    variations: 1,
    timeline_context: { sequence_id: f.sequenceId, source_clip_id: clip.id, target_clip_id: clip.id }
  };
}

/** Send the clip edit on a new /ws connection, as the timeline does. Answers the RPC request id. */
async function submitClipEdit(f: Fixture, sidecar: SidecarProcess): Promise<string> {
  const transport = await Transport.open(sidecar);
  f.transports.push(transport);
  const requestId = randomBytes(16).toString("hex");
  transport.send("generate_media", mediaEditData(f), requestId);
  return requestId;
}

// ---------------------------------------------------------------------------
// The persisted state.

async function list(f: Fixture, kind: string, where: Row[]): Promise<Row[]> {
  const body = payloadOf(await f.call("rows.list", { kind, where, limit: 100 }));
  return Array.isArray(body.rows) ? (body.rows as Row[]) : [];
}

async function generationOf(f: Fixture, requestId: string): Promise<Row> {
  const rows = await list(f, "prediction", [{ column: "request_id", op: "=", value: requestId }]);
  expect(rows).toHaveLength(1);
  return rows[0] as Row;
}

async function attemptOf(f: Fixture, generationId: string): Promise<Row> {
  const rows = await list(f, "generation_attempt", [{ column: "generation_id", op: "=", value: generationId }]);
  expect(rows).toHaveLength(1);
  return rows[0] as Row;
}

/**
 * Time passes after the stop: the leases of the stopped process run out and
 * every scheduled check comes due. Each row moves under its own lease fence.
 */
async function letTimePass(f: Fixture, generationId: string): Promise<void> {
  const [generation] = await list(f, "prediction", [{ column: "id", op: "=", value: generationId }]);
  if (!generation) throw new Error(`no generation ${generationId}`);
  const rows: Array<{ kind: string; row: Row }> = [
    { kind: "prediction", row: generation },
    { kind: "generation_attempt", row: await attemptOf(f, generationId) }
  ];
  for (const { kind, row } of rows) {
    const set: Row = {};
    if (row.lease_owner !== null && row.lease_owner !== undefined) set.lease_expires_at = LONG_AGO;
    if (typeof row.next_check_at === "string") set.next_check_at = LONG_AGO;
    if (Object.keys(set).length === 0) continue;
    await f.call("rows.patch", {}, { kind, id: row.id, expect: { lease_version: row.lease_version }, set });
  }
}

interface Counts {
  /** Paid POSTs at the fake. */
  posts: number;
  /** Asset rows besides the source, in every project. */
  assetRows: number;
  /** Media files in the project folder besides the source: not the timeline file, not the daemon's own folder. */
  files: number;
  /** Takes of the clip whose id is the generation id. */
  takes: number;
}

async function filesIn(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (path.startsWith(join(folder, ".nodetool"))) continue;
    found.push(path.slice(folder.length + 1));
  }
  return found.sort();
}

async function clipOf(f: Fixture): Promise<{ clip: Row; markers: Row[] }> {
  const store = daemonStoreOf(f.client, LOCAL_USER_ID);
  const loaded = await store.loadTimelineDocument?.({ userId: LOCAL_USER_ID, id: f.sequenceId });
  if (!loaded) throw new Error("the timeline is gone");
  const clip = (loaded.document.clips as unknown as Row[]).find((candidate) => candidate.id === f.clip.id);
  if (!clip) throw new Error("the clip is gone");
  return { clip, markers: loaded.document.markers as unknown as Row[] };
}

async function countsOf(f: Fixture, generationId: string): Promise<Counts> {
  // The asset list is a read kind: its filter is `query`, and no project in it means every project.
  const assets = payloadOf(await f.call("rows.list", { kind: "asset", query: {} }));
  const page = Object.values(assets).find((value) => Array.isArray(value)) as Row[] | undefined;
  expect(page?.some((row) => row.id === f.sourceAssetId)).toBe(true);
  const assetRows = (page ?? []).filter((row) => row.id !== f.sourceAssetId);
  const files = (await filesIn(f.projectFolder)).filter((path) => path !== "Imported/source.mp4" && !path.endsWith(".timeline.json"));
  const { clip } = await clipOf(f);
  const takes = (Array.isArray(clip.versions) ? (clip.versions as Row[]) : []).filter((take) => take.id === generationId);
  return { posts: f.fal.submits, assetRows: assetRows.length, files: files.length, takes: takes.length };
}

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, sidecar?: SidecarProcess): Promise<T> {
  const end = Date.now() + 20_000;
  let value = await read();
  while (!done(value)) {
    if (Date.now() > end) {
      const frames = fixtures.flatMap((f) => f.transports.flatMap((transport) => transport.frames));
      throw new Error(
        `Timed out waiting for ${what}: ${JSON.stringify(value)}\n/ws frames: ${JSON.stringify(frames)}` +
          (sidecar ? `\nSidecar log:\n${sidecar.logs}` : "")
      );
    }
    await sleep(100);
    value = await read();
  }
  return value;
}

const recovered = (row: Row): boolean => row.status === "completed" && row.attachment_status === "attached";

/** Stop after the bind: the fake takes the first status read as the stop. */
async function stopAfterBind(f: Fixture): Promise<{ requestId: string; generationId: string }> {
  const live = await SidecarProcess.start(f);
  f.fal.onStatus = () => live.kill();
  const requestId = await submitClipEdit(f, live);
  await waitFor("the stop after the bind", async () => live.running, (running) => !running, live);
  const generation = await generationOf(f, requestId);
  const attempt = await attemptOf(f, String(generation.id));
  expect(attempt.provider_request_id).toBe(FAL_REQUEST_ID);
  return { requestId, generationId: String(generation.id) };
}

/** Restart on the same folders and wait for the generation to be recovered with its take. */
async function recover(f: Fixture, requestId: string, generationId: string): Promise<{ generation: Row; sidecar: SidecarProcess }> {
  await letTimePass(f, generationId);
  const sidecar = await SidecarProcess.start(f);
  try {
    const generation = await waitFor("the recovered generation", () => generationOf(f, requestId), recovered, sidecar);
    return { generation, sidecar };
  } catch (error) {
    const outputs = await list(f, "generation_output", [{ column: "generation_id", op: "=", value: generationId }]);
    const attachments = await list(f, "generation_attachment", [{ column: "generation_id", op: "=", value: generationId }]);
    const attempt = await attemptOf(f, generationId);
    throw new Error(`${(error as Error).message}\noutputs: ${JSON.stringify(outputs)}\nattachments: ${JSON.stringify(attachments)}\nattempt: ${JSON.stringify(attempt)}`);
  }
}

/**
 * One more recovery pass on a restart, which runs one as soon as it is
 * connected. Time passes first, so every row that waits for a check is due.
 */
async function anotherRecoveryPass(f: Fixture, sidecar: SidecarProcess, generationId: string): Promise<void> {
  await sidecar.kill();
  await letTimePass(f, generationId);
  const again = await SidecarProcess.start(f);
  await waitFor("the next recovery pass", async () => again.logs, (logs) => logs.includes("Connected to the daemon"), again);
  // The pass starts at the connect. Give it the time of a poll.
  await sleep(1_500);
}

describe("milestone 1: a clip edit on the sidecar survives a stop at each boundary", () => {
  it("after the fake accepts the submission, before the request id is persisted", { timeout: 120_000 }, async () => {
    const f = await fixture();
    const live = await SidecarProcess.start(f);
    f.fal.onSubmit = () => live.kill();
    const requestId = await submitClipEdit(f, live);
    await waitFor("the stop at the submission", async () => live.running, (running) => !running, live);
    const generation = await generationOf(f, requestId);
    const generationId = String(generation.id);
    expect((await attemptOf(f, generationId)).provider_request_id ?? null).toBeNull();

    await letTimePass(f, generationId);
    const sidecar = await SidecarProcess.start(f);
    const attempt = await waitFor(
      "the recorded unknown submission",
      () => attemptOf(f, generationId),
      (row) => row.submission_status === "submission_unknown",
      sidecar
    );
    expect(attempt.provider_request_id ?? null).toBeNull();

    const transport = await Transport.open(sidecar);
    f.transports.push(transport);
    const lookupId = randomBytes(16).toString("hex");
    transport.send("lookup_generations", { request_ids: [requestId] }, lookupId);
    const answer = await transport.next((frame) => frame.request_id === lookupId);
    const generations = (answer.result as { generations: Row[] }).generations;
    expect(generations).toHaveLength(1);
    expect(generations[0]).toMatchObject({ request_id: requestId, generation_id: generationId, asset_ids: [] });
    expect(generations[0]?.submission_status).toBe("submission_unknown");

    await anotherRecoveryPass(f, sidecar, generationId);
    expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 0, files: 0, takes: 0 });
    expect(f.fal.mediaReads).toBe(0);
  });

  it("after the request id is bound, before the import", { timeout: 120_000 }, async () => {
    const f = await fixture();
    const { requestId, generationId } = await stopAfterBind(f);
    expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 0, files: 0, takes: 0 });

    const { generation, sidecar } = await recover(f, requestId, generationId);
    const assetIds = generation.asset_ids as string[];
    expect(assetIds).toHaveLength(1);
    const { clip } = await clipOf(f);
    const take = (clip.versions as Row[]).find((candidate) => candidate.id === generationId);
    expect(take).toMatchObject({ assetId: assetIds[0], source: "video_to_video" });
    const outputs = await list(f, "generation_output", [{ column: "generation_id", op: "=", value: generationId }]);
    expect(outputs).toMatchObject([{ status: "ready", asset_id: assetIds[0], pending_import: null }]);
    expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 1, files: 1, takes: 1 });

    await anotherRecoveryPass(f, sidecar, generationId);
    expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 1, files: 1, takes: 1 });
    expect(f.fal.mediaReads).toBe(1);
  });

  it("after the daemon commits the import, before the output is marked ready", { timeout: 120_000 }, async () => {
    const f = await fixture();
    const live: { sidecar: SidecarProcess | null } = { sidecar: null };
    // The live sidecar reaches the daemon through the proxy.
    const proxy = await stopAtImportAnswer(f.dataDir, async () => {
      await live.sidecar?.kill();
    });
    try {
      live.sidecar = await SidecarProcess.start(f);
      const requestId = await submitClipEdit(f, live.sidecar);
      await waitFor("the stop at the import answer", async () => live.sidecar?.running ?? false, (running) => !running, live.sidecar);
      await proxy.stopped;
      const generation = await generationOf(f, requestId);
      const generationId = String(generation.id);
      const outputs = await list(f, "generation_output", [{ column: "generation_id", op: "=", value: generationId }]);
      expect(outputs).toHaveLength(1);
      const pending = outputs[0]?.pending_import as { handle: string; assetId: string } | null;
      expect(pending).toMatchObject({ handle: expect.any(String), assetId: expect.any(String) });
      expect(outputs[0]?.status).not.toBe("ready");
      // The daemon committed the asset that the stopped sidecar never heard of.
      expect(await countsOf(f, generationId)).toMatchObject({ posts: 1, assetRows: 1, files: 1, takes: 0 });
      await proxy.close();

      const { generation: done, sidecar } = await recover(f, requestId, generationId);
      expect(done.asset_ids).toEqual([pending?.assetId]);
      const ready = await list(f, "generation_output", [{ column: "generation_id", op: "=", value: generationId }]);
      expect(ready).toMatchObject([{ status: "ready", asset_id: pending?.assetId, pending_import: null }]);
      const { clip } = await clipOf(f);
      expect((clip.versions as Row[]).filter((take) => take.id === generationId)).toMatchObject([{ assetId: pending?.assetId }]);
      expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 1, files: 1, takes: 1 });

      await anotherRecoveryPass(f, sidecar, generationId);
      expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 1, files: 1, takes: 1 });
      expect(f.fal.mediaReads).toBe(1);
    } finally {
      await proxy.close().catch(() => undefined);
    }
  });

  it("keeps an unrelated timeline edit that another client saved while the sidecar was stopped (F3)", { timeout: 120_000 }, async () => {
    const f = await fixture();
    const { requestId, generationId } = await stopAfterBind(f);

    // A second daemon client, the editor of the app, saves an unrelated edit.
    const editor = await DaemonClient.connect({
      dataDir: f.dataDir,
      identity: { kind: "trusted", name: "milestone1-editor" },
      want: ["rows.generic.v1"],
      start: false
    });
    try {
      const store = daemonStoreOf(editor, LOCAL_USER_ID);
      const loaded = await store.loadTimelineDocument?.({ userId: LOCAL_USER_ID, id: f.sequenceId });
      if (!loaded) throw new Error("the timeline is gone");
      const marker = { id: "marker-1", timeMs: 500, label: "keep me" };
      const saved = await store.saveTimelineDocument?.({
        userId: LOCAL_USER_ID,
        id: f.sequenceId,
        baseUpdatedAt: loaded.updatedAt,
        document: { ...loaded.document, markers: [...loaded.document.markers, marker] }
      });
      expect(saved?.ok).toBe(true);
    } finally {
      await editor.close();
    }

    await recover(f, requestId, generationId);
    const { clip, markers } = await clipOf(f);
    expect((clip.versions as Row[]).filter((take) => take.id === generationId)).toHaveLength(1);
    expect(markers).toMatchObject([{ id: "marker-1", label: "keep me" }]);
    expect(await countsOf(f, generationId)).toEqual({ posts: 1, assetRows: 1, files: 1, takes: 1 });
  });
});
