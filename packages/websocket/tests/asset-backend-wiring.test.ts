/**
 * Phase 4 Asset Service Unification (O1) wiring tests for `packages/websocket`:
 *  (a) Q4 direct-to-staging multipart upload when `json` precedes `file` on
 *      `DaemonAssetBackend`, discard on error/truncation, and `/tmp` fallback
 *      when `file` precedes `json` or on `WorkspaceAssetBackend`.
 *  (b) Q3 full-backend fallback to `WorkspaceAssetBackend` when a pinned older
 *      daemon lacks `assets.unified.v1` (`AssetUnsupportedError`).
 *  (c) R8 multi-tenant isolation (`WorkspaceAssetBackend` always selected for
 *      non-`"1"` users and whenever `usingDaemonDb` is false).
 *  (d) `POST /api/assets/replace` working on `WorkspaceAssetBackend` (no longer
 *      returning 501), including optimistic `expected_updated_at` conflict 409.
 *  (e) Typed `AssetBackendError` mapping on tRPC `assets.*` routes.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveAudioSample } from "@nodetool-ai/audio-editor/save";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createServerHost } from "@nodetool-ai/editor-host-server";
import { encodeWav, makeAudioSample, reverseRange, silenceRange } from "@nodetool-ai/editor-kit/audioSample";
import { Asset, ModelObserver, Project, closeDb, initTestDb } from "@nodetool-ai/models";
import {
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetNotFoundError,
  AssetPayloadTooLargeError,
  AssetUnsupportedError,
  AssetValidationError,
  WorkspaceAssetBackend,
  clearAssetBackendResolver,
  resolveAssetBackend,
  setAssetBackendResolver,
  type AssetBackend,
  type CommitStagedAssetInput,
  type SaveAssetInput,
  type StageAssetInput,
  type StagedAssetHandle
} from "@nodetool-ai/asset-services/backend";
import {
  createLocalWorkspace,
  setProjectFolderResolver
} from "@nodetool-ai/runtime";
import {
  FileStorageAdapter,
  InMemoryStorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";

const storageMocks = vi.hoisted(() => ({
  adapter: null as StorageAdapter | null
}));

vi.mock("@nodetool-ai/asset-services/storage", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/asset-services/storage")>();
  return {
    ...actual,
    getAssetAdapter: () => storageMocks.adapter ?? actual.getAssetAdapter()
  };
});

import assetsRoutes from "../src/routes/assets.js";
import {
  connectServerAssetBackend,
  installServerAssetBackendResolver
} from "../src/lib/asset-backend.js";
import { handleAssetsRoot } from "../src/http-api.js";
import { setExternalAssetsSingleUserLocal } from "../src/lib/external-assets.js";
import { LOCAL_DAEMON_OWNER_ID } from "../src/lib/local-daemon-mode.js";
import { CommandRouter } from "../src/session/commands.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const createCaller = createCallerFactory(appRouter);

function makeTrpcContext(userId = "1"): Context {
  return {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;
}

/** Build a multipart body with parts in exact caller-specified order. */
function orderedMultipartBody(
  boundary: string,
  parts: Array<
    | { kind: "field"; name: string; value: string }
    | {
        kind: "file";
        name: string;
        filename: string;
        contentType: string;
        bytes: Uint8Array;
      }
  >
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.kind === "field") {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`
        )
      );
    } else {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType}\r\n\r\n`
        )
      );
      chunks.push(Buffer.from(part.bytes));
      chunks.push(Buffer.from("\r\n"));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

