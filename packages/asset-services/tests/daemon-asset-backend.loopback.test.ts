/**
 * Real `nodetool-daemon` loopback conformance & regression suite for
 * `DaemonAssetBackend` (Spec D7 Phase 3).
 *
 * Run with:
 *   TMPDIR=/private/tmp NODETOOL_DAEMON_PATH=... npm run test:loopback --workspace=@nodetool-ai/asset-services
 *
 * SAFETY: Every test spawns its own isolated `nodetool-daemon` in a fresh
 * `/private/tmp/` directory with `--idle-timeout-ms 300`, closes all clients,
 * waits for the spawned daemon PID and `daemon.json` to exit cleanly, and
 * removes all temporary directories in `afterEach`/`afterAll`.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DaemonCapability,
  DaemonClient,
  LOCAL_USER_ID,
  type ChangeEvent
} from "@nodetool-ai/daemon-client";
import { Asset } from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  projectDirectoryId
} from "@nodetool-ai/protocol";
import {
  InMemoryStorageAdapter,
  assetObjectKey
} from "@nodetool-ai/storage";
import { getAssetAdapter } from "../src/storage.js";
import { thumbnailKey } from "../src/thumbnail.js";
import {
  AssetInUseError,
  AssetUnsupportedError,
  DAEMON_ASSET_BACKEND_CAPABILITIES,
  DaemonAssetBackend,
  assertDaemonAssetCapabilities,
  clearAssetBackendResolver,
  createDaemonAssetBackendConnection,
  setAssetBackendResolver,
  withAssetMediaHooks,
  type AssetDaemonClient,
  type DaemonAssetBackendConnection
} from "../src/backend/index.js";
import {
  CONFORMANCE_JPG,
  CONFORMANCE_PNG,
  describeAssetBackendConformance,
  type AssetBackendConformanceHarness,
  type SavedDocumentReferenceKind
} from "./asset-backend-conformance.js";

vi.mock("../src/storage.js", () => ({ getAssetAdapter: vi.fn() }));

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DAEMON =
  process.env["NODETOOL_DAEMON_PATH"] ||
  [
    join(REPO, "native/daemon/build-release/server/nodetool-daemon"),
    join(REPO, "native/daemon/build/server/nodetool-daemon"),
    join(REPO, "native/daemon/build/nodetool-daemon")
  ].find((candidate) => existsSync(candidate)) ||
  "";

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textEncoder = new TextEncoder();

function tempBaseDir(): string {
  if (process.platform === "darwin" && existsSync("/private/tmp")) {
    return "/private/tmp";
  }
  return tmpdir();
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Wait until the spawned temp daemon finishes idle shutdown and deletes daemon.json. */
async function waitForDaemonExit(dataDir: string, pid: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (
    (existsSync(join(dataDir, "daemon.json")) || isPidAlive(pid)) &&
    Date.now() < deadline
  ) {
    await sleep(30);
  }
  await sleep(50);
}

async function listFilesRecursive(
  dir: string,
  prefix = ""
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".nodetool") {
      continue;
    }
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full, rel)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

interface LoopbackSandbox {
  readonly dataDir: string;
  readonly externalDir: string;
  readonly daemonPid: number;
  readonly conn: DaemonAssetBackendConnection;
  readonly adminClient: DaemonClient;
  readonly projectId: string;
  readonly projectFolder: string;
  readonly projectWorkspaceId: string;
  readonly secondProjectId: string;
  readonly secondProjectFolder: string;
  readonly extraClients: DaemonClient[];
  connectExtra(name: string, want?: string[]): Promise<DaemonClient>;
  cleanup(): Promise<void>;
}

