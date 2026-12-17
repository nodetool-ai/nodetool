// A text-to-image and a text-to-video generation aimed at a timeline clip, on
// the real processes: dist/sidecar.mjs, nodetool-daemon and a fake fal queue
// on a loopback port. The timeline sends the request as
// GenerationController::submitRegenerate does: mode image or video with a
// timeline_context. Each case expects one saved asset (row and file) in the
// reply: the timeline attaches it to the draft clip as the take.
// Run `npm run bundle`, then `npm run test:loopback`.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSocketServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";

import { DaemonClient, LOCAL_USER_ID } from "@nodetool-ai/daemon-client";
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
const IMAGE_MODEL = "fal-ai/flux/schnell";
const VIDEO_MODEL = "fal-ai/ltx-2-19b/text-to-video";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

type Row = Record<string, unknown>;

let scratch = "";
let video = new Uint8Array();

beforeAll(async () => {
  if (!existsSync(DAEMON)) throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  if (!existsSync(BUNDLE)) throw new Error("No dist/sidecar.mjs. Run `npm run bundle --workspace=packages/sidecar` first.");
  scratch = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-t2m-")));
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

interface FakeFal {
  readonly origin: string;
  submits: string[];
  close(): Promise<void>;
}

async function startFakeFal(): Promise<FakeFal> {
  let origin = "";
  const fal: Omit<FakeFal, "origin" | "close"> = { submits: [] };
  const json = (res: ServerResponse, body: unknown): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://loopback").pathname;
    for await (const _chunk of req) {
      // The body is not needed.
    }
    if (req.method === "GET" && path === "/media/out.mp4") {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": String(video.byteLength) });
      res.end(Buffer.from(video));
      return;
    }
    if (req.method === "GET" && path === "/media/out.png") {
      res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.byteLength) });
      res.end(PNG);
      return;
    }
    if (req.method === "POST" && (path === `/${IMAGE_MODEL}` || path === `/${VIDEO_MODEL}`)) {
      fal.submits.push(path);
      const application = path.split("/").slice(1, 3).join("/");
      const id = path === `/${IMAGE_MODEL}` ? "fal-image-1" : "fal-video-1";
      const base = `${origin}/${application}/requests/${id}`;
      json(res, { request_id: id, status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel` });
      return;
    }
    if (req.method === "GET" && path.endsWith("/status")) {
      json(res, { status: "COMPLETED" });
      return;
    }
    if (req.method === "GET" && path.includes("/requests/fal-image-1")) {
      json(res, { images: [{ url: `${origin}/media/out.png`, content_type: "image/png", width: 1, height: 1 }] });
      return;
    }
    if (req.method === "GET" && path.includes("/requests/fal-video-1")) {
      json(res, { video: { url: `${origin}/media/out.mp4`, content_type: "video/mp4" } });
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

async function freePort(): Promise<number> {
  const server = createSocketServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

interface Fixture {
  dataDir: string;
  projectsDir: string;
  projectId: string;
  sequenceId: string;
  client: DaemonClient;
  call: DaemonCall;
  fal: FakeFal;
  child: ChildProcess | null;
  logs: string;
  socket: WebSocket | null;
}

const fixtures: Fixture[] = [];

afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    f.socket?.terminate();
    if (f.child && f.child.exitCode === null) {
      f.child.kill("SIGKILL");
      await new Promise((done) => f.child?.once("exit", done));
    }
    await f.client.close();
    await f.fal.close();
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

/** A project with a timeline that holds one draft clip: no asset, no take. */
async function fixture(clipId: string, mediaType: "image" | "video"): Promise<Fixture> {
  const dataDir = realpathSync(await mkdtemp(join(scratch, "data-")));
  const projectsDir = realpathSync(await mkdtemp(join(scratch, "projects-")));
  process.env.SECRETS_MASTER_KEY = MASTER_KEY;
  const client = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "text-to-media-test" },
    want: ["rows.generic.v1"],
    daemonPath: DAEMON,
    daemonArgs: ["--idle-timeout-ms", "300"]
  });
  const call = daemonClientCall(client);
  const fal = await startFakeFal();
  const f: Fixture = { dataDir, projectsDir, projectId: "", sequenceId: "", client, call, fal, child: null, logs: "", socket: null };
  fixtures.push(f);

  await call("secrets.set", { name: "FAL_API_KEY", value: FAL_KEY });
  const project = payloadOf(await call("projects.create", { name: "Film", location: projectsDir }));
  f.projectId = String(project.id);
  f.sequenceId = randomBytes(16).toString("hex");
  await call("documents.create", { kind: "timeline", projectId: f.projectId }, { id: f.sequenceId, name: "Cut" });
  const store = daemonStoreOf(client, LOCAL_USER_ID);
  const loaded = await store.loadTimelineDocument?.({ userId: LOCAL_USER_ID, id: f.sequenceId });
  if (!loaded) throw new Error("the timeline was not created");
  const clip: Row = {
    id: clipId,
    trackId: "track-1",
    name: "draft",
    startMs: 0,
    durationMs: 2000,
    inPointMs: 0,
    outPointMs: 2000,
    mediaType,
    sourceType: "generated",
    status: "generating",
    locked: false,
    versions: []
  };
  const saved = await store.saveTimelineDocument?.({
    userId: LOCAL_USER_ID,
    id: f.sequenceId,
    baseUpdatedAt: loaded.updatedAt,
    document: {
      ...loaded.document,
      tracks: [{ id: "track-1", name: "Video 1", type: "video", index: 0, locked: false, visible: true }],
      clips: [clip],
      markers: []
    } as unknown as typeof loaded.document
  });
  if (!saved?.ok) throw new Error(`the timeline was not saved: ${JSON.stringify(saved)}`);
  return f;
}

async function startSidecar(f: Fixture): Promise<number> {
  const port = await freePort();
  const child = spawn(process.execPath, [BUNDLE, "--data-dir", f.dataDir], {
    env: {
      ...process.env,
      PORT: String(port),
      NODETOOL_SIDECAR_TOKEN: TOKEN,
      NODETOOL_DAEMON_PATH: DAEMON,
      NODETOOL_SIDECAR_FAL_ORIGIN: f.fal.origin,
      NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH: "1",
      PROJECTS_DIR: f.projectsDir,
      SECRETS_MASTER_KEY: MASTER_KEY
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  f.child = child;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      f.logs += chunk.toString("utf8");
    });
  }
  const end = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`The sidecar did not become healthy. Its log:\n${f.logs}`);
    const status = await fetch(`http://127.0.0.1:${port}/health`)
      .then(async (response) => {
        await response.arrayBuffer();
        return response.status;
      })
      .catch(() => 0);
    if (status === 200) return port;
    await sleep(50);
  }
}

/** Send one RPC command as the timeline does and answer the frames of the request. */
async function rpc(f: Fixture, port: number, command: string, data: Row, requestId: string): Promise<Row[]> {
  const frames: Row[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  f.socket = socket;
  socket.on("message", (raw: RawData, isBinary: boolean) => {
    if (!isBinary) frames.push(JSON.parse(String(raw)) as Row);
  });
  await new Promise<void>((done, fail) => {
    socket.once("open", () => done());
    socket.once("error", fail);
  });
  socket.send(JSON.stringify({ command: "set_mode", data: { mode: "text" } }));
  await waitFor("the mode", async () => frames, (all) => all.some((frame) => frame.message === "Mode set to text"));
  socket.send(JSON.stringify({ command, request_id: requestId, data }));
  await waitFor("the answer", async () => frames, (all) => all.some((frame) => frame.request_id === requestId));
  return frames.filter((frame) => frame.request_id === requestId);
}

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 40_000;
  let value = await read();
  while (!done(value)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await sleep(100);
    value = await read();
  }
  return value;
}

async function filesIn(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (path.startsWith(join(folder, ".nodetool")) || path.endsWith(".timeline.json")) continue;
    found.push(path);
  }
  return found;
}

