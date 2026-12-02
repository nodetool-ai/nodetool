import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Asset,
  initDb,
  ModelObserver,
  Setting
} from "@nodetool-ai/models";
import { documentModelInterfaces } from "@nodetool-ai/document-services";
import {
  ProcessingContext,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { getAssetFileName } from "@nodetool-ai/protocol";
import {
  emptyHostScriptDocument,
  emptyHostTimelineDocument,
  isHostError
} from "@nodetool-ai/runtime-core";
import {
  CreateStoryboardNode,
  RecastStoryboardNode
} from "../../video-nodes/src/nodes/storyboard.js";
import { createNodetoolClient } from "../src/client.js";
import { createServerHost } from "../src/host.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "../../runtime-core/tests/host-contract/cases.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const SERVER_ENTRY = resolve(REPO_ROOT, "packages/websocket/dist/server.js");
const E2E_MASTER_KEY_B64 = "RTJFX1RFU1RfS0VZX0RPX05PVF9VU0VfSU5fUFJPRCE=";
const AUTH_TOKEN = "host-e2e-static-bearer-token-0123456789";
const DEFAULT_USER_ID = "1";

// Valid 1x1 red PNG file bytes.
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64"
);

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

interface RealServerHandle {
  readonly baseUrl: string;
  readonly port: number;
  readonly dbPath: string;
  readonly assetDir: string;
  readonly xdgDataHome: string;
  stop(): Promise<void>;
}

async function startRealServer(dataRoot: string): Promise<RealServerHandle> {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const xdgDataHome = join(dataRoot, "xdg");
  const dbPath = join(dataRoot, "nodetool.sqlite3");
  const assetDir = join(dataRoot, "assets");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    SERVER_AUTH_TOKEN: AUTH_TOKEN,
    XDG_DATA_HOME: xdgDataHome,
    APPDATA: xdgDataHome,
    DB_PATH: dbPath,
    ASSET_FOLDER: assetDir,
    PROJECTS_DIR: join(dataRoot, "projects"),
    NODETOOL_STORAGE_BACKEND: "file",
    NODETOOL_PYTHON_ON_DEMAND: "true",
    SECRETS_MASTER_KEY: E2E_MASTER_KEY_B64
  };
  delete env["DATABASE_URL"];
  delete env["SUPABASE_URL"];
  delete env["SUPABASE_KEY"];
  delete env["OIDC_ISSUER"];
  delete env["NODETOOL_ENV"];

  let stderrTail = "";
  const child: ChildProcess = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
  });

  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Real server exited early with code ${child.exitCode}.\nLogs:\n${stderrTail}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Server still starting.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    child.kill("SIGKILL");
    throw new Error(`Real server did not become healthy in time.\nLogs:\n${stderrTail}`);
  }

  return {
    baseUrl,
    port,
    dbPath,
    assetDir,
    xdgDataHome,
    async stop() {
      if (child.exitCode !== null) return;
      await new Promise<void>((resolveStop) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolveStop();
        }, 5000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveStop();
        });
        child.kill("SIGTERM");
      });
    }
  };
}

/** Recursively search a directory tree for a file whose bytes match `expected`. */
function findFileWithExactBytes(dir: string, expected: Uint8Array): string | null {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileWithExactBytes(full, expected);
      if (hit) return hit;
    } else if (entry.isFile()) {
      const st = statSync(full);
      if (st.size === expected.byteLength) {
        const buf = readFileSync(full);
        if (Buffer.compare(buf, expected) === 0) {
          return full;
        }
      }
    }
  }
  return null;
}