async function createLoopbackSandbox(prefix = "nodetool-asset-loopback-"): Promise<LoopbackSandbox> {
  if (!existsSync(DAEMON)) {
    throw new Error(
      "No nodetool-daemon binary found. Build native/daemon/build-release or set NODETOOL_DAEMON_PATH."
    );
  }
  const dataDir = await mkdtemp(join(tempBaseDir(), prefix));
  const externalDir = await mkdtemp(join(tempBaseDir(), `${prefix}ext-`));
  const projectsParent = join(dataDir, "projects-root");
  await mkdir(projectsParent, { recursive: true });

  const daemonArgs = ["--idle-timeout-ms", "300"];
  const extraClients: DaemonClient[] = [];
  let adminClient: DaemonClient | undefined;
  let conn: DaemonAssetBackendConnection | undefined;

  try {
    adminClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-loopback-admin" },
      daemonPath: DAEMON,
      daemonArgs,
      want: [
        DaemonCapability.rowsRead,
        DaemonCapability.changes,
        DaemonCapability.projectsCreate,
        DaemonCapability.storeGeneric,
        DaemonCapability.sql,
        DaemonCapability.assetsUnified
      ]
    });

    conn = await createDaemonAssetBackendConnection({
      dataDir,
      daemonPath: DAEMON,
      daemonArgs,
      start: false,
      want: [DaemonCapability.sql]
    });

    const createProject = async (name: string): Promise<{
      id: string;
      folder: string;
      workspaceId: string;
    }> => {
      const reply = await adminClient!.call("projects.create", {
        name,
        location: projectsParent
      });
      const proj = reply.payload
        ? (JSON.parse(textDecoder.decode(reply.payload)) as Record<string, unknown>)
        : {};
      const id = String(proj["id"] ?? "");
      const folderObj = isRecord(proj["folder"]) ? proj["folder"] : {};
      const folder = String(folderObj["path"] ?? "");
      const workspaceId = String(proj["workspace_id"] ?? folderObj["id"] ?? "");
      if (!id || !folder) {
        throw new Error(`projects.create(${name}) returned incomplete project`);
      }
      return { id, folder, workspaceId };
    };

    const projA = await createProject("Project A");
    const projB = await createProject("Project B");
    const daemonPid = adminClient.welcome.daemon.pid;

    return {
      dataDir,
      externalDir,
      daemonPid,
      conn,
      adminClient,
      projectId: projA.id,
      projectFolder: projA.folder,
      projectWorkspaceId: projA.workspaceId,
      secondProjectId: projB.id,
      secondProjectFolder: projB.folder,
      extraClients,
      async connectExtra(name: string, want: string[] = [DaemonCapability.rowsRead, DaemonCapability.changes]): Promise<DaemonClient> {
        const extra = await DaemonClient.connect({
          dataDir,
          identity: { kind: "trusted", name },
          daemonPath: DAEMON,
          start: false,
          want
        });
        extraClients.push(extra);
        return extra;
      },
      async cleanup(): Promise<void> {
        await Promise.all([
          ...extraClients.map((c) => c.close().catch(() => undefined)),
          conn!.close().catch(() => undefined),
          adminClient!.close().catch(() => undefined)
        ]);
        await waitForDaemonExit(dataDir, daemonPid);
        await rm(dataDir, { recursive: true, force: true });
        await rm(externalDir, { recursive: true, force: true });
      }
    };
  } catch (error) {
    await Promise.all([
      ...extraClients.map((c) => c.close().catch(() => undefined)),
      conn?.close().catch(() => undefined),
      adminClient?.close().catch(() => undefined)
    ]);
    const pid = adminClient?.welcome.daemon.pid ?? 0;
    await waitForDaemonExit(dataDir, pid);
    await rm(dataDir, { recursive: true, force: true });
    await rm(externalDir, { recursive: true, force: true });
    throw error;
  }
}

