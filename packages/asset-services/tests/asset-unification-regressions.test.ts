/**
 * Targeted regression tests for ASTRA-ASSET-TS-1..32 and ASTRA-ASSET-CPP-25
 * across `WorkspaceAssetBackend`, `DaemonAssetBackend`, `DaemonTextDocuments`,
 * `withAssetMediaHooks`, `safe-staging`, `asset-references`, `local-sqlite-lock`,
 * and `backendTextDocumentModelInterfaces`.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DaemonError,
  LOCAL_USER_ID,
  type CallOptions,
  type CallResult,
  type Welcome
} from "@nodetool-ai/daemon-client";
import {
  Asset,
  ModelObserver,
  Project,
  closeDb,
  executeRawQuery,
  games,
  getPortableDb,
  initTestDb
} from "@nodetool-ai/models";
import {
  createLocalWorkspace,
  createWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution,
  type Workspace
} from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { setGameWorkspaceResolver } from "../src/asset-references.js";
import { ProjectAssetStorageAdapter } from "../src/project-asset-storage.js";
import {
  isLocalSqliteLockEnabled,
  setLocalSqliteLockDirectory,
  setLocalSqliteLockLocality
} from "../src/local-sqlite-lock.js";
import { getAssetAdapter } from "../src/storage.js";
import {
  KEPT_AUTOSAVE_VERSIONS,
  writeTextDocument
} from "../src/text-documents.js";
import {
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetPayloadTooLargeError,
  AssetUnavailableError,
  AssetUnsupportedError,
  AssetValidationError,
  DAEMON_ASSET_BACKEND_CAPABILITIES,
  DaemonAssetBackend,
  WorkspaceAssetBackend,
  assertStrictAssetId,
  backendTextDocumentModelInterfaces,
  clearAssetBackendResolver,
  createDaemonAssetBackendConnection,
  openSafeStagingFileForWrite,
  readConfinedRegularFile,
  withAssetMediaHooks,
  writeBytesToSafeStagingFile,
  type AssetBackend,
  type AssetDaemonClient
} from "../src/backend/index.js";

vi.mock("../src/storage.js", () => ({ getAssetAdapter: vi.fn() }));

const USER_A = "1";
const USER_B = "user-tenant-b";
const PROJECT_A = "proj-regress-a";
const PROJECT_B = "proj-regress-b";

function makeWelcome(overrides: Partial<Welcome> = {}): Welcome {
  return {
    protocol: 1,
    daemonVersion: "1.0.0",
    database: "/tmp/test.sqlite3",
    owner: LOCAL_USER_ID,
    role: "trusted",
    capabilities: [...DAEMON_ASSET_BACKEND_CAPABILITIES],
    seq: 1,
    pid: 99999,
    ...overrides
  };
}

function makeFakeDaemonClient(
  handler: (
    method: string,
    params?: Record<string, unknown>,
    payload?: Uint8Array,
    options?: CallOptions
  ) => Promise<CallResult> | CallResult,
  options: {
    welcome?: Welcome;
    capabilities?: Iterable<string>;
  } = {}
): AssetDaemonClient & {
  welcomeRef: Welcome;
  calls: Array<{
    method: string;
    params?: Record<string, unknown>;
    payload?: Uint8Array;
    options?: CallOptions;
  }>;
} {
  const welcomeRef = options.welcome ?? makeWelcome();
  const caps = new Set(
    options.capabilities ?? welcomeRef.capabilities ?? DAEMON_ASSET_BACKEND_CAPABILITIES
  );
  const calls: Array<{
    method: string;
    params?: Record<string, unknown>;
    payload?: Uint8Array;
    options?: CallOptions;
  }> = [];

  return {
    welcomeRef,
    calls,
    get welcome() {
      return this.welcomeRef;
    },
    capabilities: caps,
    async call(method, params, payload, callOptions) {
      calls.push({ method, params, payload, options: callOptions });
      return handler(method, params, payload, callOptions);
    }
  };
}

describe("ASTRA-ASSET-TS regressions", () => {
  let rootDir: string;
  let workspaces: Map<string, Workspace>;
  let rawStore: InMemoryStorageAdapter;
  let assetStore: ProjectAssetStorageAdapter;

  beforeEach(async () => {
    await closeDb().catch(() => undefined);
    initTestDb();
    rootDir = await mkdtemp(join(tmpdir(), "nodetool-ts-regressions-"));
    workspaces = new Map();
    rawStore = new InMemoryStorageAdapter();
    assetStore = new ProjectAssetStorageAdapter(rawStore);
    vi.mocked(getAssetAdapter).mockReturnValue(assetStore);

    await Project.create({ id: PROJECT_A, user_id: USER_A, name: "Project A" });
    await Project.create({ id: PROJECT_B, user_id: USER_B, name: "Project B" });

    setProjectFolderResolver(
      async (projectId, userId): Promise<ProjectFolderResolution> => {
        const id =
          !projectId || projectId === "default" ? `personal:${userId}` : projectId;
        if (id === PROJECT_A && userId !== USER_A) {
          return { ok: false, projectId: id, reason: "Project not found" };
        }
        if (id === PROJECT_B && userId !== USER_B) {
          return { ok: false, projectId: id, reason: "Project not found" };
        }
        let ws = workspaces.get(`${userId}:${id}`);
        if (!ws) {
          ws = createLocalWorkspace(join(rootDir, userId, id));
          workspaces.set(`${userId}:${id}`, ws);
        }
        return { ok: true, projectId: id, workspace: ws };
      }
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    setLocalSqliteLockDirectory(undefined);
    setLocalSqliteLockLocality(undefined);
    ModelObserver.clear();
    setProjectFolderResolver(null);
    clearAssetBackendResolver();
    await closeDb().catch(() => undefined);
    await rm(rootDir, { recursive: true, force: true });
  });

  it("TS-1: stable-ID creation rejects cross-tenant ID collision for both row-only and file-backed assets", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const rowId = "11111111111111111111111111111111";
    const fileId = "22222222222222222222222222222222";

    await backend.save({
      id: rowId,
      userId: USER_A,
      projectId: PROJECT_A,
      name: "secret-row.json",
      contentType: "application/json"
    });
    await backend.save({
      id: fileId,
      userId: USER_A,
      projectId: PROJECT_A,
      name: "secret-file.txt",
      contentType: "text/plain",
      directory: "Imported",
      source: { kind: "bytes", bytes: new TextEncoder().encode("tenant-a-secret") }
    });

    await expect(
      backend.save({
        id: rowId,
        userId: USER_B,
        projectId: PROJECT_B,
        name: "hijacked-row.json",
        contentType: "application/json"
      })
    ).rejects.toBeInstanceOf(AssetConflictError);

    await expect(
      backend.save({
        id: fileId,
        userId: USER_B,
        projectId: PROJECT_B,
        name: "hijacked-file.txt",
        contentType: "text/plain",
        directory: "Imported",
        source: { kind: "bytes", bytes: new TextEncoder().encode("tenant-b-data") }
      })
    ).rejects.toBeInstanceOf(AssetConflictError);

    const preservedRow = await Asset.find(USER_A, rowId);
    expect(preservedRow?.name).toBe("secret-row.json");
    expect(await Asset.find(USER_B, rowId)).toBeNull();

    const preservedFile = await Asset.find(USER_A, fileId);
    expect(preservedFile?.name).toBe("secret-file.txt");
    expect(await Asset.find(USER_B, fileId)).toBeNull();
    const bytesA = await backend.readBytes({ userId: USER_A, id: fileId });
    expect(new TextDecoder().decode(bytesA?.bytes)).toBe("tenant-a-secret");
  });

  it("TS-2 & TS-3: default WorkspaceAssetBackend denies external paths and media hooks never probe before backend authorization", async () => {
    const extFile = join(rootDir, "outside.mp4");
    await writeFile(extFile, new Uint8Array([0, 1, 2, 3]));

    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const probeDuration = vi.fn(async () => 42);
    const hooked = withAssetMediaHooks(backend, { probeDuration });

    await expect(
      hooked.createExternal({
        userId: USER_A,
        projectId: PROJECT_A,
        path: extFile,
        contentType: "video/mp4"
      })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);
    expect(probeDuration).not.toHaveBeenCalled();

    const existing = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "clip.mp4",
      contentType: "video/mp4",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array([4, 5, 6]) }
    });
    await expect(
      hooked.relink({
        userId: USER_A,
        id: existing.id,
        path: extFile
      })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);
    expect(probeDuration).not.toHaveBeenCalled();

    await expect(
      backend.collectLinked({ userId: USER_A, projectId: PROJECT_A })
    ).rejects.toBeInstanceOf(AssetUnsupportedError);
  });

  it("TS-4: local SQLite lock gate stays disabled for non-owner users and multi-tenant configurations", () => {
    setLocalSqliteLockDirectory(undefined);
    setLocalSqliteLockLocality(false);
    expect(isLocalSqliteLockEnabled(USER_A)).toBe(false);
    expect(isLocalSqliteLockEnabled(USER_B)).toBe(false);

    setLocalSqliteLockLocality(true);
    expect(isLocalSqliteLockEnabled(USER_B)).toBe(false);

    setLocalSqliteLockLocality(undefined);
    vi.stubEnv("ENFORCE_AUTH", "true");
    expect(isLocalSqliteLockEnabled(USER_A)).toBe(false);
  });

  it("TS-5: DaemonAssetBackend rejects non-owner userId, non-owner daemon welcome, and foreign row user_id", async () => {
    const validClient = makeFakeDaemonClient(() => ({ result: {} }));
    expect(
      () => new DaemonAssetBackend(validClient, { ownerUserId: "user-2" })
    ).toThrow(AssetForbiddenError);

    await expect(
      createDaemonAssetBackendConnection({
        ownerUserId: "user-2",
        database: join(rootDir, "db.sqlite3"),
        start: false
      })
    ).rejects.toBeInstanceOf(AssetForbiddenError);

    const foreignWelcomeClient = makeFakeDaemonClient(() => ({ result: {} }), {
      welcome: makeWelcome({ owner: "2" })
    });
    expect(() => new DaemonAssetBackend(foreignWelcomeClient)).toThrow(
      AssetForbiddenError
    );

    const mismatchedRowClient = makeFakeDaemonClient((method) => {
      if (method === "rows.get") {
        return {
          result: {
            id: "33333333333333333333333333333333",
            user_id: "user-999",
            project_id: PROJECT_A,
            parent_id: "user-999",
            name: "foreign.txt",
            content_type: "text/plain",
            size: 1
          }
        };
      }
      return { result: {} };
    });
    const daemonBackend = new DaemonAssetBackend(mismatchedRowClient);
    await expect(
      daemonBackend.get({
        userId: LOCAL_USER_ID,
        id: "33333333333333333333333333333333"
      })
    ).rejects.toBeInstanceOf(AssetForbiddenError);
  });

  it("TS-6: WorkspaceAssetBackend.delete protects assets referenced by saved games (revision + undo draft)", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const revAsset = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "sprite.png",
      contentType: "image/png",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array([137, 80, 78, 71]) }
    });
    const undoAsset = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "undo-sprite.png",
      contentType: "image/png",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array([137, 80, 78, 71]) }
    });

    const projectDir = join(rootDir, USER_A, PROJECT_A);
    await mkdir(join(projectDir, "games/hero/revisions/rev-1"), { recursive: true });
    await mkdir(join(projectDir, "games/hero/drafts"), { recursive: true });
    await writeFile(
      join(projectDir, "games/hero/revisions/rev-1/game.json"),
      JSON.stringify({ entities: [{ texture: `asset://${revAsset.id}.png` }] })
    );
    await writeFile(
      join(projectDir, "games/hero/drafts/undo-digest-1.json"),
      JSON.stringify({ entities: [{ texture: `asset://${undoAsset.id}.png` }] })
    );

    const db = getPortableDb();
    const now = "2026-04-01T00:00:00.000Z";
    await db.insert(games).values({
      id: "game-1",
      user_id: USER_A,
      project_id: PROJECT_A,
      workspace_id: "",
      name: "Hero Adventure",
      source_root: "games/hero",
      current_revision: "rev-1",
      draft_updated_at: now,
      draft_base_revision: "rev-1",
      draft_version_id: "",
      created_at: now,
      updated_at: now
    });
    await executeRawQuery(
      "INSERT INTO game_draft_changes (id, game_id, actor, thread_id, message_id, ops, summary, before_updated_at, before_digest, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        "change-1",
        "game-1",
        "user",
        null,
        null,
        "[]",
        "test",
        now,
        "undo-digest-1",
        now
      ]
    );

    await expect(
      backend.delete({ userId: USER_A, id: revAsset.id })
    ).rejects.toBeInstanceOf(AssetInUseError);
    await expect(
      backend.delete({ userId: USER_A, id: undoAsset.id })
    ).rejects.toBeInstanceOf(AssetInUseError);

    expect(await Asset.find(USER_A, revAsset.id)).not.toBeNull();
    expect(await Asset.find(USER_A, undoAsset.id)).not.toBeNull();
  });

  it("TS-7: WorkspaceAssetBackend.delete fails closed with AssetUnavailableError when a Markdown reference scan cannot read its project folder", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const target = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "photo.png",
      contentType: "image/png",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3, 4]) }
    });
    await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "notes.md",
      contentType: "text/markdown",
      directory: "Documents",
      source: {
        kind: "bytes",
        bytes: new TextEncoder().encode(`![p](asset://${target.id}.png)`)
      }
    });

    // Make the project folder unavailable during deletion reference scanning.
    setProjectFolderResolver(async (projectId) => ({
      ok: false,
      projectId: projectId ?? PROJECT_A,
      reason: "Disk unmounted"
    }));

    await expect(
      backend.delete({ userId: USER_A, id: target.id })
    ).rejects.toBeInstanceOf(AssetUnavailableError);
    expect(await Asset.find(USER_A, target.id)).not.toBeNull();
  });

  it("TS-8: WorkspaceAssetBackend.delete restores staged file bytes on disk if the DB delete fails", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const created = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "keep-on-db-error.txt",
      contentType: "text/plain",
      directory: "Imported",
      source: { kind: "bytes", bytes: new TextEncoder().encode("precious") }
    });

    const deleteSpy = vi
      .spyOn(Asset.prototype, "delete")
      .mockRejectedValueOnce(new Error("Simulated DB commit failure"));
    try {
      await expect(
        backend.delete({ userId: USER_A, id: created.id })
      ).rejects.toThrow("Simulated DB commit failure");
    } finally {
      deleteSpy.mockRestore();
    }

    const diskPath = join(rootDir, USER_A, PROJECT_A, created.workspace_path!);
    expect(await readFile(diskPath, "utf8")).toBe("precious");
    expect(await Asset.find(USER_A, created.id)).not.toBeNull();
  });

  it("TS-9: WorkspaceAssetBackend.update enforces expectedUpdatedAt atomically in SQL WHERE and rolls back file bytes on conflict", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const created = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "cas.txt",
      contentType: "text/plain",
      directory: "Imported",
      source: { kind: "bytes", bytes: new TextEncoder().encode("v1") }
    });
    const staleUpdatedAt = created.updated_at;

    // Concurrent cross-process writer advances updated_at directly in SQLite.
    await executeRawQuery(
      "UPDATE nodetool_assets SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      ["cas-v2.txt", "2099-01-01T00:00:00.000Z", created.id, USER_A]
    );

    await expect(
      backend.update({
        userId: USER_A,
        id: created.id,
        expectedUpdatedAt: staleUpdatedAt,
        source: { kind: "bytes", bytes: new TextEncoder().encode("stale-v3") }
      })
    ).rejects.toBeInstanceOf(AssetConflictError);

    const bytes = await backend.readBytes({ userId: USER_A, id: created.id });
    expect(new TextDecoder().decode(bytes?.bytes)).toBe("v1");
  });

  it("TS-17 & TS-18: safe-staging refuses symlinks and non-32-hex IDs; confined reader blocks symlink parent escapes", async () => {
    expect(() => assertStrictAssetId("../escape")).toThrow(AssetValidationError);
    expect(() => assertStrictAssetId("ZZZZ".repeat(8))).toThrow(
      AssetValidationError
    );

    const outsideTarget = join(rootDir, "outside-secret.txt");
    await writeFile(outsideTarget, "original-secret");

    const stagingDir = join(rootDir, "proj", ".nodetool", "staging");
    await mkdir(stagingDir, { recursive: true });
    const symlinkPart = join(stagingDir, "stage-1.part");
    await symlink(outsideTarget, symlinkPart);

    await expect(openSafeStagingFileForWrite(symlinkPart)).rejects.toBeInstanceOf(
      AssetForbiddenError
    );
    await expect(
      writeBytesToSafeStagingFile(symlinkPart, new TextEncoder().encode("pwned"))
    ).rejects.toBeInstanceOf(AssetForbiddenError);
    expect(await readFile(outsideTarget, "utf8")).toBe("original-secret");

    // TS-18: symlink parent inside project root cannot escape via readConfinedRegularFile.
    const projRoot = join(rootDir, "confined-proj");
    const outsideDir = join(rootDir, "outside-dir");
    await mkdir(projRoot, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(outsideDir, "leak.md"), "top-secret");
    await symlink(outsideDir, join(projRoot, "docs"));

    await expect(
      readConfinedRegularFile(projRoot, ["docs", "leak.md"])
    ).rejects.toBeInstanceOf(AssetForbiddenError);

    // Regular file inside confined project root succeeds.
    await mkdir(join(projRoot, "notes"), { recursive: true });
    await writeFile(join(projRoot, "notes", "ok.md"), "# Safe");
    const safeBytes = await readConfinedRegularFile(projRoot, ["notes", "ok.md"]);
    expect(new TextDecoder().decode(safeBytes)).toBe("# Safe");
  });

  it("TS-19: DaemonAssetBackend.update sends ONE atomic assets.replaceBytes call for combined byte + metadata updates and omits derived size", async () => {
    const assetId = "44444444444444444444444444444444";
    const partPath = join(rootDir, "replace-1.part");
    await writeFile(partPath, new Uint8Array(0));

    const client = makeFakeDaemonClient((method, params) => {
      if (method === "rows.get") {
        return {
          result: {
            id: assetId,
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            parent_id: LOCAL_USER_ID,
            name: "old.txt",
            content_type: "text/plain",
            size: 3,
            metadata: { v: 1 },
            updated_at: "2026-04-01T00:00:00.000Z"
          }
        };
      }
      if (method === "assets.stage") {
        return {
          result: {
            handle: "h-replace-1",
            assetId,
            path: partPath
          }
        };
      }
      if (method === "assets.replaceBytes") {
        return {
          result: {
            id: assetId,
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            parent_id: LOCAL_USER_ID,
            name: params?.["name"] ?? "new.txt",
            content_type: "text/plain",
            size: 9,
            favorite: true,
            metadata: params?.["metadata"] ?? { v: 2 },
            updated_at: "2026-04-01T00:00:01.000Z"
          }
        };
      }
      throw new Error(`Unexpected daemon call: ${method}`);
    });

    const backend = new DaemonAssetBackend(client);
    const updated = await backend.update({
      userId: LOCAL_USER_ID,
      id: assetId,
      name: "new.txt",
      favorite: true,
      tags: ["hero"],
      metadata: { v: 2 },
      expectedMetadata: { v: 1 },
      expectedUpdatedAt: "2026-04-01T00:00:00.000Z",
      size: 999_999,
      source: { kind: "bytes", bytes: new TextEncoder().encode("new-bytes") }
    });

    expect(updated.name).toBe("new.txt");
    expect(updated.favorite).toBe(true);
    expect(client.calls.filter((c) => c.method === "assets.updateMetadata")).toHaveLength(0);
    const replaceCall = client.calls.find((c) => c.method === "assets.replaceBytes");
    expect(replaceCall).toBeDefined();
    expect(replaceCall?.params).toMatchObject({
      id: assetId,
      handle: "h-replace-1",
      name: "new.txt",
      favorite: true,
      tags: ["hero"],
      metadata: { v: 2 },
      expectedMetadata: { v: 1 },
      expectedUpdatedAt: "2026-04-01T00:00:00.000Z"
    });
    expect(replaceCall?.params).not.toHaveProperty("size");
  });

  it("TS-20: backendTextDocumentModelInterfaces.writeTextDocument retries append on AssetConflictError and preserves concurrent edits", async () => {
    let currentContent = "line 1";
    let currentUpdatedAt = "2026-04-01T00:00:00.000Z";
    let writeAttempts = 0;

    const fakeBackend = {
      kind: "workspace" as const,
      async get() {
        return new Asset({
          id: "55555555555555555555555555555555",
          user_id: USER_A,
          project_id: PROJECT_A,
          name: "log.md",
          content_type: "text/markdown",
          updated_at: currentUpdatedAt
        });
      },
      textDocuments: {
        async read() {
          const hash = createHash("sha256").update(currentContent).digest("hex");
          return {
            asset: new Asset({
              id: "55555555555555555555555555555555",
              user_id: USER_A,
              project_id: PROJECT_A,
              name: "log.md",
              content_type: "text/markdown",
              updated_at: currentUpdatedAt
            }),
            content: currentContent,
            contentHash: hash
          };
        },
        async write(args: {
          content: string;
          expectedUpdatedAt?: string;
          expectedContentHash?: string;
        }) {
          writeAttempts += 1;
          if (writeAttempts === 1) {
            // Simulate a concurrent edit landing right before our first write.
            currentContent = "line 1\nconcurrent-edit";
            currentUpdatedAt = "2026-04-01T00:00:01.000Z";
            throw new AssetConflictError("Stale updated_at");
          }
          expect(args.expectedUpdatedAt).toBe("2026-04-01T00:00:01.000Z");
          expect(args.expectedContentHash).toBe(
            createHash("sha256").update("line 1\nconcurrent-edit").digest("hex")
          );
          currentContent = args.content;
          currentUpdatedAt = "2026-04-01T00:00:02.000Z";
          return new Asset({
            id: "55555555555555555555555555555555",
            user_id: USER_A,
            project_id: PROJECT_A,
            name: "log.md",
            content_type: "text/markdown",
            updated_at: currentUpdatedAt
          });
        }
      }
    } as unknown as AssetBackend;

    const ifaces = backendTextDocumentModelInterfaces(() => fakeBackend);
    await ifaces.writeTextDocument({
      userId: USER_A,
      assetId: "55555555555555555555555555555555",
      content: "appended-by-workflow",
      mode: "append"
    });

    expect(writeAttempts).toBe(2);
    expect(currentContent).toContain("concurrent-edit");
    expect(currentContent).toContain("appended-by-workflow");
  });

  it("TS-23: DaemonAssetBackend passes same-database replay guard (not welcome object identity) on assets.import", async () => {
    const partPath = join(rootDir, "replay-1.part");
    await writeFile(partPath, new Uint8Array(0));

    const client = makeFakeDaemonClient((method) => {
      if (method === "assets.stage") {
        return {
          result: {
            handle: "h-replay-1",
            assetId: "66666666666666666666666666666666",
            path: partPath
          }
        };
      }
      if (method === "assets.import") {
        return {
          result: {
            id: "66666666666666666666666666666666",
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            parent_id: LOCAL_USER_ID,
            name: "clip.txt",
            content_type: "text/plain",
            size: 4
          }
        };
      }
      return { result: {} };
    });

    const backend = new DaemonAssetBackend(client);
    await backend.save({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A,
      name: "clip.txt",
      contentType: "text/plain",
      source: { kind: "bytes", bytes: new TextEncoder().encode("test") }
    });

    const importCall = client.calls.find((c) => c.method === "assets.import");
    const guard = importCall?.options?.assertWelcome;
    expect(typeof guard).toBe("function");
    // Reconnected welcome pointing to the same database/owner MUST be accepted.
    expect(() => guard?.(makeWelcome({ pid: 55555 }))).not.toThrow();
    // Different database or owner MUST be rejected.
    expect(() =>
      guard?.(makeWelcome({ database: "/tmp/other.sqlite3" }))
    ).toThrow(AssetUnavailableError);
    expect(() => guard?.(makeWelcome({ owner: "2" }))).toThrow(
      AssetForbiddenError
    );
  });

  it("TS-24, TS-25, TS-26: replay skips media hooks, failed commitStaged discards staged handle, unknown outcome preserves handle, and hook errors never fail committed writes", async () => {
    const storeThumbnail = vi.fn(async () => {
      throw new Error("Thumbnail encoder crashed");
    });
    const onVideoWritten = vi.fn(async () => {
      throw new Error("Proxy queue crashed");
    });
    const discardCalls: string[] = [];
    const committedOrder: string[] = [];

    const stubBackend = {
      kind: "daemon" as const,
      async saveDetailed() {
        return {
          asset: new Asset({
            id: "77777777777777777777777777777777",
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            name: "clip.mp4",
            content_type: "video/mp4"
          }),
          replayed: true
        };
      },
      async save() {
        return new Asset({
          id: "77777777777777777777777777777777",
          user_id: LOCAL_USER_ID,
          project_id: PROJECT_A,
          name: "clip.mp4",
          content_type: "video/mp4"
        });
      },
      async stage() {
        const part = join(rootDir, `stream-${discardCalls.length}.part`);
        await writeFile(part, new Uint8Array(0));
        return {
          handle: `h-${discardCalls.length}`,
          assetId: "88888888888888888888888888888888",
          stagingPath: part
        };
      },
      async discardStaged(args: { handle: string }) {
        discardCalls.push(args.handle);
      },
      commitMode: "ok" as "ok" | "conflict" | "timeout",
      async commitStaged(input: { onCommitted?: (asset: Asset) => void }) {
        if (this.commitMode === "conflict") {
          throw new AssetConflictError("Already exists");
        }
        if (this.commitMode === "timeout") {
          throw new AssetUnavailableError("Daemon timed out", {
            outcomeUnknown: true
          });
        }
        const asset = new Asset({
          id: "88888888888888888888888888888888",
          user_id: LOCAL_USER_ID,
          project_id: PROJECT_A,
          name: "clip.mp4",
          content_type: "video/mp4"
        });
        input.onCommitted?.(asset);
        return { asset, replayed: false };
      },
      async localPath() {
        return null;
      },
      async readBytes() {
        return null;
      }
    };

    const hooked = withAssetMediaHooks(stubBackend as unknown as AssetBackend, {
      storeThumbnail: async (...args) => {
        committedOrder.push("thumbnail");
        return storeThumbnail(...args);
      },
      onVideoWritten: async (...args) => {
        committedOrder.push("video");
        return onVideoWritten(...args);
      }
    });

    // TS-24: replayed saveDetailed skips media hooks entirely.
    await hooked.save({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A,
      name: "clip.mp4",
      contentType: "video/mp4",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) }
    });
    expect(storeThumbnail).not.toHaveBeenCalled();
    expect(onVideoWritten).not.toHaveBeenCalled();

    // TS-26: committed commitStaged invokes onCommitted BEFORE hooks and succeeds even when hooks throw.
    const committed = await hooked.commitStaged({
      userId: LOCAL_USER_ID,
      handle: "h-ok",
      onCommitted: () => {
        committedOrder.push("committed");
      }
    });
    expect(committed.asset.id).toBe("88888888888888888888888888888888");
    expect(committedOrder[0]).toBe("committed");
    expect(onVideoWritten).toHaveBeenCalledTimes(1);

    // TS-25: definitive commitStaged failure discards staged handle (streaming timed media takes stage->probe->commitStaged).
    stubBackend.commitMode = "conflict";
    async function* oneChunk(): AsyncIterable<Uint8Array> {
      yield new TextEncoder().encode("abc");
    }
    await expect(
      hooked.save({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        name: "fail.mp4",
        contentType: "video/mp4",
        source: { kind: "stream", stream: oneChunk() }
      })
    ).rejects.toBeInstanceOf(AssetConflictError);
    expect(discardCalls).toEqual(["h-0"]);

    // TS-25: unknown-outcome timeout does NOT discard staged handle.
    stubBackend.commitMode = "timeout";
    await expect(
      hooked.save({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        name: "timeout.mp4",
        contentType: "video/mp4",
        source: { kind: "stream", stream: oneChunk() }
      })
    ).rejects.toBeInstanceOf(AssetUnavailableError);
    expect(discardCalls).toEqual(["h-0"]);
  });

  it("TS-27: post-reconcile duration probe passes expectedUpdatedAt CAS and ignores AssetConflictError", async () => {
    const assetId = "99999999999999999999999999999999";
    const updateCalls: Array<Record<string, unknown>> = [];
    const baseBackend = {
      kind: "workspace" as const,
      async rescan() {
        return {
          created: 1,
          updated: 0,
          moved: 0,
          removed: 0,
          offline: 0,
          errors: 0,
          createdAssetIds: [assetId],
          updatedAssetIds: [],
          movedAssetIds: [],
          offlineAssetIds: []
        };
      },
      async get() {
        return new Asset({
          id: assetId,
          user_id: USER_A,
          project_id: PROJECT_A,
          name: "clip.mp4",
          content_type: "video/mp4",
          duration: null,
          updated_at: "2026-04-01T00:00:05.000Z"
        });
      },
      async getMany() {
        return [
          new Asset({
            id: assetId,
            user_id: USER_A,
            project_id: PROJECT_A,
            name: "clip.mp4",
            content_type: "video/mp4",
            duration: null,
            updated_at: "2026-04-01T00:00:05.000Z"
          })
        ];
      },
      async localPath() {
        return join(rootDir, "clip.mp4");
      },
      async update(input: Record<string, unknown>) {
        updateCalls.push(input);
        throw new AssetConflictError("Bytes replaced concurrently");
      }
    } as unknown as AssetBackend;

    const hooked = withAssetMediaHooks(baseBackend, {
      probeDuration: async () => 12.5
    });

    const summary = await hooked.rescan({ userId: USER_A, projectId: PROJECT_A });
    expect(summary.created).toBe(1);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]).toMatchObject({
      id: assetId,
      duration: 12.5,
      expectedUpdatedAt: "2026-04-01T00:00:05.000Z"
    });
  });

  it("TS-28, TS-29, TS-31, TS-13, CPP-25: DaemonAssetBackend unpaged traversal, flat listing, payload_too_large mapping, adoptWorkspaceFile, and payload-first rescan/collectLinked", async () => {
    const rescanPayload = new TextEncoder().encode(
      JSON.stringify({
        createdAssetIds: ["a1"],
        updatedAssetIds: ["a2"],
        movedAssetIds: ["a3"],
        offlineAssetIds: ["a4"]
      })
    );
    const collectPayload = new TextEncoder().encode(
      JSON.stringify({
        copied: [{ id: "c1", name: "c1.mp4", workspace_path: "Imported/c1.mp4" }],
        skipped: [{ id: "s1", name: "s1.mp4", reason: "offline" }],
        failed: [{ id: "f1", name: "f1.mp4", reason: "missing" }]
      })
    );

    const client = makeFakeDaemonClient((method, params) => {
      if (method === "rows.list" && params?.["kind"] === "asset" && params?.["recursive"] === true) {
        const query = params["query"] as Record<string, unknown> | undefined;
        const cursor = query?.["cursor"];
        if (!cursor) {
          return {
            result: {
              assets: [
                {
                  id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  user_id: LOCAL_USER_ID,
                  project_id: PROJECT_A,
                  parent_id: LOCAL_USER_ID,
                  name: "first.png",
                  content_type: "image/png"
                }
              ],
              next: "page-2"
            }
          };
        }
        return {
          result: {
            assets: [
              {
                id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                user_id: LOCAL_USER_ID,
                project_id: PROJECT_A,
                parent_id: LOCAL_USER_ID,
                name: "second.png",
                content_type: "image/png"
              }
            ],
            next: null
          }
        };
      }
      if (method === "rows.list" && params?.["kind"] === "asset" && !params?.["recursive"]) {
        const where = (params?.["where"] as Array<Record<string, unknown>> | undefined) ?? [];
        const wsFilter = where.find((c) => c["column"] === "workspace_path");
        if (wsFilter && wsFilter["value"] === "Imported/existing.txt") {
          return { result: { rows: [], next: null } };
        }
        return {
          result: {
            rows: [
              {
                id: "cccccccccccccccccccccccccccccccc",
                user_id: LOCAL_USER_ID,
                project_id: PROJECT_A,
                parent_id: "dir:proj:Imported/Sub",
                workspace_path: "Imported/Sub/nested.png",
                name: "nested.png",
                content_type: "image/png"
              }
            ],
            next: null
          }
        };
      }
      if (method === "assets.rescan") {
        return {
          result: {
            created: 1,
            updated: 1,
            moved: 1,
            removed: 0,
            offline: 1,
            errors: 0
          },
          payload: rescanPayload
        };
      }
      if (method === "assets.collectLinked") {
        return {
          result: {
            copiedCount: 1,
            skippedCount: 1,
            failedCount: 1,
            interrupted: false
          },
          payload: collectPayload
        };
      }
      if (method === "assets.stage") {
        throw new DaemonError("too_large", "File exceeds limit", { limit: 1024 });
      }
      if (method === "rows.write") {
        return { result: { seq: 42 } };
      }
      return { result: {} };
    });

    const daemonBackend = new DaemonAssetBackend(client);

    // TS-28: unpaged listRecursive drains all pages beyond page 1.
    const all = await daemonBackend.listRecursive({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A
    });
    expect(all.assets.map((a) => a.name)).toEqual(["first.png", "second.png"]);
    expect(all.next).toBeNull();

    // TS-29: flat: true uses rows.list across nested subdirectories.
    const flat = await daemonBackend.list({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A,
      flat: true
    });
    expect(flat.assets.map((a) => a.workspace_path)).toEqual([
      "Imported/Sub/nested.png"
    ]);

    // CPP-25: rescan and collectLinked decode ID/detail arrays from reply.payload JSON.
    const rescan = await daemonBackend.rescan({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A
    });
    expect(rescan.createdAssetIds).toEqual(["a1"]);
    expect(rescan.updatedAssetIds).toEqual(["a2"]);
    expect(rescan.movedAssetIds).toEqual(["a3"]);
    expect(rescan.offlineAssetIds).toEqual(["a4"]);

    const collected = await daemonBackend.collectLinked({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A
    });
    expect(collected.copied).toEqual([
      { id: "c1", name: "c1.mp4", workspace_path: "Imported/c1.mp4" }
    ]);
    expect(collected.skipped).toEqual([
      { id: "s1", name: "s1.mp4", reason: "offline" }
    ]);
    expect(collected.failed).toEqual([
      { id: "f1", name: "f1.mp4", reason: "missing" }
    ]);

    // TS-31: daemon `too_large` maps to AssetPayloadTooLargeError preserving limit details.
    await expect(
      daemonBackend.stage({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        name: "huge.bin",
        contentType: "application/octet-stream",
        declaredSize: 2048
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetPayloadTooLargeError && err.details?.["limit"] === 1024
    );

    // TS-13: adoptWorkspaceFile registers existing file via rows.write without calling assets.import.
    const adopted = await daemonBackend.adoptWorkspaceFile({
      userId: LOCAL_USER_ID,
      projectId: PROJECT_A,
      path: "Imported/existing.txt",
      name: "existing.txt",
      contentType: "text/plain",
      size: 12
    });
    expect(adopted.workspace_path).toBe("Imported/existing.txt");
    expect(client.calls.some((c) => c.method === "rows.write")).toBe(true);
    expect(client.calls.some((c) => c.method === "assets.import")).toBe(false);

    // TS-29 on WorkspaceAssetBackend: flat: true returns nested project assets.
    const wsBackend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    await wsBackend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "deep.png",
      contentType: "image/png",
      directory: "Imported/Nested/Folder",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) }
    });
    const wsFlat = await wsBackend.list({
      userId: USER_A,
      projectId: PROJECT_A,
      flat: true
    });
    expect(wsFlat.assets.map((a) => a.name)).toContain("deep.png");
  });

  it("TS-32 & TS-25 (DaemonTextDocuments): paginates autosaves beyond 100 mixed versions and validates before staging", async () => {
    const assetId = "dddddddddddddddddddddddddddddddd";
    const partPath = join(rootDir, "doc-stage.part");
    await writeFile(partPath, new Uint8Array(0));
    const projDir = join(rootDir, USER_A, PROJECT_A);
    await mkdir(join(projDir, "Documents"), { recursive: true });
    await writeFile(join(projDir, "Documents", "doc.md"), "# initial");

    // 105 autosave versions (versions 1..105); latest 50 kept, oldest 55 pruned.
    const allAutosaves = Array.from({ length: 105 }, (_, i) => ({
      id: `v-${105 - i}`,
      asset_id: assetId,
      version: 105 - i,
      save_type: "autosave",
      created_at: `2026-04-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`
    }));

    let rowsWriteOps: Array<Record<string, unknown>> = [];
    const client = makeFakeDaemonClient((method, params, payload) => {
      if (method === "rows.get" && params?.["kind"] === "asset") {
        return {
          result: {
            id: assetId,
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            parent_id: LOCAL_USER_ID,
            name: "doc.md",
            content_type: "text/markdown",
            workspace_path: "Documents/doc.md",
            updated_at: "2026-04-01T00:00:00.000Z"
          }
        };
      }
      if (method === "rows.get" && params?.["kind"] === "project") {
        return {
          result: {
            id: PROJECT_A,
            user_id: LOCAL_USER_ID,
            folder: { path: projDir, is_accessible: true }
          }
        };
      }
      if (method === "rows.list" && params?.["kind"] === "text_document_version") {
        const where = (params?.["where"] as Array<Record<string, unknown>> | undefined) ?? [];
        const saveTypeClause = where.find((c) => c["column"] === "save_type");
        const ltVersionClause = where.find(
          (c) => c["column"] === "version" && c["op"] === "<"
        );
        const limit = typeof params?.["limit"] === "number" ? params["limit"] : 100;
        if (!saveTypeClause) {
          return {
            result: {},
            payload: new TextEncoder().encode(JSON.stringify([{ version: 200 }]))
          };
        }
        const before =
          typeof ltVersionClause?.["value"] === "number"
            ? ltVersionClause["value"]
            : Number.POSITIVE_INFINITY;
        const page = allAutosaves.filter((r) => r.version < before).slice(0, limit);
        return {
          result: {},
          payload: new TextEncoder().encode(JSON.stringify(page))
        };
      }
      if (method === "assets.stage") {
        return {
          result: {
            handle: "h-doc-1",
            assetId,
            path: partPath
          }
        };
      }
      if (method === "rows.write") {
        if (payload && payload.byteLength > 0) {
          const decoded = JSON.parse(new TextDecoder().decode(payload)) as {
            ops?: Array<Record<string, unknown>>;
          };
          rowsWriteOps = decoded.ops ?? [];
        } else {
          rowsWriteOps = (params?.["ops"] as Array<Record<string, unknown>>) ?? [];
        }
        return { result: { seq: 7 } };
      }
      return { result: {} };
    });

    const backend = new DaemonAssetBackend(client);
    await backend.textDocuments.write({
      userId: LOCAL_USER_ID,
      assetId,
      content: "# updated",
      cause: { saveType: "autosave" }
    });

    const deleteOps = rowsWriteOps.filter(
      (op) => op["delete"] === "text_document_version"
    );
    // 105 existing + 1 new autosave -> keep KEPT_AUTOSAVE_VERSIONS -> prune oldest excess across pages.
    expect(deleteOps.length).toBe(105 - (KEPT_AUTOSAVE_VERSIONS - 1));

    // TS-25: version/autosave rows.list queries run BEFORE assets.stage.
    const stageIdx = client.calls.findIndex((c) => c.method === "assets.stage");
    const lastListIdx = client.calls.reduce(
      (acc, c, idx) => (c.method === "rows.list" ? idx : acc),
      -1
    );
    expect(stageIdx).toBeGreaterThan(lastListIdx);
  });

  // ── CARBON-ASSET-TS Round 2 Regressions ──────────────────────────────────

  it("CARBON-ASSET-TS-1: in-place project-file byte update and writeTextDocument never clobber live bytes when updated_at races before saveIfMatches", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const created = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "race.txt",
      contentType: "text/plain",
      directory: "Imported",
      source: { kind: "bytes", bytes: new TextEncoder().encode("v1-live") }
    });
    const staleUpdatedAt = created.updated_at;

    // Simulate a cross-process writer mutating updated_at AFTER Asset.find / pre-check
    // and right BEFORE saveIfMatches executes its SQL WHERE guard.
    const origSaveIfMatches = Asset.prototype.saveIfMatches;
    const raceSpy = vi
      .spyOn(Asset.prototype, "saveIfMatches")
      .mockImplementationOnce(async function (this: Asset, cond) {
        await executeRawQuery(
          "UPDATE nodetool_assets SET updated_at = ? WHERE id = ? AND user_id = ?",
          ["2099-02-02T00:00:00.000Z", this.id, this.user_id]
        );
        return origSaveIfMatches.call(this, cond);
      });
    try {
      await expect(
        backend.update({
          userId: USER_A,
          id: created.id,
          expectedUpdatedAt: staleUpdatedAt,
          source: { kind: "bytes", bytes: new TextEncoder().encode("v2-loser") }
        })
      ).rejects.toBeInstanceOf(AssetConflictError);
    } finally {
      raceSpy.mockRestore();
    }

    const diskPath = join(rootDir, USER_A, PROJECT_A, created.workspace_path!);
    expect(await readFile(diskPath, "utf8")).toBe("v1-live");

    // Verify writeTextDocument also preserves live bytes on mid-flight CAS conflict.
    const mdAsset = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "notes.md",
      contentType: "text/markdown",
      directory: "Documents",
      source: { kind: "bytes", bytes: new TextEncoder().encode("# live-v1") }
    });
    const mdStaleAt = mdAsset.updated_at;
    const mdSpy = vi
      .spyOn(Asset.prototype, "saveIfMatches")
      .mockImplementationOnce(async function (this: Asset, cond) {
        await executeRawQuery(
          "UPDATE nodetool_assets SET updated_at = ? WHERE id = ? AND user_id = ?",
          ["2099-03-03T00:00:00.000Z", this.id, this.user_id]
        );
        return origSaveIfMatches.call(this, cond);
      });
    try {
      await expect(
        writeTextDocument(mdAsset, "# loser-v2", {
          expectedUpdatedAt: mdStaleAt
        })
      ).rejects.toThrow(/changed since it was read/);
    } finally {
      mdSpy.mockRestore();
    }
    const mdDisk = join(rootDir, USER_A, PROJECT_A, mdAsset.workspace_path!);
    expect(await readFile(mdDisk, "utf8")).toBe("# live-v1");
  });

  it("CARBON-ASSET-TS-2: saved-game reference check scans dedicated cloud/virtual game workspace and fails closed when unresolvable", async () => {
    const cloudStore = new InMemoryStorageAdapter();
    const gamePrefix = `workspaces/${USER_A}/projects/game-dedicated`;
    const gameWs = createWorkspace(cloudStore, { prefix: gamePrefix });

    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const target = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "hero-sprite.png",
      contentType: "image/png",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3, 4]) }
    });

    // Write the game document ONLY inside the dedicated cloud game workspace
    // (NOT in the project folder!).
    const gameWorkspaceId = "ws-cloud-game-1";
    await gameWs.write(
      "games/cloud-quest/revisions/rev1/game.json",
      JSON.stringify({
        id: "game-cloud-1",
        sprites: { hero: { assetId: target.id } }
      }),
      "application/json"
    );

    await executeRawQuery(
      "INSERT INTO nodetool_workspaces (id, user_id, project_id, name, path, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
      [
        gameWorkspaceId,
        USER_A,
        PROJECT_A,
        "Game workspace",
        gamePrefix,
        "2026-04-01T00:00:00.000Z",
        "2026-04-01T00:00:00.000Z"
      ]
    );
    await getPortableDb().insert(games).values({
      id: "game-cloud-1",
      user_id: USER_A,
      project_id: PROJECT_A,
      workspace_id: gameWorkspaceId,
      name: "Cloud Quest",
      source_root: "games/cloud-quest",
      current_revision: "rev1",
      draft_base_revision: "rev1",
      draft_version_id: "draft-1",
      draft_updated_at: "2026-04-01T00:00:00.000Z",
      created_at: "2026-04-01T00:00:00.000Z",
      updated_at: "2026-04-01T00:00:00.000Z"
    });

    // Without a game workspace resolver, non-absolute virtual workspace fails CLOSED
    // (AssetUnavailableError) instead of falling back to the project folder!
    setGameWorkspaceResolver(null);
    await expect(
      backend.delete({ userId: USER_A, id: target.id })
    ).rejects.toBeInstanceOf(AssetUnavailableError);
    expect(await Asset.find(USER_A, target.id)).not.toBeNull();

    // With the game workspace resolver installed, the cloud game reference blocks deletion.
    setGameWorkspaceResolver(async (uid, wsId) =>
      uid === USER_A && wsId === gameWorkspaceId ? gameWs : null
    );
    try {
      await expect(
        backend.delete({ userId: USER_A, id: target.id })
      ).rejects.toBeInstanceOf(AssetInUseError);
      expect(await Asset.find(USER_A, target.id)).not.toBeNull();
    } finally {
      setGameWorkspaceResolver(null);
    }
  });

  it("CARBON-ASSET-TS-3: virtual/cloud WorkspaceAssetBackend.delete never buffers file bytes into RAM and deletes cloud objects only after DB commit", async () => {
    const cloudAdapter = new InMemoryStorageAdapter();
    const baseWs = createWorkspace(cloudAdapter, {
      prefix: `workspaces/${USER_A}/${PROJECT_A}`
    });
    expect(baseWs.localDir).toBeNull();
    const events: string[] = [];
    const origRead = baseWs.read.bind(baseWs);
    const origWsDelete = baseWs.delete.bind(baseWs);
    const readSpy = vi.spyOn(baseWs, "read").mockImplementation(async (p) => {
      events.push(`ws.read:${p}`);
      return origRead(p);
    });
    const deleteSpy = vi.spyOn(baseWs, "delete").mockImplementation(async (p) => {
      events.push(`ws.delete:${p}`);
      return origWsDelete(p);
    });
    setProjectFolderResolver(async () => ({
      ok: true,
      projectId: PROJECT_A,
      workspace: baseWs
    }));

    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const created = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "cloud-video.mp4",
      contentType: "video/mp4",
      directory: "Imported",
      source: { kind: "bytes", bytes: new Uint8Array(64).fill(7) }
    });
    readSpy.mockClear();
    deleteSpy.mockClear();
    events.length = 0;

    // 1. If DB delete fails, virtual workspace.read and workspace.delete MUST NOT run!
    const dbFailSpy = vi
      .spyOn(Asset.prototype, "delete")
      .mockRejectedValueOnce(new Error("Simulated Postgres abort"));
    try {
      await expect(
        backend.delete({ userId: USER_A, id: created.id })
      ).rejects.toThrow("Simulated Postgres abort");
    } finally {
      dbFailSpy.mockRestore();
    }
    expect(readSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await baseWs.exists(created.workspace_path!)).toBe(true);

    // 2. On successful delete, DB commit runs BEFORE cloud object delete and read() is never called.
    const origDelete = Asset.prototype.delete;
    const dbTrackSpy = vi
      .spyOn(Asset.prototype, "delete")
      .mockImplementationOnce(async function (this: Asset) {
        events.push(`db.delete:${this.id}`);
        return origDelete.call(this);
      });
    try {
      await backend.delete({ userId: USER_A, id: created.id });
    } finally {
      dbTrackSpy.mockRestore();
    }
    expect(readSpy).not.toHaveBeenCalled();
    expect(events).toEqual([
      `db.delete:${created.id}`,
      `ws.delete:${created.workspace_path}`
    ]);
    expect(await baseWs.exists(created.workspace_path!)).toBe(false);
  });

  it("CARBON-ASSET-TS-6: DaemonAssetBackend.adoptWorkspaceFile rejects media files and serializes concurrent adoptions without duplicates", async () => {
    const storedRows: Array<Record<string, unknown>> = [];
    let writeCount = 0;
    const client = makeFakeDaemonClient((method, params, payload) => {
      if (method === "rows.list" && params?.["kind"] === "asset") {
        const where = (params?.["where"] as Array<Record<string, unknown>> | undefined) ?? [];
        const pathFilter = where.find((w) => w["column"] === "workspace_path")?.["value"];
        const matched = pathFilter
          ? storedRows.filter((r) => r["workspace_path"] === pathFilter)
          : storedRows;
        return { result: { rows: matched, next: null } };
      }
      if (method === "rows.write") {
        writeCount += 1;
        const decoded = JSON.parse(new TextDecoder().decode(payload!)) as {
          ops: Array<{ put?: string; values?: Record<string, unknown> }>;
        };
        for (const op of decoded.ops) {
          if (op.put === "asset" && op.values) {
            storedRows.push(op.values);
          }
        }
        return { result: { seq: writeCount } };
      }
      return { result: {} };
    });

    const backend = new DaemonAssetBackend(client);

    // Media files must be indexed by daemon rescan, never adopted directly.
    await expect(
      backend.adoptWorkspaceFile({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        path: "Imported/deferred.png",
        name: "deferred.png",
        contentType: "image/png",
        size: 10,
        modifiedAt: 1000,
        partialHash: "abc"
      })
    ).rejects.toBeInstanceOf(AssetValidationError);

    // Concurrent adoptions for the same non-media path produce exactly one row.
    const [a, b] = await Promise.all([
      backend.adoptWorkspaceFile({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        path: "Docs/brief.md",
        name: "brief.md",
        contentType: "text/markdown",
        size: 20,
        modifiedAt: 2000,
        partialHash: "def"
      }),
      backend.adoptWorkspaceFile({
        userId: LOCAL_USER_ID,
        projectId: PROJECT_A,
        path: "Docs/brief.md",
        name: "brief.md",
        contentType: "text/markdown",
        size: 20,
        modifiedAt: 2000,
        partialHash: "def"
      })
    ]);
    expect(a.id).toBe(b.id);
    expect(writeCount).toBe(1);
    expect(storedRows).toHaveLength(1);
  });

  it("CARBON-ASSET-TS-8: WorkspaceAssetBackend strips caller-supplied pending_upload_id on creates and updates", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const created = await backend.save({
      userId: USER_A,
      projectId: PROJECT_A,
      name: "ordinary-meta.json",
      contentType: "application/json",
      source: null,
      metadata: { pending_upload_id: "forged-token", note: "legit" }
    });
    expect(created.metadata?.["pending_upload_id"]).toBeUndefined();
    expect(created.metadata?.["note"]).toBe("legit");

    const updated = await backend.update({
      userId: USER_A,
      id: created.id,
      metadata: { pending_upload_id: "forged-again", note: "updated" }
    });
    expect(updated.metadata?.["pending_upload_id"]).toBeUndefined();
    expect(updated.metadata?.["note"]).toBe("updated");
  });

  it("CARBON-ASSET-TS-9: unscoped WorkspaceAssetBackend.list({ flat: true }) includes assets inside legacy folders", async () => {
    const backend = new WorkspaceAssetBackend({ getAdapter: () => assetStore });
    const folder = await Asset.create<Asset>({
      user_id: USER_A,
      project_id: "default",
      parent_id: USER_A,
      name: "Legacy Folder",
      content_type: "folder"
    });
    const inHome = await Asset.create<Asset>({
      user_id: USER_A,
      project_id: "default",
      parent_id: USER_A,
      name: "home-file.txt",
      content_type: "text/plain"
    });
    const inLegacyFolder = await Asset.create<Asset>({
      user_id: USER_A,
      project_id: "default",
      parent_id: folder.id,
      name: "nested-legacy.txt",
      content_type: "text/plain"
    });

    const listed = await backend.list({
      userId: USER_A,
      flat: true,
      pageSize: 50
    });
    const ids = listed.assets.map((a) => a.id);
    expect(ids).toContain(inHome.id);
    expect(ids).toContain(inLegacyFolder.id);
  });

  it("CARBON-ASSET-TS-11: withAssetMediaHooks.relink clears stale duration when duration probe returns null", async () => {
    const updateCalls: Array<{ id: string; duration: number | null | undefined }> = [];
    const inner: AssetBackend = {
      kind: "daemon",
      get: vi.fn(),
      getMany: vi.fn(),
      list: vi.fn(),
      listRecursive: vi.fn(),
      findByWorkspacePath: vi.fn(),
      localPath: vi.fn(async () => "/tmp/relinked.mp4"),
      readBytes: vi.fn(),
      save: vi.fn(),
      stage: vi.fn(),
      commitStaged: vi.fn(),
      discardStaged: vi.fn(),
      createFolder: vi.fn(),
      update: vi.fn(async (input) => {
        updateCalls.push({ id: input.id, duration: input.duration });
        return new Asset({
          id: input.id,
          user_id: input.userId,
          project_id: PROJECT_A,
          name: "clip.mp4",
          content_type: "video/mp4",
          duration: input.duration ?? null,
          updated_at: "2026-04-01T00:00:02.000Z"
        });
      }),
      delete: vi.fn(),
      createExternal: vi.fn(),
      relink: vi.fn(async () =>
        new Asset({
          id: "c".repeat(32),
          user_id: LOCAL_USER_ID,
          project_id: PROJECT_A,
          name: "clip.mp4",
          content_type: "video/mp4",
          duration: 30,
          updated_at: "2026-04-01T00:00:01.000Z"
        })
      ),
      collectLinked: vi.fn(),
      copyToProject: vi.fn(),
      moveToProject: vi.fn(),
      rescan: vi.fn(),
      textDocuments: {} as AssetBackend["textDocuments"]
    };

    const hooked = withAssetMediaHooks(inner, {
      probeDuration: async () => null,
      refreshThumbnail: async () => undefined
    });

    const relinked = await hooked.relink({
      userId: LOCAL_USER_ID,
      id: "c".repeat(32),
      path: "/tmp/relinked.mp4"
    });
    expect(updateCalls).toEqual([{ id: "c".repeat(32), duration: null }]);
    expect(relinked.duration).toBeNull();
  });

  it("CARBON-ASSET-TS-12: DaemonTextDocuments chunks >256 autosave prunes <=200 ops/batch and DaemonAssetBackend replays row-only stable-ID conflict", async () => {
    const assetId = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const partPath = join(rootDir, "doc-stage-chunk.part");
    await writeFile(partPath, new Uint8Array(0));
    const projDir = join(rootDir, USER_A, PROJECT_A);
    await mkdir(join(projDir, "Documents"), { recursive: true });
    await writeFile(join(projDir, "Documents", "huge-history.md"), "# initial");

    // 450 historical autosaves -> 431 excess (> kMaxOps = 256!) -> must chunk <= 200 per rows.write.
    const allAutosaves = Array.from({ length: 450 }, (_, i) => ({
      id: `av-${450 - i}`,
      asset_id: assetId,
      version: 450 - i,
      save_type: "autosave",
      created_at: `2026-04-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`
    }));

    const batches: Array<Array<Record<string, unknown>>> = [];
    const client = makeFakeDaemonClient((method, params, payload) => {
      if (method === "rows.get" && params?.["kind"] === "asset") {
        return {
          result: {
            id: assetId,
            user_id: LOCAL_USER_ID,
            project_id: PROJECT_A,
            parent_id: LOCAL_USER_ID,
            name: "huge-history.md",
            content_type: "text/markdown",
            workspace_path: "Documents/huge-history.md",
            updated_at: "2026-04-01T00:00:00.000Z"
          }
        };
      }
      if (method === "rows.get" && params?.["kind"] === "project") {
        return {
          result: {
            id: PROJECT_A,
            user_id: LOCAL_USER_ID,
            folder: { path: projDir, is_accessible: true }
          }
        };
      }
      if (method === "rows.list" && params?.["kind"] === "text_document_version") {
        const where = (params?.["where"] as Array<Record<string, unknown>> | undefined) ?? [];
        const saveTypeClause = where.find((c) => c["column"] === "save_type");
        const ltVersionClause = where.find(
          (c) => c["column"] === "version" && c["op"] === "<"
        );
        const limit = typeof params?.["limit"] === "number" ? params["limit"] : 100;
        if (!saveTypeClause) {
          return {
            result: {},
            payload: new TextEncoder().encode(JSON.stringify([{ version: 500 }]))
          };
        }
        const before =
          typeof ltVersionClause?.["value"] === "number"
            ? ltVersionClause["value"]
            : Number.POSITIVE_INFINITY;
        const page = allAutosaves.filter((r) => r.version < before).slice(0, limit);
        return {
          result: {},
          payload: new TextEncoder().encode(JSON.stringify(page))
        };
      }
      if (method === "assets.stage") {
        return {
          result: { handle: "h-chunk-1", assetId, path: partPath }
        };
      }
      if (method === "rows.write") {
        const decoded = JSON.parse(new TextDecoder().decode(payload!)) as {
          ops: Array<Record<string, unknown>>;
        };
        batches.push(decoded.ops);
        return { result: { seq: batches.length } };
      }
      return { result: {} };
    });

    const backend = new DaemonAssetBackend(client);
    await backend.textDocuments.write({
      userId: LOCAL_USER_ID,
      assetId,
      content: "# updated-chunked",
      cause: { saveType: "autosave" }
    });

    // Every single rows.write batch stays strictly below kMaxOps = 256!
    expect(batches.length).toBe(3);
    for (const ops of batches) {
      expect(ops.length).toBeLessThanOrEqual(202);
    }
    const totalDeletes = batches
      .flat()
      .filter((op) => op["delete"] === "text_document_version").length;
    expect(totalDeletes).toBe(450 - (KEPT_AUTOSAVE_VERSIONS - 1));

    // Concurrent stable-ID row-only save replays on conflict instead of throwing.
    const stableId = "ffffffffffffffffffffffffffffffff";
    let getCount = 0;
    const raceClient = makeFakeDaemonClient((method, params) => {
      if (method === "rows.get" && params?.["kind"] === "asset") {
        getCount += 1;
        if (getCount === 1) {
          throw new DaemonError("not_found", "not found");
        }
        return {
          result: {
            id: stableId,
            user_id: LOCAL_USER_ID,
            project_id: "default",
            parent_id: LOCAL_USER_ID,
            name: "meta.json",
            content_type: "application/json",
            updated_at: "2026-04-01T00:00:00.000Z"
          }
        };
      }
      if (method === "rows.write") {
        throw new DaemonError("conflict", "UNIQUE constraint failed: nodetool_assets.id");
      }
      return { result: {} };
    });
    const raceBackend = new DaemonAssetBackend(raceClient);
    const saved = await raceBackend.saveDetailed({
      userId: LOCAL_USER_ID,
      id: stableId,
      name: "meta.json",
      contentType: "application/json",
      source: null
    });
    expect(saved.replayed).toBe(true);
    expect(saved.asset.id).toBe(stableId);
  });
});