describe("Host interface E2E — real Fastify server, real SQLite DB, real asset files", () => {
  let dataRoot = "";
  let server: RealServerHandle | null = null;

  beforeAll(async () => {
    dataRoot = mkdtempSync(join(tmpdir(), "nodetool-host-real-e2e-"));
    server = await startRealServer(dataRoot);
  }, 45_000);

  afterAll(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
    ModelObserver.clear();
    if (dataRoot) {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  async function clearServerState(
    client: ReturnType<typeof createNodetoolClient>
  ): Promise<void> {
    // Delete documents and assets through the server's own API so only the
    // server process writes to its SQLite file during live requests.
    const boards = await client.trpc.storyboards.list.query({});
    for (const board of boards) {
      await client.trpc.storyboards.delete.mutate({ id: board.id });
    }
    const scripts = await client.trpc.scripts.list.query({});
    for (const script of scripts) {
      await client.trpc.scripts.delete.mutate({ id: script.id });
    }
    const timelines = await client.trpc.timeline.list.query({});
    for (const timeline of timelines) {
      await client.trpc.timeline.delete.mutate({ id: timeline.id });
    }
    const sketches = await client.trpc.sketch.list.query({});
    for (const sketch of sketches) {
      await client.trpc.sketch.delete.mutate({ id: sketch.id });
    }
    for (;;) {
      const page = await client.trpc.workflows.list.query({ limit: 100 });
      if (page.workflows.length === 0) break;
      for (const workflow of page.workflows) {
        await client.trpc.workflows.delete.mutate({ id: workflow.id });
      }
      if (!page.next) break;
    }
    for (;;) {
      const page = await client.trpc.threads.list.query({ limit: 100 });
      if (page.threads.length === 0) break;
      for (const thread of page.threads) {
        await client.trpc.threads.delete.mutate({ id: thread.id });
      }
      if (!page.next) break;
    }
    for (;;) {
      const page = await client.trpc.assets.list.query({ page_size: 100 });
      if (page.assets.length === 0) break;
      for (const asset of page.assets) {
        await client.trpc.assets.delete.mutate({ id: asset.id });
      }
      if (!page.next) break;
    }
    const projects = await client.trpc.projects.list.query({});
    for (const project of projects) {
      if (project.isPersonal) continue;
      await client.trpc.projects.delete.mutate({ id: project.id });
    }
    const archivedProjects = await client.trpc.projects.archived.query({});
    for (const project of archivedProjects) {
      if (project.isPersonal) continue;
      await client.trpc.projects.delete.mutate({ id: project.id });
    }
  }

  async function createRealServerFixture(): Promise<HostContractFixture> {
    if (!server) throw new Error("Real server is not running");

    const controller = new AbortController();
    const client = createNodetoolClient({
      baseUrl: server.baseUrl,
      authToken: AUTH_TOKEN
    });
    await clearServerState(client);
    const host = createServerHost(client, { signal: controller.signal });

    return {
      host,
      expectedBackend: "server-client",
      async seedSetting(key: string, value: string) {
        await client.trpc.settings.update.mutate({
          settings: { [key]: value }
        });
      },
      async createFolder(name: string) {
        const res = await client.fetch(`${server!.baseUrl}/api/assets`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            content_type: "folder",
            parent_id: DEFAULT_USER_ID
          })
        });
        if (!res.ok) {
          throw new Error(
            `POST /api/assets folder failed (${res.status}): ${await res.text()}`
          );
        }
        const created = (await res.json()) as { id: string };
        return created.id;
      },
      cancel() {
        controller.abort();
      },
      async invokeUnserved() {
        await host.secrets.get("OPENAI_API_KEY");
      }
    };
  }

  describe("25-case contract suite against real server + real SQLite + real files", () => {
    for (const tc of HOST_CONTRACT_CASES) {
      it(tc.name, async () => {
        await tc.run(createRealServerFixture);
      });
    }

    it("db.entities round trip against real server", async () => {
      const fixture = await createRealServerFixture();
      const { host } = fixture;
      const img1 = await host.storage.assets.put(new Uint8Array(SAMPLE_PNG), {
        name: "entity-e2e-1.png",
        contentType: "image/png"
      });
      const img2 = await host.storage.assets.put(new Uint8Array(SAMPLE_PNG), {
        name: "entity-e2e-2.png",
        contentType: "image/png"
      });

      const created = await host.db.entities.create({
        kind: "location",
        name: "Misty Harbor",
        descriptor: "foggy docks at dawn",
        imageAssetId: img1.id,
        tags: ["exterior", "dawn"]
      });
      expect(created.id).toBe(img1.id);
      expect(created.name).toBe("Misty Harbor");

      const fetched = await host.db.entities.get(created.id);
      expect(fetched?.descriptor).toBe("foggy docks at dawn");

      const listed = await host.db.entities.list({
        kind: "location",
        tags: ["dawn"],
        nameContains: "harbor"
      });
      expect(listed.rows.map((r) => r.id)).toContain(created.id);

      const updated = await host.db.entities.update(created.id, {
        descriptor: "sunlit docks at noon",
        imageAssetId: img2.id
      });
      expect(updated.descriptor).toBe("sunlit docks at noon");
      expect(updated.reference_images?.[0]?.asset_id).toBe(img2.id);

      await host.db.entities.delete(created.id);
      expect(await host.db.entities.get(created.id)).toBeNull();

      let deleteAgainErr: unknown = null;
      try {
        await host.db.entities.delete(created.id);
      } catch (err) {
        deleteAgainErr = err;
      }
      expect(isHostError(deleteAgainErr) && deleteAgainErr.code).toBe(
        "not_found"
      );
    });
  });

  it("persists real asset files on disk and survives a full server restart", async () => {
    if (!server) throw new Error("Real server is not running");

    const client1 = createNodetoolClient({
      baseUrl: server.baseUrl,
      authToken: AUTH_TOKEN
    });
    await clearServerState(client1);
    const host1 = createServerHost(client1);

    // 1. Upload real PNG image and real text file over HTTP multipart.
    const pngAsset = await host1.storage.assets.put(new Uint8Array(SAMPLE_PNG), {
      name: "red-pixel.png",
      contentType: "image/png",
      metadata: { source: "e2e" }
    });
    const txtBytes = new TextEncoder().encode("Real file persisted on disk for Host E2E.\n");
    const txtAsset = await host1.storage.assets.put(txtBytes, {
      name: "notes.txt",
      contentType: "text/plain"
    });

    // 2. Verify real files actually landed on disk with byte-for-byte identity.
    const pngOnDisk = findFileWithExactBytes(dataRoot, SAMPLE_PNG);
    const txtOnDisk = findFileWithExactBytes(dataRoot, txtBytes);
    expect(pngOnDisk).not.toBeNull();
    expect(txtOnDisk).not.toBeNull();

    // 3. Create & update a storyboard, script, and timeline sequence, and store a setting.
    const board = await host1.db.storyboards.create({
      name: "Restart Persistence Board"
    });
    const updatedBoard = await host1.db.storyboards.update(board.id, {
      name: "Restart Persistence Board v2",
      baseUpdatedAt: board.updatedAt
    });

    const scriptDoc = emptyHostScriptDocument();
    scriptDoc.sections = [
      {
        id: "sec-restart",
        title: "Opening",
        lines: [{ id: "line-1", text: "Survives restart", takes: [] }]
      }
    ];
    const script = await host1.db.scripts.create({
      name: "Restart Persistence Script",
      document: scriptDoc
    });
    const updatedScript = await host1.db.scripts.update(script.id, {
      name: "Restart Persistence Script v2",
      baseUpdatedAt: script.updatedAt
    });

    const timelineDoc = emptyHostTimelineDocument();
    timelineDoc.markers = [
      { id: "m-restart", timeMs: 1500, label: "Restart Beat" }
    ];
    const timeline = await host1.db.timelineSequences.create({
      name: "Restart Persistence Timeline",
      fps: 24,
      width: 1280,
      height: 720,
      document: timelineDoc
    });
    const updatedTimeline = await host1.db.timelineSequences.update(
      timeline.id,
      {
        name: "Restart Persistence Timeline v2",
        fps: 30,
        baseUpdatedAt: timeline.updatedAt
      }
    );

    await client1.trpc.settings.update.mutate({
      settings: { OLLAMA_KEEP_ALIVE: "25m" }
    });

    // Verify real SQLite DB file exists on disk and holds the persisted rows.
    expect(existsSync(server.dbPath)).toBe(true);
    expect(statSync(server.dbPath).size).toBeGreaterThan(0);

    // 4. Stop the real server process completely and boot a fresh server process
    //    against the same on-disk database and asset folder.
    await server.stop();
    server = await startRealServer(dataRoot);

    const client2 = createNodetoolClient({
      baseUrl: server.baseUrl,
      authToken: AUTH_TOKEN
    });
    const host2 = createServerHost(client2);

    const boardAfter = await host2.db.storyboards.get(board.id);
    expect(boardAfter).not.toBeNull();
    expect(boardAfter!.name).toBe("Restart Persistence Board v2");
    expect(boardAfter!.updatedAt).toBe(updatedBoard.updatedAt);

    const scriptAfter = await host2.db.scripts.get(script.id);
    expect(scriptAfter).not.toBeNull();
    expect(scriptAfter!.name).toBe("Restart Persistence Script v2");
    expect(scriptAfter!.updatedAt).toBe(updatedScript.updatedAt);
    expect(scriptAfter!.document.sections[0]?.lines[0]?.text).toBe(
      "Survives restart"
    );

    const timelineAfter = await host2.db.timelineSequences.get(timeline.id);
    expect(timelineAfter).not.toBeNull();
    expect(timelineAfter!.name).toBe("Restart Persistence Timeline v2");
    expect(timelineAfter!.fps).toBe(30);
    expect(timelineAfter!.updatedAt).toBe(updatedTimeline.updatedAt);
    expect(timelineAfter!.markers[0]?.label).toBe("Restart Beat");

    const pngRowAfter = await host2.db.assets.get(pngAsset.id);
    expect(pngRowAfter).not.toBeNull();
    expect(pngRowAfter!.name).toBe("red-pixel.png");

    const pngReadAfter = await host2.storage.assets.read(pngAsset.id);
    expect(pngReadAfter).not.toBeNull();
    expect(Buffer.compare(Buffer.from(pngReadAfter!), SAMPLE_PNG)).toBe(0);

    const txtReadAfter = await host2.storage.assets.read(txtAsset.id);
    expect(txtReadAfter).not.toBeNull();
    expect(new TextDecoder().decode(txtReadAfter!)).toBe(
      "Real file persisted on disk for Host E2E.\n"
    );

    const settingAfter = await host2.db.settings.get("OLLAMA_KEEP_ALIVE");
    expect(settingAfter).not.toBeNull();
    expect(settingAfter!.value).toBe("25m");
  }, 45_000);

  it("shares real SQLite DB and asset files between ProcessingContext.host (nodes) and createServerHost (HTTP)", async () => {
    if (!server) throw new Error("Real server is not running");
    const httpClient = createNodetoolClient({
      baseUrl: server.baseUrl,
      authToken: AUTH_TOKEN
    });
    await clearServerState(httpClient);

    // Wire a real ProcessingContext against the SAME on-disk SQLite DB file
    // and real FileStorageAdapter directory the live Fastify server uses.
    initDb(server.dbPath);
    const assetAdapter = new FileStorageAdapter(server.assetDir);
    const docIfaces = documentModelInterfaces();
    const modelInterfaces: ProcessingContextModelInterfaces = {
      ...docIfaces,
      getSetting: async ({ userId, key }) => {
        const setting = await Setting.find(userId, key);
        return setting && setting.value.length > 0 ? setting.value : null;
      },
      createAsset: async (args) => {
        const asset = await Asset.create({
          user_id: args.userId,
          workflow_id: args.workflowId ?? null,
          job_id: args.jobId ?? null,
          project_id: args.projectId ?? "default",
          parent_id: args.parentId ?? args.userId,
          node_id: args.nodeId ?? null,
          name: args.name,
          content_type: args.contentType,
          metadata: args.metadata ?? null,
          size: args.content.byteLength
        });
        const key = `${args.userId}/${getAssetFileName(asset.id, asset.content_type)}`;
        await assetAdapter.store(key, args.content, asset.content_type);
        return asset;
      }
    };

    const context = new ProcessingContext({
      jobId: "e2e-node-job",
      workflowId: "e2e-node-wf",
      userId: DEFAULT_USER_ID,
      projectId: "default",
      assetStorage: assetAdapter,
      workspace: null,
      inheritHostDefaults: false,
      modelInterfaces
    });

    try {
      // 1. Write a real PNG asset through ProcessingContext.host.storage.assets.put
      //    and register it as a library entity ("Nova") on the same SQLite DB.
      const nodeAsset = await context.host.storage.assets.put(
        new Uint8Array(SAMPLE_PNG),
        {
          name: "hero-ref.png",
          contentType: "image/png"
        }
      );
      const { entity: novaEntity } = await docIfaces.upsertEntity!({
        userId: DEFAULT_USER_ID,
        projectId: "default",
        imageAssetId: nodeAsset.id,
        kind: "character",
        name: "Nova",
        descriptor: "a courier in a red coat"
      });

      // 2. Run real CreateStoryboardNode (uses context.host.db.storyboards).
      const createNode = new CreateStoryboardNode();
      createNode.name = "Harbor Opening";
      createNode.reuse_existing = false;
      createNode.cast = [novaEntity];
      createNode.screenplay = {
        type: "screenplay",
        id: "sp-e2e",
        title: "Harbor Opening",
        aspect_ratio: "16:9",
        shots: [
          {
            type: "shot",
            id: "shot-1",
            index: 0,
            action: "Wide shot of Nova walking a misty harbor at dawn",
            status: "planned"
          }
        ]
      };
      const createdOut = await createNode.process(context);
      const boardId = String(createdOut.storyboard.id);
      expect(boardId.length).toBeGreaterThan(0);

      // 3. Run real RecastStoryboardNode twice (uses context.host.db.storyboards.list({ recastOf })).
      const recastNode = new RecastStoryboardNode();
      recastNode.storyboard = createdOut.storyboard;
      recastNode.reuse_existing = true;
      recastNode.cast = [
        {
          type: "entity",
          id: "ent-rival",
          kind: "character",
          name: "Kai",
          descriptor: "a courier in a blue coat"
        }
      ];
      const recastOut = await recastNode.process(context);
      const recastId = String(recastOut.storyboard.id);
      expect(recastId.length).toBeGreaterThan(0);
      expect(recastId).not.toBe(boardId);

      // Second run with reuse_existing=true must find and reuse the same recast board.
      const recastOut2 = await recastNode.process(context);
      expect(String(recastOut2.storyboard.id)).toBe(recastId);

      // 4. Read both boards and the node-created asset back over HTTP from the
      //    real running Fastify server.
      const httpHost = createServerHost(httpClient);

      const remoteOriginal = await httpHost.db.storyboards.get(boardId);
      expect(remoteOriginal).not.toBeNull();
      expect(remoteOriginal!.name).toBe("Harbor Opening");
      expect(remoteOriginal!.document.shots).toHaveLength(1);

      const remoteRecast = await httpHost.db.storyboards.get(recastId);
      expect(remoteRecast).not.toBeNull();
      expect(remoteRecast!.document.templateId).toBe(boardId);
      expect(remoteRecast!.document.shots[0]?.action).toContain("Kai");

      const remoteAssetBytes = await httpHost.storage.assets.read(nodeAsset.id);
      expect(remoteAssetBytes).not.toBeNull();
      expect(Buffer.compare(Buffer.from(remoteAssetBytes!), SAMPLE_PNG)).toBe(0);

      // 5. Verify host.io.files("scratch") writes and materializes a real file
      //    on disk, and cleanupHostScratch() removes the temp directory.
      const scratch = context.host.io.files("scratch");
      await scratch.write("clip-sample.png", SAMPLE_PNG);
      const materialized = await scratch.materialize("clip-sample.png");
      expect(existsSync(materialized)).toBe(true);
      expect(Buffer.compare(readFileSync(materialized), SAMPLE_PNG)).toBe(0);
      await context.cleanupHostScratch();
      expect(existsSync(materialized)).toBe(false);
    } finally {
      await context.cleanupHostScratch();
    }
  }, 45_000);
});