async function assetRows(f: Fixture): Promise<Row[]> {
  const assets = payloadOf(await f.call("rows.list", { kind: "asset", query: {} }));
  return (Object.values(assets).find((value) => Array.isArray(value)) as Row[] | undefined) ?? [];
}

describe("a text-to-media generation for a timeline clip saves one take", () => {
  const cases = [
    { name: "text-to-image", mode: "image", model: IMAGE_MODEL, mediaType: "image" as const },
    { name: "text-to-video", mode: "video", model: VIDEO_MODEL, mediaType: "video" as const }
  ];
  for (const { name, mode, model, mediaType } of cases) {
    it(name, { timeout: 120_000 }, async () => {
      const clipId = "clip-draft";
      const f = await fixture(clipId, mediaType);
      const port = await startSidecar(f);
      const requestId = randomBytes(16).toString("hex");
      const frames = await rpc(f, port, "generate_media", {
        mode,
        provider: "fal_ai",
        model,
        prompt: "a lighthouse at dusk",
        variations: 1,
        ...(mode === "video" && { duration: 2 }),
        timeline_context: { sequence_id: f.sequenceId, target_clip_id: clipId }
      }, requestId);
      const reply = frames.find((frame) => frame.type === "rpc_response");
      expect(JSON.stringify(reply), f.logs).not.toContain("error");
      const assetIds = (reply?.result as { asset_ids?: string[] } | undefined)?.asset_ids ?? [];
      expect(assetIds).toHaveLength(1);
      const rows = await assetRows(f);
      expect(rows.map((row) => row.id)).toEqual(assetIds);
      // The take is on disk in the project folder, not only a row.
      expect(await filesIn(join(f.projectsDir, "Film"))).toHaveLength(1);
      expect(f.fal.submits).toEqual([`/${model}`]);

      // The take is recorded for its clip: a pending attachment, which the
      // timeline marks attached and selected once the take lands.
      const store = daemonStoreOf(f.client, LOCAL_USER_ID);
      const target = { userId: LOCAL_USER_ID, targetType: "timeline_clip", targetId: clipId };
      const pending = (await store.listGenerationAttachments?.(target)) ?? [];
      expect(pending).toEqual([expect.objectContaining({ status: "pending", selected: false })]);
      const generation = await store.getGeneration?.({ userId: LOCAL_USER_ID, id: pending[0].generation_id });
      expect(generation).toMatchObject({ request_id: requestId, document_id: f.sequenceId });
      f.socket?.close();
      const attached = await rpc(
        f,
        port,
        "attach_generation",
        { target_type: "timeline_clip", target_id: clipId, request_id: requestId, selected: true },
        randomBytes(16).toString("hex")
      );
      expect(attached.find((frame) => frame.type === "rpc_response")?.result, f.logs).toEqual({
        generation_id: pending[0].generation_id,
        attachments: [expect.objectContaining({ id: pending[0].id, status: "attached", selected: true })]
      });
      expect(await store.listGenerationAttachments?.(target)).toEqual([
        expect.objectContaining({ id: pending[0].id, status: "attached", selected: true })
      ]);
    });
  }
});