describe("Phase 4 AssetBackend wiring (Q3, Q4, R8, replace)", () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), "nodetool-p4-wiring-"));
    clearAssetBackendResolver();
    initTestDb();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    setExternalAssetsSingleUserLocal(null);
    clearAssetBackendResolver();
    setProjectFolderResolver(null);
    storageMocks.adapter = null;
    ModelObserver.clear();
    await closeDb().catch(() => undefined);
    await rm(tmpRoot, { recursive: true, force: true });
  });

  describe("Q3 full-backend fallback & R8 multi-tenant isolation", () => {
    it("falls back cleanly as a whole to WorkspaceAssetBackend when daemon lacks assets.unified.v1 (Q3)", async () => {
      const connect = vi.fn(async () => {
        throw new AssetUnsupportedError(
          "Daemon lacks required asset capabilities: assets.unified.v1"
        );
      });

      const handle = await connectServerAssetBackend({
        database: join(tmpRoot, "nodetool.sqlite3"),
        start: false,
        connect
      });

      expect(connect).toHaveBeenCalledTimes(1);
      expect(handle.mode).toBe("workspace_fallback");
      expect(handle.connection).toBeNull();
      expect(handle.daemonBackend).toBeNull();
      expect(handle.workspaceBackend.kind).toBe("workspace");

      installServerAssetBackendResolver({
        usingDaemonDb: () => true,
        daemonBackend: handle.daemonBackend,
        workspaceBackend: handle.workspaceBackend
      });

      // Every caller — including local owner "1" — resolves to the unified WorkspaceAssetBackend.
      expect(resolveAssetBackend(LOCAL_DAEMON_OWNER_ID).kind).toBe("workspace");
      expect(resolveAssetBackend("user-2").kind).toBe("workspace");
      await handle.close();
    });

    it("selects DaemonAssetBackend ONLY for local owner '1' when usingDaemonDb is true, and WorkspaceAssetBackend for all other tenants (R8)", async () => {
      const close = vi.fn(async () => undefined);
      const fakeDaemonBackend = {
        kind: "daemon" as const,
        textDocuments: {} as AssetBackend["textDocuments"]
      } as unknown as AssetBackend;

      const handle = await connectServerAssetBackend({
        database: join(tmpRoot, "nodetool.sqlite3"),
        start: false,
        connect: async () => ({
          backend: fakeDaemonBackend as never,
          client: {} as never,
          close
        })
      });

      expect(handle.mode).toBe("daemon");
      expect(handle.daemonBackend?.kind).toBe("daemon");

      let daemonActive = true;
      installServerAssetBackendResolver({
        usingDaemonDb: () => daemonActive,
        daemonBackend: handle.daemonBackend,
        workspaceBackend: handle.workspaceBackend
      });

      // Local owner "1" in daemon mode gets DaemonAssetBackend.
      expect(resolveAssetBackend(LOCAL_DAEMON_OWNER_ID).kind).toBe("daemon");
      // Any other user (multi-tenant, API user, guest) ALWAYS gets WorkspaceAssetBackend.
      expect(resolveAssetBackend("user-2").kind).toBe("workspace");
      expect(resolveAssetBackend("guest_ana").kind).toBe("workspace");
      expect(resolveAssetBackend("10").kind).toBe("workspace");

      // Multi-tenant / Postgres / SQLite (usingDaemonDb = false) ALWAYS gets WorkspaceAssetBackend even for "1".
      daemonActive = false;
      expect(resolveAssetBackend(LOCAL_DAEMON_OWNER_ID).kind).toBe("workspace");
      expect(resolveAssetBackend("user-2").kind).toBe("workspace");

      await handle.close();
      expect(close).toHaveBeenCalledTimes(1);
    });
  });

  describe("Q4 direct-to-staging multipart uploads", () => {
    let app: FastifyInstance;
    let stagingDir: string;
    let stageCalls: StageAssetInput[];
    let commitCalls: CommitStagedAssetInput[];
    let discardCalls: Array<{ userId: string; handle: string }>;
    let saveCalls: SaveAssetInput[];
    let stagedBytesByHandle: Map<string, Buffer>;

    beforeEach(async () => {
      stagingDir = join(tmpRoot, "daemon-staging");
      const storageDir = join(tmpRoot, "storage");
      storageMocks.adapter = new FileStorageAdapter(storageDir);

      stageCalls = [];
      commitCalls = [];
      discardCalls = [];
      saveCalls = [];
      stagedBytesByHandle = new Map();

      let nextHandle = 0;
      const fakeDaemon: Partial<AssetBackend> = {
        kind: "daemon",
        async stage(input: StageAssetInput): Promise<StagedAssetHandle> {
          stageCalls.push(input);
          nextHandle += 1;
          const handle = `stage-${nextHandle}`;
          const assetId = `${String(nextHandle).padStart(32, "0")}`;
          const stagingPath = join(tmpRoot, `${handle}.part`);
          // Match C++ `assets.stage` which pre-creates the empty `.part` file.
          await writeFile(stagingPath, new Uint8Array(0));
          return { handle, assetId, stagingPath };
        },
        async commitStaged(input: CommitStagedAssetInput) {
          commitCalls.push(input);
          const stagingPath = join(tmpRoot, `${input.handle}.part`);
          const bytes = await readFile(stagingPath);
          stagedBytesByHandle.set(input.handle, bytes);
          const asset = new Asset({
            id: "a".repeat(32),
            user_id: input.userId,
            project_id: "default",
            parent_id: input.parentId ?? input.userId,
            name: "clip.txt",
            content_type: input.contentType ?? "text/plain",
            size: bytes.byteLength,
            workspace_path: "Imported/clip.txt",
            metadata: input.metadata ?? null
          });
          return { asset, replayed: false };
        },
        async discardStaged(args) {
          discardCalls.push(args);
          await rm(join(tmpRoot, `${args.handle}.part`), { force: true });
        },
        async save(input: SaveAssetInput) {
          saveCalls.push(input);
          let size = 0;
          if (input.source?.kind === "file") {
            size = (await readFile(input.source.localPath)).byteLength;
          } else if (input.source?.kind === "bytes") {
            size = input.source.bytes.byteLength;
          }
          return new Asset({
            id: "b".repeat(32),
            user_id: input.userId,
            project_id: input.projectId ?? "default",
            parent_id: input.parentId ?? input.userId,
            name: input.name,
            content_type: input.contentType,
            size,
            workspace_path: `${input.directory ?? "Imported"}/${input.name}`,
            metadata: input.metadata ?? null
          });
        }
      };

      setAssetBackendResolver(() => fakeDaemon as AssetBackend);

      app = Fastify();
      app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body)
      );
      app.addHook("onRequest", async (req) => {
        req.userId = LOCAL_DAEMON_OWNER_ID;
      });
      await app.register(assetsRoutes, { apiOptions: {} });
      void stagingDir;
    });

    afterEach(async () => {
      await app?.close();
    });

    it("streams directly into daemon stagingPath when json arrives before file (no /tmp double-copy)", async () => {
      const boundary = "q4-json-first";
      const payloadBytes = Buffer.from("direct-staged-multipart-bytes");
      const payload = orderedMultipartBody(boundary, [
        {
          kind: "field",
          name: "json",
          value: JSON.stringify({
            name: "clip.txt",
            content_type: "text/plain",
            parent_id: LOCAL_DAEMON_OWNER_ID,
            directory: "Imported/Shots"
          })
        },
        {
          kind: "file",
          name: "file",
          filename: "clip.txt",
          contentType: "text/plain",
          bytes: payloadBytes
        }
      ]);

      const res = await app.inject({
        method: "POST",
        url: "/api/assets",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        payload
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(stageCalls).toHaveLength(1);
      expect(stageCalls[0]).toMatchObject({
        userId: LOCAL_DAEMON_OWNER_ID,
        name: "clip.txt",
        contentType: "text/plain",
        directory: "Imported/Shots"
      });
      expect(commitCalls).toHaveLength(1);
      expect(commitCalls[0]?.handle).toBe("stage-1");
      expect(saveCalls).toHaveLength(0);
      expect(discardCalls).toHaveLength(0);
      expect(stagedBytesByHandle.get("stage-1")?.toString("utf8")).toBe(
        "direct-staged-multipart-bytes"
      );
    });

    it("falls back cleanly to /tmp staging + backend.save when file arrives before json", async () => {
      const boundary = "q4-file-first";
      const payloadBytes = Buffer.from("file-before-json-bytes");
      const payload = orderedMultipartBody(boundary, [
        {
          kind: "file",
          name: "file",
          filename: "late.txt",
          contentType: "text/plain",
          bytes: payloadBytes
        },
        {
          kind: "field",
          name: "json",
          value: JSON.stringify({
            name: "late.txt",
            content_type: "text/plain",
            parent_id: LOCAL_DAEMON_OWNER_ID
          })
        }
      ]);

      const res = await app.inject({
        method: "POST",
        url: "/api/assets",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        payload
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(stageCalls).toHaveLength(0);
      expect(commitCalls).toHaveLength(0);
      expect(saveCalls).toHaveLength(1);
      expect(saveCalls[0]).toMatchObject({
        userId: LOCAL_DAEMON_OWNER_ID,
        name: "late.txt",
        contentType: "text/plain",
        directory: "Imported",
        source: { kind: "file", localPath: expect.any(String) }
      });
    });

    it("discards the direct-staged handle when upload exceeds max bytes", async () => {
      vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "8");
      const boundary = "q4-oversize";
      const payload = orderedMultipartBody(boundary, [
        {
          kind: "field",
          name: "json",
          value: JSON.stringify({
            name: "huge.txt",
            content_type: "text/plain",
            parent_id: LOCAL_DAEMON_OWNER_ID
          })
        },
        {
          kind: "file",
          name: "file",
          filename: "huge.txt",
          contentType: "text/plain",
          bytes: Buffer.alloc(64, 65)
        }
      ]);

      const res = await app.inject({
        method: "POST",
        url: "/api/assets",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        payload
      });

      expect(res.statusCode).toBe(413);
      expect(stageCalls).toHaveLength(1);
      expect(commitCalls).toHaveLength(0);
      expect(discardCalls).toEqual([
        { userId: LOCAL_DAEMON_OWNER_ID, handle: "stage-1" }
      ]);
    });
  });

  describe("POST /api/assets/replace on WorkspaceAssetBackend (no longer 501)", () => {
    it("preserves the first audio edit against a stale editor on both HTTP and memory hosts", async () => {
      const workspace = createLocalWorkspace(join(tmpRoot, "personal"));
      storageMocks.adapter = new FileStorageAdapter(join(tmpRoot, "storage"));
      setProjectFolderResolver(async () => ({ ok: true, projectId: "default", workspace }));
      const backend = new WorkspaceAssetBackend();
      setAssetBackendResolver(() => backend);
      const source = makeAudioSample(8000, [new Float32Array([0.75, 0.25, -0.5, 0])]);
      const edited = reverseRange(source, 0, 4);
      const stale = silenceRange(source, 0, 2);
      const bytes = encodeWav(source);
      const original = await backend.save({
        userId: "user-1",
        projectId: "default",
        name: "voice.wav",
        contentType: "audio/wav",
        source: { kind: "bytes", bytes: new Uint8Array(bytes) }
      });
      const app = Fastify();
      app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body)
      );
      app.addHook("onRequest", async (req) => {
        expect(req.headers.authorization).toBe("Bearer user-1");
        req.userId = "user-1";
      });
      await app.register(assetsRoutes, { apiOptions: {} });
      const server = createServerHost({
        baseUrl: "https://editor.test",
        getToken: () => "user-1",
        async fetch(input, init) {
          const req = new Request(input, init);
          const res = await app.inject({
            method: "POST",
            url: new URL(req.url).pathname,
            headers: Object.fromEntries(req.headers),
            payload: Buffer.from(await req.arrayBuffer())
          });
          return new Response(res.body, { status: res.statusCode });
        }
      });
      const memory = createMemoryHost({
        media: [{
          id: original.id,
          name: "voice.wav",
          file: new Blob([bytes], { type: "audio/wav" })
        }]
      });
      try {
        for (const host of [server, memory]) {
          const revision = host === server ? original.updated_at : (await memory.media.get(original.id)).updated_at;
          if (!revision) {
            throw new Error("Missing audio revision");
          }
          const saved = await saveAudioSample(host.media, original.id, edited, revision);
          expect(saved).toMatchObject({ id: original.id, content_type: "audio/wav" });
          const nextRevision = saved.updated_at;
          if (!nextRevision || nextRevision === revision) {
            throw new Error("Audio save did not advance the revision");
          }
          await expect(saveAudioSample(host.media, original.id, stale, revision))
            .rejects.toMatchObject({ conflictCode: "revision_conflict", status: 409 });
          const read = async () => {
            if (host === memory) {
              return new Uint8Array(await memory.media.readBytes(`asset://${original.id}`));
            }
            const stored = await backend.readBytes({ userId: "user-1", id: original.id });
            return stored?.bytes && new Uint8Array(stored.bytes);
          };
          expect(await read()).toEqual(new Uint8Array(encodeWav(edited)));

          // Two new editors race from the acknowledged version. Either can win.
          const drafts = [source, stale];
          const outcomes = await Promise.allSettled(drafts.map((sample) =>
            saveAudioSample(host.media, original.id, sample, nextRevision)
          ));
          expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
          expect(outcomes.find((result) => result.status === "rejected"))
            .toMatchObject({ reason: { conflictCode: "revision_conflict", status: 409 } });
          const winner = outcomes.findIndex((result) => result.status === "fulfilled");
          expect(await read()).toEqual(new Uint8Array(encodeWav(drafts[winner])));
        }
      } finally {
        memory.dispose();
        server.dispose();
        await app.close();
      }
    });

    it("replaces asset bytes over HTTP on WorkspaceAssetBackend and honors expected_updated_at CAS", async () => {
      const storageDir = join(tmpRoot, "storage");
      const projectDir = join(tmpRoot, "personal");
      storageMocks.adapter = new FileStorageAdapter(storageDir);
      setProjectFolderResolver(async () => ({
        ok: true,
        projectId: "default",
        workspace: createLocalWorkspace(projectDir)
      }));

      const workspaceBackend = new WorkspaceAssetBackend();
      setAssetBackendResolver(() => workspaceBackend);
      await Project.create({
        id: "proj-nested",
        user_id: "user-1",
        name: "Nested Project"
      });

      const original = await workspaceBackend.save({
        userId: "user-1",
        projectId: "default",
        name: "notes.txt",
        contentType: "text/plain",
        directory: "Imported",
        source: { kind: "bytes", bytes: new TextEncoder().encode("v1 bytes") }
      });

      const app = Fastify();
      app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body)
      );
      app.addHook("onRequest", async (req) => {
        req.userId = "user-1";
      });
      await app.register(assetsRoutes, { apiOptions: {} });

      try {
        const boundary = "replace-ws-test";
        const body = orderedMultipartBody(boundary, [
          {
            kind: "field",
            name: "json",
            value: JSON.stringify({
              replace_id: original.id,
              name: "notes.txt",
              content_type: "text/plain",
              parent_id: "user-1",
              expected_updated_at: original.updated_at
            })
          },
          {
            kind: "file",
            name: "file",
            filename: "notes.txt",
            contentType: "text/plain",
            bytes: Buffer.from("v2 replaced bytes")
          }
        ]);

        const res = await app.inject({
          method: "POST",
          url: "/api/assets/replace",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          payload: body
        });

        expect(res.statusCode, res.body).toBe(200);
        const json = res.json() as { id: string; size: number };
        expect(json.id).toBe(original.id);
        expect(json.size).toBe(Buffer.byteLength("v2 replaced bytes"));

        const readBack = await workspaceBackend.readBytes({
          userId: "user-1",
          id: original.id
        });
        expect(new TextDecoder().decode(readBack?.bytes)).toBe("v2 replaced bytes");

        // Stale expected_updated_at returns 409 Conflict cleanly.
        const stale = await app.inject({
          method: "POST",
          url: "/api/assets/replace",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          payload: body
        });
        expect(stale.statusCode).toBe(409);
      } finally {
        await app.close();
      }
    });

    it("supports /api/assets/replace on cloud/non-local FormData requests too", async () => {
      const mem = new InMemoryStorageAdapter();
      storageMocks.adapter = mem;
      const projectDir = join(tmpRoot, "cloud-project");
      setProjectFolderResolver(async () => ({
        ok: true,
        projectId: "default",
        workspace: createLocalWorkspace(projectDir)
      }));

      const workspaceBackend = new WorkspaceAssetBackend();
      setAssetBackendResolver(() => workspaceBackend);
      await Project.create({
        id: "proj-nested",
        user_id: "user-1",
        name: "Nested Project"
      });

      const original = await workspaceBackend.save({
        userId: "user-cloud",
        projectId: "default",
        name: "draft.txt",
        contentType: "text/plain",
        directory: "Imported",
        source: { kind: "bytes", bytes: new TextEncoder().encode("old") }
      });

      const form = new FormData();
      form.append(
        "json",
        JSON.stringify({
          replace_id: original.id,
          name: "draft.txt",
          content_type: "text/plain",
          parent_id: "user-cloud"
        })
      );
      form.append("file", new File(["new cloud content"], "draft.txt", { type: "text/plain" }));

      const res = await handleAssetsRoot(
        new Request("http://localhost/api/assets/replace", {
          method: "POST",
          headers: { "x-user-id": "user-cloud" },
          body: form
        }),
        {}
      );
      expect(res.status).toBe(200);
      const readBack = await workspaceBackend.readBytes({
        userId: "user-cloud",
        id: original.id
      });
      expect(new TextDecoder().decode(readBack?.bytes)).toBe("new cloud content");
    });
  });

  describe("AssetBackendError mapping on tRPC assets router", () => {
    it("maps in_use, conflict, not_found, validation, forbidden, payload_too_large, and unsupported to exact tRPC codes (TS-31)", async () => {
      const cases: Array<{ error: Error; code: string }> = [
        { error: new AssetInUseError("Referenced by storyboard"), code: "CONFLICT" },
        { error: new AssetConflictError("Stale updated_at"), code: "CONFLICT" },
        { error: new AssetNotFoundError("Missing asset"), code: "NOT_FOUND" },
        { error: new AssetValidationError("Invalid name"), code: "BAD_REQUEST" },
        { error: new AssetForbiddenError("System preset"), code: "FORBIDDEN" },
        { error: new AssetPayloadTooLargeError("Over upload cap", 1024), code: "PAYLOAD_TOO_LARGE" },
        { error: new AssetUnsupportedError("Unsupported on cloud"), code: "FORBIDDEN" }
      ];

      for (const { error, code } of cases) {
        setAssetBackendResolver(
          () =>
            ({
              kind: "workspace",
              async delete() {
                throw error;
              }
            }) as unknown as AssetBackend
        );
        const caller = createCaller(makeTrpcContext("user-1"));
        await expect(caller.assets.delete({ id: "a".repeat(32) })).rejects.toMatchObject({
          code
        });
      }
    });
  });

  describe("ASTRA-ASSET-TS-2, TS-15, TS-16, TS-21, TS-29, TS-31 regressions", () => {
    it("TS-21: connectServerAssetBackend defaults start to true and forwards daemonArgs for §6.5 retire upgrade handoff", async () => {
      let seenOptions: Record<string, unknown> | undefined;
      const connect = vi.fn(async (opts: Record<string, unknown>) => {
        seenOptions = opts;
        throw new AssetUnsupportedError("Daemon lacks assets.unified.v1");
      });

      const handle = await connectServerAssetBackend({
        database: join(tmpRoot, "nodetool.sqlite3"),
        daemonArgs: ["--data-dir", tmpRoot],
        connect: connect as never
      });

      expect(handle.mode).toBe("workspace_fallback");
      expect(seenOptions?.["start"]).toBe(true);
      expect(seenOptions?.["daemonArgs"]).toEqual(["--data-dir", tmpRoot]);
      await handle.close();
    });

    it("TS-2: multi-tenant server denies externalImportConfig and createExternal even on local SQLite", async () => {
      setExternalAssetsSingleUserLocal(false);
      const callerOwner = createCaller(makeTrpcContext(LOCAL_DAEMON_OWNER_ID));
      const callerOther = createCaller(makeTrpcContext("user-2"));

      expect((await callerOwner.assets.externalImportConfig()).enabled).toBe(false);
      expect((await callerOther.assets.externalImportConfig()).enabled).toBe(false);
      await expect(
        callerOwner.assets.createExternal({
          path: join(tmpRoot, "outside.mp4"),
          name: "outside.mp4",
          content_type: "video/mp4",
          parent_id: LOCAL_DAEMON_OWNER_ID
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("TS-15 & TS-16: rejects duplicate json/asset multipart fields (discarding staged handle) and malformed expected_updated_at with HTTP 400", async () => {
      const storageDir = join(tmpRoot, "storage-dup");
      storageMocks.adapter = new FileStorageAdapter(storageDir);
      const discardCalls: string[] = [];
      let stageCount = 0;

      setAssetBackendResolver(
        () =>
          ({
            kind: "daemon",
            async stage() {
              stageCount += 1;
              const handle = `dup-stage-${stageCount}`;
              const stagingPath = join(tmpRoot, `${handle}.part`);
              await writeFile(stagingPath, new Uint8Array(0));
              return { handle, assetId: "e".repeat(32), stagingPath };
            },
            async discardStaged(args: { handle: string }) {
              discardCalls.push(args.handle);
            },
            async commitStaged() {
              throw new Error("commitStaged must not run on duplicate/malformed metadata");
            }
          }) as unknown as AssetBackend
      );

      const app = Fastify();
      app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body)
      );
      app.addHook("onRequest", async (req) => {
        req.userId = LOCAL_DAEMON_OWNER_ID;
      });
      await app.register(assetsRoutes, { apiOptions: {} });

      try {
        // TS-15: duplicate json + asset metadata parts on direct-staged upload.
        const dupBoundary = "ts15-dup";
        const dupPayload = orderedMultipartBody(dupBoundary, [
          {
            kind: "field",
            name: "json",
            value: JSON.stringify({
              name: "a.txt",
              content_type: "text/plain",
              parent_id: LOCAL_DAEMON_OWNER_ID
            })
          },
          {
            kind: "file",
            name: "file",
            filename: "a.txt",
            contentType: "text/plain",
            bytes: Buffer.from("hello")
          },
          {
            kind: "field",
            name: "asset",
            value: JSON.stringify({
              name: "evil.txt",
              content_type: "text/plain",
              parent_id: LOCAL_DAEMON_OWNER_ID
            })
          }
        ]);
        const dupRes = await app.inject({
          method: "POST",
          url: "/api/assets",
          headers: { "content-type": `multipart/form-data; boundary=${dupBoundary}` },
          payload: dupPayload
        });
        expect(dupRes.statusCode).toBe(400);
        expect(discardCalls).toEqual(["dup-stage-1"]);

        // TS-16: malformed expected_updated_at (number instead of string) MUST fail 400, not silently drop CAS.
        const badCasBoundary = "ts16-bad-cas";
        const badCasPayload = orderedMultipartBody(badCasBoundary, [
          {
            kind: "field",
            name: "json",
            value: JSON.stringify({
              replace_id: "e".repeat(32),
              name: "a.txt",
              content_type: "text/plain",
              parent_id: LOCAL_DAEMON_OWNER_ID,
              expected_updated_at: 12345
            })
          },
          {
            kind: "file",
            name: "file",
            filename: "a.txt",
            contentType: "text/plain",
            bytes: Buffer.from("hello")
          }
        ]);
        const badCasRes = await app.inject({
          method: "POST",
          url: "/api/assets/replace",
          headers: { "content-type": `multipart/form-data; boundary=${badCasBoundary}` },
          payload: badCasPayload
        });
        expect(badCasRes.statusCode).toBe(400);
      } finally {
        await app.close();
      }
    });

    it("TS-29: resources.list for kind='asset' includes nested project assets and respects limit", async () => {
      const storageDir = join(tmpRoot, "storage-res");
      const projectDir = join(tmpRoot, "project-res");
      storageMocks.adapter = new FileStorageAdapter(storageDir);
      setProjectFolderResolver(async () => ({
        ok: true,
        projectId: "proj-nested",
        workspace: createLocalWorkspace(projectDir)
      }));

      const workspaceBackend = new WorkspaceAssetBackend();
      setAssetBackendResolver(() => workspaceBackend);
      await Project.create({
        id: "proj-nested",
        user_id: "user-1",
        name: "Nested Project"
      });

      await workspaceBackend.save({
        userId: "user-1",
        projectId: "proj-nested",
        name: "deep-1.png",
        contentType: "image/png",
        directory: "Imported/Shots/A",
        source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) }
      });
      await workspaceBackend.save({
        userId: "user-1",
        projectId: "proj-nested",
        name: "deep-2.png",
        contentType: "image/png",
        directory: "Imported/Shots/B",
        source: { kind: "bytes", bytes: new Uint8Array([4, 5, 6]) }
      });

      const caller = createCaller(makeTrpcContext("user-1"));
      const all = await caller.resources.list({
        kind: "asset",
        projectId: "proj-nested",
        limit: 10
      });
      expect(all.map((item) => item.name).sort()).toEqual([
        "deep-1.png",
        "deep-2.png"
      ]);

      const capped = await caller.resources.list({
        kind: "asset",
        projectId: "proj-nested",
        limit: 1
      });
      expect(capped).toHaveLength(1);
    });

    it("CARBON-ASSET-TS-5: handleAssetsRoot returns HTTP 400 on invalid JSON, rejects non-object FormData json, and accepts null optional fields", async () => {
      const storageDir = join(tmpRoot, "storage-ts5");
      const projectDir = join(tmpRoot, "project-ts5");
      storageMocks.adapter = new FileStorageAdapter(storageDir);
      setProjectFolderResolver(async () => ({
        ok: true,
        projectId: "proj-ts5",
        workspace: createLocalWorkspace(projectDir)
      }));
      const workspaceBackend = new WorkspaceAssetBackend();
      setAssetBackendResolver(() => workspaceBackend);

      // 1. Malformed JSON field type returns HTTP 400 (not uncaught ZodError HTTP 500!).
      const badJsonReq = new Request("http://localhost/api/assets", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-user-id": LOCAL_DAEMON_OWNER_ID
        },
        body: JSON.stringify({
          name: 123,
          content_type: "text/plain",
          parent_id: LOCAL_DAEMON_OWNER_ID
        })
      });
      const badJsonRes = await handleAssetsRoot(badJsonReq, {});
      expect(badJsonRes.status).toBe(400);

      // 2. Non-object FormData `json` field (`[1,2,3]`) returns HTTP 400 instead of coercing to `{}`.
      const badFd = new FormData();
      badFd.set("json", "[1,2,3]");
      badFd.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
      const badFdReq = new Request("http://localhost/api/assets", {
        method: "POST",
        headers: { "x-user-id": LOCAL_DAEMON_OWNER_ID },
        body: badFd
      });
      const badFdRes = await handleAssetsRoot(badFdReq, {});
      expect(badFdRes.status).toBe(400);

      // 3. Valid `null` optional fields (`parent_id: null`, `content_type: null`, `directory: null`) succeed.
      const nullFd = new FormData();
      nullFd.set(
        "json",
        JSON.stringify({
          name: "null-ok.txt",
          parent_id: null,
          content_type: null,
          directory: null
        })
      );
      nullFd.set("file", new File(["ok"], "null-ok.txt", { type: "text/plain" }));
      const nullFdReq = new Request("http://localhost/api/assets", {
        method: "POST",
        headers: { "x-user-id": LOCAL_DAEMON_OWNER_ID },
        body: nullFd
      });
      const nullFdRes = await handleAssetsRoot(nullFdReq, {});
      expect(nullFdRes.status).toBe(200);
      const created = (await nullFdRes.json()) as { name: string };
      expect(created.name).toBe("null-ok.txt");
    });

    it("CARBON-ASSET-TS-7: WebSocket set_local_paths enforces externalAssetsAvailable(session.userId) for R8", async () => {
      const storageDir = join(tmpRoot, "storage-ts7");
      storageMocks.adapter = new FileStorageAdapter(storageDir);
      setExternalAssetsSingleUserLocal(true);

      const makeRouter = (userId: string) => {
        let localPaths = false;
        const router = new CommandRouter({
          session: { userId, appSession: null } as never,
          host: {
            setLocalPaths: (enabled: boolean) => {
              localPaths = enabled;
            }
          } as never,
          jobs: { resolveJobControl: () => null, activeJobIds: () => [] } as never
        } as never);
        return { router, getLocalPaths: () => localPaths };
      };

      try {
        const owner = makeRouter(LOCAL_DAEMON_OWNER_ID);
        const ownerRes = await owner.router.handle("set_local_paths", {
          enabled: true
        });
        expect(ownerRes).toMatchObject({ local_paths: true });
        expect(owner.getLocalPaths()).toBe(true);

        const nonOwner = makeRouter("user-2");
        const nonOwnerRes = await nonOwner.router.handle("set_local_paths", {
          enabled: true
        });
        expect(nonOwnerRes).toMatchObject({ local_paths: false });
        expect(nonOwner.getLocalPaths()).toBe(false);
      } finally {
        setExternalAssetsSingleUserLocal(null);
      }
    });
  });
});