async function createDaemonConformanceHarness(): Promise<AssetBackendConformanceHarness> {
  const sandbox = await createLoopbackSandbox("nodetool-daemon-conf-");
  const folderFor = (projectId: string): string =>
    projectId === sandbox.secondProjectId
      ? sandbox.secondProjectFolder
      : sandbox.projectFolder;

  return {
    backend: sandbox.conn.backend,
    userId: LOCAL_USER_ID,
    otherUserId: "user-other",
    projectId: sandbox.projectId,
    secondProjectId: sandbox.secondProjectId,
    isLocal: true,

    async listProjectFiles(projectId = sandbox.projectId): Promise<string[]> {
      return listFilesRecursive(folderFor(projectId));
    },

    async writeProjectFile(
      projectId: string,
      path: string,
      bytes: Uint8Array
    ): Promise<void> {
      const target = join(folderFor(projectId), ...path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    },

    async deleteProjectFile(projectId: string, path: string): Promise<void> {
      const target = join(folderFor(projectId), ...path.split("/"));
      await rm(target, { force: true });
    },

    async seedSavedDocumentReference(args: {
      kind: SavedDocumentReferenceKind;
      id: string;
      name: string;
      userId?: string;
      projectId?: string;
      assetId: string;
    }): Promise<void> {
      const owner = args.userId ?? LOCAL_USER_ID;
      const project = args.projectId ?? sandbox.projectId;
      const now = new Date().toISOString();
      switch (args.kind) {
        case "storyboard":
          await sandbox.adminClient.sqlExec(
            `INSERT INTO storyboards (id, user_id, project_id, name, document, revision, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
            [
              args.id,
              owner,
              project,
              args.name,
              JSON.stringify({
                shots: [{ keyframe: { uri: `asset://${args.assetId}.png` } }]
              }),
              now,
              now
            ]
          );
          break;
        case "timeline":
          await sandbox.adminClient.sqlExec(
            `INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, revision, schema_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, 30, 1920, 1080, 0, ?, 0, 1, ?, ?)`,
            [
              args.id,
              owner,
              project,
              args.name,
              JSON.stringify({
                tracks: [],
                clips: [{ id: "clip-1", asset_id: args.assetId }],
                markers: []
              }),
              now,
              now
            ]
          );
          break;
        case "sketch_thumbnail":
          await sandbox.adminClient.sqlExec(
            `INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, thumbnail_asset_id, revision, created_at, updated_at)
             VALUES (?, ?, ?, ?, 64, 64, '#ffffff', ?, ?, 0, ?, ?)`,
            [
              args.id,
              owner,
              project,
              args.name,
              JSON.stringify({
                sketch: { width: 64, height: 64, layers: [] },
                layerBindings: []
              }),
              args.assetId,
              now,
              now
            ]
          );
          break;
        case "workflow":
          await sandbox.adminClient.sqlExec(
            `INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, access, schema_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'private', 1, ?, ?)`,
            [
              args.id,
              owner,
              project,
              args.name,
              JSON.stringify({
                nodes: [{ id: "n1", data: { image: { asset_id: args.assetId } } }],
                edges: []
              }),
              now,
              now
            ]
          );
          break;
        case "script":
          await sandbox.adminClient.sqlExec(
            `INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              args.id,
              owner,
              project,
              args.name,
              JSON.stringify({ lines: [{ audio_asset_id: args.assetId }] }),
              now,
              now
            ]
          );
          break;
      }
    },

    async removeSavedDocumentReference(args: {
      kind: SavedDocumentReferenceKind;
      id: string;
    }): Promise<void> {
      const tableByKind: Record<SavedDocumentReferenceKind, string> = {
        storyboard: "storyboards",
        timeline: "timeline_sequences",
        sketch_thumbnail: "image_documents",
        workflow: "nodetool_workflows",
        script: "scripts"
      };
      await sandbox.adminClient.sqlExec(
        `DELETE FROM ${tableByKind[args.kind]} WHERE id = ?`,
        [args.id]
      );
    },

    async seedSystemEntity(args: {
      id: string;
      name: string;
      userId?: string;
      projectId?: string;
    }): Promise<Asset> {
      const owner = args.userId ?? LOCAL_USER_ID;
      const project = args.projectId ?? sandbox.projectId;
      const now = new Date().toISOString();
      const metadata = {
        [ENTITY_METADATA_KEY]: {
          kind: "style",
          system: true,
          descriptor: "shipped preset"
        }
      };
      await sandbox.adminClient.sqlExec(
        `INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, favorite, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'image/png', ?, 0, ?, ?)`,
        [args.id, owner, project, owner, args.name, JSON.stringify(metadata), now, now]
      );
      return new Asset({
        id: args.id,
        user_id: owner,
        project_id: project,
        parent_id: owner,
        name: args.name,
        content_type: "image/png",
        metadata,
        favorite: false,
        created_at: now,
        updated_at: now
      });
    },

    async createExternalTempFile(
      fileName: string,
      bytes: Uint8Array
    ): Promise<string> {
      const target = join(sandbox.externalDir, fileName);
      await writeFile(target, bytes);
      return target;
    },

    async cleanup(): Promise<void> {
      await sandbox.cleanup();
    }
  };
}

// ── 1. Full shared AssetBackend conformance suite on real nodetool-daemon ───

describeAssetBackendConformance(
  "DaemonAssetBackend (loopback)",
  createDaemonConformanceHarness
);

// ── 2. Phase 3 Daemon-Specific Regression Suites ────────────────────────────

describe("DaemonAssetBackend loopback regressions", () => {
  it("(a) guards assets held only in document_undo_entries with undo_history_only and prunes contiguously on clearUndoReferences", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-undo-guard-");
    try {
      const backend = sandbox.conn.backend;
      const asset = await backend.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "undo-guarded-shot",
        contentType: "image/png",
        source: { kind: "bytes", bytes: CONFORMANCE_PNG }
      });

      const now = new Date().toISOString();
      const timelineId = "tl-undo-guard-loopback-1";
      await sandbox.adminClient.sqlExec(
        `INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, revision, schema_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, 30, 1920, 1080, 0, ?, 5, 1, ?, ?)`,
        [
          timelineId,
          LOCAL_USER_ID,
          sandbox.projectId,
          "Loopback Undo Cut",
          JSON.stringify({ tracks: [], clips: [], markers: [] }),
          now,
          now
        ]
      );

      const cleanPayload = JSON.stringify({ note: "clean" });
      const refPayload = JSON.stringify({
        clips: [{ currentAssetId: asset.id }]
      });
      const insertUndo = async (
        rowId: string,
        seq: number,
        state: "applied" | "undone",
        fwd: string,
        inv: string
      ): Promise<void> => {
        await sandbox.adminClient.sqlExec(
          `INSERT INTO document_undo_entries
           (id, kind, document_id, user_id, actor_user_id, seq, state, base_revision, result_revision, payload_format, forward_payload, inverse_payload, payload_bytes, created_at)
           VALUES (?, 'timeline', ?, ?, ?, ?, ?, ?, ?, 'delta', ?, ?, 32, ?)`,
          [
            rowId,
            timelineId,
            LOCAL_USER_ID,
            LOCAL_USER_ID,
            seq,
            state,
            seq - 1,
            seq,
            fwd,
            inv,
            now
          ]
        );
      };

      // Applied prefix: seq 1 (clean), seq 2 (refs asset), seq 3 (clean survives).
      // Undone suffix: seq 4 (clean survives), seq 5 (refs asset), seq 6 (clean pruned with suffix).
      await insertUndo("u-1", 1, "applied", cleanPayload, cleanPayload);
      await insertUndo("u-2", 2, "applied", cleanPayload, refPayload);
      await insertUndo("u-3", 3, "applied", cleanPayload, cleanPayload);
      await insertUndo("u-4", 4, "undone", cleanPayload, cleanPayload);
      await insertUndo("u-5", 5, "undone", refPayload, cleanPayload);
      await insertUndo("u-6", 6, "undone", cleanPayload, cleanPayload);

      let caught: unknown;
      try {
        await backend.delete({ userId: LOCAL_USER_ID, id: asset.id });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AssetInUseError);
      if (!(caught instanceof AssetInUseError)) {
        throw new Error("Expected AssetInUseError");
      }
      expect(caught.reason).toBe("undo_history_only");
      expect(caught.documents).toEqual([
        {
          kind: "timeline",
          id: timelineId,
          name: "Loopback Undo Cut",
          assetIds: [asset.id]
        }
      ]);
      expect(
        await backend.get({ userId: LOCAL_USER_ID, id: asset.id })
      ).not.toBeNull();

      // Deleting with clearUndoReferences: true prunes applied <= 2 and undone >= 5 contiguously.
      const deleted = await backend.delete({
        userId: LOCAL_USER_ID,
        id: asset.id,
        clearUndoReferences: true
      });
      expect(deleted.deleted_asset_ids).toEqual([asset.id]);
      expect(
        await backend.get({ userId: LOCAL_USER_ID, id: asset.id })
      ).toBeNull();

      const remaining = await sandbox.adminClient.sqlQuery(
        "SELECT seq, state FROM document_undo_entries WHERE kind = 'timeline' AND document_id = ? ORDER BY seq ASC",
        [timelineId]
      );
      expect(remaining.rows).toEqual([
        [3, "applied"],
        [4, "undone"]
      ]);
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(b) refuses deleting an asset referenced by a games table workspace document", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-game-");
    try {
      const backend = sandbox.conn.backend;
      const sprite = await backend.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "hero-sprite",
        contentType: "image/png",
        source: { kind: "bytes", bytes: CONFORMANCE_PNG }
      });

      const gameDir = join(
        sandbox.projectFolder,
        "games",
        "demo-game",
        "revisions",
        "rev-1"
      );
      await mkdir(gameDir, { recursive: true });
      await writeFile(
        join(gameDir, "game.json"),
        JSON.stringify({
          title: "Demo Game",
          sprites: [{ id: "hero", asset_id: sprite.id }]
        })
      );

      const now = new Date().toISOString();
      await sandbox.adminClient.sqlExec(
        `INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, draft_updated_at, draft_base_revision, draft_version_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '', ?, ?)`,
        [
          "game-ref-1",
          LOCAL_USER_ID,
          sandbox.projectId,
          sandbox.projectWorkspaceId,
          "Demo Game",
          "games/demo-game",
          "rev-1",
          now,
          now
        ]
      );

      await expect(
        backend.delete({ userId: LOCAL_USER_ID, id: sprite.id })
      ).rejects.toBeInstanceOf(AssetInUseError);
      expect(
        await backend.get({ userId: LOCAL_USER_ID, id: sprite.id })
      ).not.toBeNull();

      await sandbox.adminClient.sqlExec("DELETE FROM games WHERE id = ?", [
        "game-ref-1"
      ]);
      const removed = await backend.delete({
        userId: LOCAL_USER_ID,
        id: sprite.id
      });
      expect(removed.deleted_asset_ids).toEqual([sprite.id]);
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(c) enforces Q3 deterministic capability gating when assets.unified.v1 or required capabilities are absent", async () => {
    const makeFakeClient = (caps: string[]): AssetDaemonClient => ({
      welcome: {
        protocol: 2,
        daemon: { version: "0.2.0", pid: 999999, instanceId: "fake" },
        database: "/tmp/fake.sqlite3",
        dataDir: "/tmp/fake",
        session: 1,
        schemaVersion: "1",
        capabilities: caps,
        grants: {},
        limits: {
          maxPayloadBytes: 1024 * 1024,
          maxRequests: 16,
          maxInboundBytes: 1024 * 1024,
          maxOutboundBytes: 1024 * 1024,
          eventQueue: 128
        },
        idleTimeoutMs: 0
      },
      capabilities: new Set(caps),
      async call() {
        throw new Error("should not be called");
      }
    });

    // Missing assets.unified.v1
    const withoutUnified = DAEMON_ASSET_BACKEND_CAPABILITIES.filter(
      (cap) => cap !== DaemonCapability.assetsUnified
    );
    const fakeOldDaemon = makeFakeClient(withoutUnified);
    let caught: unknown;
    try {
      assertDaemonAssetCapabilities(fakeOldDaemon);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AssetUnsupportedError);
    expect((caught as AssetUnsupportedError).details).toEqual({
      missingCapabilities: [DaemonCapability.assetsUnified]
    });
    expect(() => new DaemonAssetBackend(fakeOldDaemon)).toThrow(
      AssetUnsupportedError
    );

    // Real daemon connection rejecting a missing required capability deterministically
    const sandbox = await createLoopbackSandbox("nodetool-daemon-caps-");
    try {
      await expect(
        createDaemonAssetBackendConnection({
          dataDir: sandbox.dataDir,
          daemonPath: DAEMON,
          start: false,
          requireCapabilities: ["assets.nonexistent.v99"]
        })
      ).rejects.toBeInstanceOf(AssetUnsupportedError);
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(d) fans out created/updated/deleted change-feed events to a separate subscriber without self-echo loss", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-feed-");
    try {
      const subscriber = await sandbox.connectExtra("nodetool-server", [
        DaemonCapability.rowsRead,
        DaemonCapability.changes
      ]);
      expect(subscriber.instance).not.toBe(sandbox.conn.client.instance);

      const events: ChangeEvent[] = [];
      const sub = await subscriber.subscribe({
        kinds: ["asset"],
        onEvent(event) {
          events.push(event);
        }
      });

      const waitForEvent = async (
        predicate: (e: ChangeEvent) => boolean,
        label: string
      ): Promise<ChangeEvent> => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const hit = events.find(predicate);
          if (hit) {
            return hit;
          }
          await sleep(20);
        }
        throw new Error(
          `Timed out waiting for change event "${label}". Saw: ${JSON.stringify(events)}`
        );
      };

      try {
        const backend = sandbox.conn.backend;
        const writerInstance = sandbox.conn.client.instance;

        const saved = await backend.save({
          userId: LOCAL_USER_ID,
          projectId: sandbox.projectId,
          name: "feed-item",
          contentType: "image/png",
          source: { kind: "bytes", bytes: CONFORMANCE_PNG }
        });
        const createdEv = await waitForEvent(
          (e) => e.id === saved.id && e.change === "created",
          "save created"
        );
        expect(createdEv.writerInstance).toBe(writerInstance);

        await backend.update({
          userId: LOCAL_USER_ID,
          id: saved.id,
          favorite: true
        });
        const updatedEv = await waitForEvent(
          (e) => e.id === saved.id && e.change === "updated",
          "update updated"
        );
        expect(updatedEv.writerInstance).toBe(writerInstance);

        const folder = await backend.createFolder({
          userId: LOCAL_USER_ID,
          projectId: sandbox.projectId,
          parentId: LOCAL_USER_ID,
          name: "FeedDir"
        });
        await waitForEvent(
          (e) => e.id === folder.id && e.change === "created",
          "createFolder created"
        );

        const copied = await backend.copyToProject({
          userId: LOCAL_USER_ID,
          assetId: saved.id,
          projectId: sandbox.secondProjectId
        });
        await waitForEvent(
          (e) => e.id === copied.asset.id && e.change === "created",
          "copyToProject created"
        );

        await backend.moveToProject({
          userId: LOCAL_USER_ID,
          assetId: saved.id,
          projectId: sandbox.secondProjectId
        });
        await waitForEvent(
          (e) =>
            e.id === saved.id &&
            e.change === "updated" &&
            e.projectId === sandbox.secondProjectId,
          "moveToProject updated"
        );

        await backend.delete({ userId: LOCAL_USER_ID, id: saved.id });
        const deletedEv = await waitForEvent(
          (e) => e.id === saved.id && e.change === "deleted",
          "delete deleted"
        );
        expect(deletedEv.writerInstance).toBe(writerInstance);
      } finally {
        await sub.unsubscribe();
      }
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(e) cleans up staging .part and .json files via assets.discard when a streaming save aborts", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-abort-");
    try {
      const backend = sandbox.conn.backend;
      const stagingDir = join(sandbox.projectFolder, ".nodetool", "staging");
      const controller = new AbortController();
      let sawStagingFilesMidStream = false;

      async function* abortingStream(): AsyncGenerator<Uint8Array> {
        yield Uint8Array.from([1, 2, 3, 4]);
        const midEntries = await readdir(stagingDir).catch(() => []);
        sawStagingFilesMidStream =
          midEntries.some((f) => f.endsWith(".part")) &&
          midEntries.some((f) => f.endsWith(".json"));
        controller.abort(new Error("upload cancelled by user"));
        yield Uint8Array.from([5, 6, 7, 8]);
      }

      await expect(
        backend.save({
          userId: LOCAL_USER_ID,
          projectId: sandbox.projectId,
          name: "aborted-upload",
          contentType: "image/png",
          source: {
            kind: "stream",
            stream: abortingStream(),
            signal: controller.signal
          }
        })
      ).rejects.toThrow(/cancelled|abort/i);

      expect(sawStagingFilesMidStream).toBe(true);
      const afterStaging = await readdir(stagingDir).catch(() => []);
      expect(
        afterStaging.filter((f) => f.endsWith(".part") || f.endsWith(".json"))
      ).toEqual([]);
      expect(await listFilesRecursive(sandbox.projectFolder)).toEqual([]);
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(f) achieves withAssetMediaHooks parity on DaemonAssetBackend (duration probe, real thumbs, onBeforeDelete, onVideoWritten)", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-hooks-");
    try {
      const rawStore = new InMemoryStorageAdapter();
      vi.mocked(getAssetAdapter).mockReturnValue(rawStore);

      const probeDuration = vi.fn(async () => 9.75);
      const cancelThumbnailRepair = vi.fn();
      const onVideoWritten = vi.fn();
      const deleteEvents: string[] = [];

      const spyDelete = vi
        .spyOn(sandbox.conn.backend, "delete")
        .mockImplementation(async (args) => {
          deleteEvents.push(`delete:${args.id}`);
          return DaemonAssetBackend.prototype.delete.call(
            sandbox.conn.backend,
            args
          );
        });

      const wrapped = withAssetMediaHooks(sandbox.conn.backend, {
        probeDuration,
        cancelThumbnailRepair,
        onVideoWritten,
        onBeforeDelete: (assetIds) => {
          deleteEvents.push(`before:${[...assetIds].sort().join(",")}`);
        }
      });

      // 1. Real _thumb.jpg created on image save and removed when replaced with SVG
      const img = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "thumb-pic",
        contentType: "image/png",
        source: { kind: "bytes", bytes: CONFORMANCE_PNG }
      });
      const imgThumbUri = rawStore.uriForKey(
        assetObjectKey(LOCAL_USER_ID, thumbnailKey(img.id))
      );
      expect(await rawStore.exists(imgThumbUri)).toBe(true);
      expect(cancelThumbnailRepair).toHaveBeenCalledWith(img.id);

      await wrapped.update({
        userId: LOCAL_USER_ID,
        id: img.id,
        contentType: "image/svg+xml",
        source: {
          kind: "bytes",
          bytes: textEncoder.encode("<svg></svg>")
        }
      });
      expect(await rawStore.exists(imgThumbUri)).toBe(false);

      // 2. Duration probe + onVideoWritten on video save, update(source), createExternal, relink
      const videoBytes = Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]);
      const video = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "clip",
        contentType: "video/mp4",
        source: { kind: "bytes", bytes: videoBytes }
      });
      expect(probeDuration).toHaveBeenCalledTimes(1);
      expect(video.duration).toBe(9.75);
      expect(onVideoWritten).toHaveBeenCalledTimes(1);

      probeDuration.mockResolvedValueOnce(14.5);
      const replacedVideo = await wrapped.update({
        userId: LOCAL_USER_ID,
        id: video.id,
        source: { kind: "bytes", bytes: Uint8Array.from([9, 8, 7, 6]) }
      });
      expect(probeDuration).toHaveBeenCalledTimes(2);
      expect(replacedVideo.duration).toBe(14.5);
      expect(onVideoWritten).toHaveBeenCalledTimes(2);

      const ext1 = join(sandbox.externalDir, "raw-a.mp4");
      const ext2 = join(sandbox.externalDir, "raw-b.mp4");
      await writeFile(ext1, videoBytes);
      await writeFile(ext2, Uint8Array.from([1, 2, 3, 4, 5, 6]));

      probeDuration.mockResolvedValueOnce(20.0);
      const ext = await wrapped.createExternal({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        path: ext1
      });
      expect(probeDuration).toHaveBeenCalledTimes(3);
      expect(ext.duration).toBe(20.0);
      expect(onVideoWritten).toHaveBeenCalledTimes(3);

      probeDuration.mockResolvedValueOnce(31.25);
      const relinked = await wrapped.relink({
        userId: LOCAL_USER_ID,
        id: ext.id,
        path: ext2
      });
      expect(probeDuration).toHaveBeenCalledTimes(4);
      expect(relinked.duration).toBe(31.25);
      expect(onVideoWritten).toHaveBeenCalledTimes(4);

      // 3. Streamed timed media + idempotent replay short-circuit
      const stableId = "777777778888888899999999aaaaaaaa";
      async function* videoStream(): AsyncGenerator<Uint8Array> {
        yield Uint8Array.from([0, 0, 0, 12]);
        yield Uint8Array.from([102, 116, 121, 112]);
      }
      probeDuration.mockResolvedValueOnce(5.5);
      const streamed = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        id: stableId,
        name: "streamed-clip",
        contentType: "video/mp4",
        source: { kind: "stream", stream: videoStream() }
      });
      expect(streamed.id).toBe(stableId);
      expect(streamed.duration).toBe(5.5);
      expect(probeDuration).toHaveBeenCalledTimes(5);
      expect(onVideoWritten).toHaveBeenCalledTimes(5);

      const replayed = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        id: stableId,
        name: "streamed-clip",
        contentType: "video/mp4",
        source: { kind: "stream", stream: videoStream() }
      });
      expect(replayed.id).toBe(stableId);
      expect(probeDuration).toHaveBeenCalledTimes(5);
      expect(onVideoWritten).toHaveBeenCalledTimes(5);

      // 4. onBeforeDelete ordering (including directory descendants)
      const child1 = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "b1",
        contentType: "image/png",
        directory: "HookDir",
        source: { kind: "bytes", bytes: CONFORMANCE_PNG }
      });
      const child2 = await wrapped.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "b2",
        contentType: "image/png",
        directory: "HookDir/Sub",
        source: { kind: "bytes", bytes: CONFORMANCE_JPG }
      });
      const dirId = projectDirectoryId(sandbox.projectId, "HookDir");
      deleteEvents.length = 0;
      await wrapped.delete({ userId: LOCAL_USER_ID, id: dirId });
      expect(deleteEvents).toEqual([
        `before:${[child1.id, child2.id].sort().join(",")}`,
        `delete:${dirId}`
      ]);
      spyDelete.mockRestore();
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(g) supports row-only save({ source: null }) and combined update({ source, ...metadata })", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-combo-");
    try {
      const backend = sandbox.conn.backend;

      // Row-only metadata asset via store.generic.v1
      const rowOnly = await backend.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "virtual-placeholder",
        contentType: "application/octet-stream",
        source: null,
        metadata: { kind: "placeholder" },
        provenance: { workflow_id: "wf-meta" }
      });
      expect(rowOnly.workspace_path).toBeNull();
      expect(rowOnly.size).toBeNull();
      expect(rowOnly.workflow_id).toBe("wf-meta");

      const sized = await backend.update({
        userId: LOCAL_USER_ID,
        id: rowOnly.id,
        size: 4096
      });
      expect(sized.size).toBe(4096);

      // Combined metadata + byte + contentType update in one call
      const fileAsset = await backend.save({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        name: "initial",
        contentType: "image/png",
        source: { kind: "bytes", bytes: CONFORMANCE_PNG }
      });
      const combined = await backend.update({
        userId: LOCAL_USER_ID,
        id: fileAsset.id,
        name: "renamed-combo",
        favorite: true,
        tags: ["Combo", "TEST"],
        timelineId: "tl-combo",
        sketchDocumentId: "sk-combo",
        metadata: { note: "updated-together" },
        contentType: "image/jpeg",
        source: { kind: "bytes", bytes: CONFORMANCE_JPG },
        duration: 2.5
      });
      expect(combined.name).toBe("renamed-combo");
      expect(combined.favorite).toBe(true);
      expect(combined.timeline_id).toBe("tl-combo");
      expect(combined.sketch_document_id).toBe("sk-combo");
      expect(combined.content_type).toBe("image/jpeg");
      expect(combined.workspace_path).toBe("Generated/renamed-combo.jpg");
      expect(combined.size).toBe(CONFORMANCE_JPG.byteLength);
      expect(combined.duration).toBe(2.5);
      expect(combined.metadata).toMatchObject({
        note: "updated-together",
        tags: ["combo", "test"]
      });
      const readBack = await backend.readBytes({
        userId: LOCAL_USER_ID,
        id: combined.id
      });
      expect(readBack?.bytes).toEqual(CONFORMANCE_JPG);
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(h) reconciles project folders via DaemonAssetBackend.rescan({ reconcile: true }) and runs withAssetMediaHooks derivations", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-reconcile-");
    try {
      const rawStore = new InMemoryStorageAdapter();
      vi.mocked(getAssetAdapter).mockReturnValue(rawStore);

      const probeDuration = vi.fn(async () => 11.25);
      const cancelThumbnailRepair = vi.fn();
      const onVideoWritten = vi.fn();

      const wrapped = withAssetMediaHooks(sandbox.conn.backend, {
        probeDuration,
        cancelThumbnailRepair,
        onVideoWritten
      });

      // Drop new media files, a hidden file, a non-media file, and a nested foreign project folder.
      const mediaDir = join(sandbox.projectFolder, "Dropped");
      const nestedForeignDir = join(sandbox.projectFolder, "ForeignProj");
      await mkdir(mediaDir, { recursive: true });
      await mkdir(join(nestedForeignDir, ".nodetool"), { recursive: true });
      await writeFile(join(mediaDir, "hero.png"), CONFORMANCE_PNG);
      await writeFile(
        join(mediaDir, "clip.mp4"),
        Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])
      );
      await writeFile(join(sandbox.projectFolder, ".hidden.png"), CONFORMANCE_PNG);
      await writeFile(join(sandbox.projectFolder, "readme.txt"), "ignore-non-media");
      await writeFile(join(nestedForeignDir, "foreign.png"), CONFORMANCE_PNG);

      // 1. Discover new media + run duration probe, thumbnail creation, and onVideoWritten hook.
      const discovered = await wrapped.rescan({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        reconcile: true
      });
      expect(discovered.created).toBe(2);
      expect(discovered.createdAssetIds).toHaveLength(2);
      expect(discovered.moved).toBe(0);
      expect(discovered.offline).toBe(0);

      const discoveredAssets = await wrapped.getMany({
        userId: LOCAL_USER_ID,
        ids: discovered.createdAssetIds ?? []
      });
      const hero = discoveredAssets.find((a) => a.workspace_path === "Dropped/hero.png");
      const clip = discoveredAssets.find((a) => a.workspace_path === "Dropped/clip.mp4");
      expect(hero).toBeDefined();
      expect(clip).toBeDefined();
      expect(clip!.duration).toBe(11.25);
      expect(probeDuration).toHaveBeenCalledTimes(1);
      expect(onVideoWritten).toHaveBeenCalledTimes(1);
      expect(onVideoWritten).toHaveBeenCalledWith(expect.objectContaining({ id: clip!.id }));

      const heroThumbUri = rawStore.uriForKey(
        assetObjectKey(LOCAL_USER_ID, thumbnailKey(hero!.id))
      );
      expect(await rawStore.exists(heroThumbUri)).toBe(true);

      // 2. Modify hero.png in place -> updated + thumbnail refreshed.
      await writeFile(join(mediaDir, "hero.png"), CONFORMANCE_JPG);
      const modified = await wrapped.rescan({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        reconcile: true
      });
      expect(modified.updated).toBe(1);
      expect(modified.updatedAssetIds).toEqual([hero!.id]);
      expect(cancelThumbnailRepair).toHaveBeenCalledWith(hero!.id);

      // 3. Move/rename hero.png -> Moved/hero-v2.png preserving asset ID.
      const movedDir = join(sandbox.projectFolder, "Moved");
      await mkdir(movedDir, { recursive: true });
      await rename(join(mediaDir, "hero.png"), join(movedDir, "hero-v2.png"));
      const moved = await wrapped.rescan({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        reconcile: true
      });
      expect(moved.moved).toBe(1);
      expect(moved.movedAssetIds).toEqual([hero!.id]);
      const heroAfterMove = await wrapped.get({
        userId: LOCAL_USER_ID,
        id: hero!.id
      });
      expect(heroAfterMove?.workspace_path).toBe("Moved/hero-v2.png");
      expect(heroAfterMove?.name).toBe("hero-v2.png");

      // 4. Missing file -> workspace_offline: true (row preserved), then return online.
      const clipBackup = join(sandbox.externalDir, "clip-backup.mp4");
      await rename(join(mediaDir, "clip.mp4"), clipBackup);
      const wentOffline = await wrapped.rescan({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        reconcile: true
      });
      expect(wentOffline.offline).toBe(1);
      expect(wentOffline.offlineAssetIds).toEqual([clip!.id]);
      expect(wentOffline.pruned).toBe(0);
      const offlineRow = await wrapped.get({
        userId: LOCAL_USER_ID,
        id: clip!.id
      });
      expect(offlineRow?.metadata?.["workspace_offline"]).toBe(true);

      await rename(clipBackup, join(mediaDir, "clip.mp4"));
      const cameOnline = await wrapped.rescan({
        userId: LOCAL_USER_ID,
        projectId: sandbox.projectId,
        reconcile: true
      });
      expect(cameOnline.online).toBe(1);
      expect(cameOnline.updatedAssetIds).toContain(clip!.id);
      const onlineRow = await wrapped.get({
        userId: LOCAL_USER_ID,
        id: clip!.id
      });
      expect(onlineRow?.metadata?.["workspace_offline"]).toBeUndefined();
    } finally {
      await sandbox.cleanup();
    }
  });

  it("(i) delegates reconcileProjectIndex and reconcileInBackground directly to DaemonAssetBackend in daemon mode without direct Node writes", async () => {
    const sandbox = await createLoopbackSandbox("nodetool-daemon-projindex-");
    try {
      const rawStore = new InMemoryStorageAdapter();
      vi.mocked(getAssetAdapter).mockReturnValue(rawStore);

      const probeDuration = vi.fn(async () => 4.5);
      const onVideoWritten = vi.fn();
      const wrapped = withAssetMediaHooks(sandbox.conn.backend, {
        probeDuration,
        onVideoWritten
      });
      const rescanSpy = vi.spyOn(wrapped, "rescan");

      setAssetBackendResolver((uid) =>
        uid === LOCAL_USER_ID ? wrapped : sandbox.conn.backend
      );
      try {
        const { reconcileProjectIndex, reconcileInBackground } = await import(
          "../../project-services/src/project-index.js"
        );

        await writeFile(
          join(sandbox.projectFolder, "external-drop.png"),
          CONFORMANCE_PNG
        );
        await writeFile(
          join(sandbox.projectFolder, "external-video.mp4"),
          Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112])
        );

        const report = await reconcileProjectIndex(
          sandbox.projectId,
          LOCAL_USER_ID
        );
        expect(rescanSpy).toHaveBeenCalledWith({
          userId: LOCAL_USER_ID,
          projectId: sandbox.projectId,
          reconcile: true
        });
        expect(report.projectId).toBe(sandbox.projectId);
        expect(report.created).toHaveLength(2);
        expect(report.offline).toEqual([]);

        const createdAssets = await wrapped.getMany({
          userId: LOCAL_USER_ID,
          ids: report.created
        });
        const pngAsset = createdAssets.find(
          (a) => a.workspace_path === "external-drop.png"
        );
        const mp4Asset = createdAssets.find(
          (a) => a.workspace_path === "external-video.mp4"
        );
        expect(pngAsset).toBeDefined();
        expect(mp4Asset).toBeDefined();
        expect(mp4Asset!.duration).toBe(4.5);
        expect(onVideoWritten).toHaveBeenCalledTimes(1);
        expect(
          await rawStore.exists(
            rawStore.uriForKey(
              assetObjectKey(LOCAL_USER_ID, thumbnailKey(pngAsset!.id))
            )
          )
        ).toBe(true);

        // Background reconcile must also delegate to daemon without writing `.nodetool/assets.json` from Node.
        const bgReport = await reconcileInBackground(
          sandbox.projectId,
          LOCAL_USER_ID
        );
        expect(bgReport.created).toEqual([]);
        expect(
          existsSync(join(sandbox.projectFolder, ".nodetool", "assets.json"))
        ).toBe(false);
      } finally {
        clearAssetBackendResolver();
      }
    } finally {
      await sandbox.cleanup();
    }
  });
});
