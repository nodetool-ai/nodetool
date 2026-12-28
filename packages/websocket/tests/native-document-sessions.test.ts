import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@nodetool-ai/daemon-client";
import type {
  ActiveNativeDocumentSession,
  AssetDraftDaemon,
  DocumentServiceKind,
  DraftRegistrationDaemon,
  NativeAssetDraftDaemon
} from "@nodetool-ai/document-services/native-session";
import { DRAFT_ASSETS_CAPABILITY } from "@nodetool-ai/document-services/native-session";
import {
  AmbiguousResourceIdError,
  DocumentCollaborator,
  ModelObserver,
  Script,
  Storyboard,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import { isDocumentSaveRefusal } from "@nodetool-ai/document-services/save-rules";
import {
  DocumentSessionAccessError,
  createNativeDocumentSessionManager
} from "../src/lib/native-document-sessions.js";

// Compile-time guarantee: real `DaemonClient` satisfies the structural daemon
// contracts declared in `@nodetool-ai/service-runtime` and `native-session`.
type AssertAssignable<T, U extends T> = [T, U] extends [unknown, unknown] ? true : never;
const _daemonDraftCompatibility: AssertAssignable<DraftRegistrationDaemon, DaemonClient> = true;
const _daemonAssetDraftCompatibility: AssertAssignable<AssetDraftDaemon, DaemonClient> = true;
const _daemonNativeDraftCompatibility: AssertAssignable<NativeAssetDraftDaemon, DaemonClient> = true;
void _daemonDraftCompatibility;
void _daemonAssetDraftCompatibility;
void _daemonNativeDraftCompatibility;

const LOCAL_BINARY = resolve(
  import.meta.dirname,
  `../../../native/timeline/build-document-service/timeline-document-service${process.platform === "win32" ? ".exe" : ""}`
);
const HAS_LOCAL_BINARY = existsSync(LOCAL_BINARY);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("NativeDocumentSessionManager", () => {
  beforeEach(() => initTestDb());

  afterEach(() => {
    ModelObserver.clear();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back cleanly when the native binary is unavailable (cloud/Docker/--omit=optional)", async () => {
    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: "default",
      name: "Cloud Timeline",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const missing = join(makeTempDir("nt-ws-missing-"), "missing-doc-service");
    const manager = createNativeDocumentSessionManager({ binary: missing });

    expect(await manager.status()).toEqual({
      available: false,
      binaryPath: null,
      reason: "binary_unavailable",
      invalidReason: "invalid_override",
      error: expect.stringContaining(missing)
    });

    // Accepts a 12-character short ID prefix and resolves to the canonical full ID.
    const opened = await manager.open({
      userId: "u1",
      kind: "timeline",
      documentId: seq.id.slice(0, 12)
    });
    expect(opened).toEqual({
      mode: "fallback",
      reason: "binary_unavailable",
      error: expect.stringContaining(missing),
      kind: "timeline",
      documentId: seq.id,
      baseUpdatedAt: seq.updated_at
    });
    expect(manager.activeCount).toBe(0);
  });

  it("OP-ARCH-22: declares @nodetool-ai/service-runtime as an optional peer + devDependency and degrades gracefully when absent", async () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    expect(manifest.dependencies?.["@nodetool-ai/service-runtime"]).toBeUndefined();
    expect(manifest.optionalDependencies?.["@nodetool-ai/service-runtime"]).toBeUndefined();
    expect(manifest.peerDependencies?.["@nodetool-ai/service-runtime"]).toBe("*");
    expect(manifest.peerDependenciesMeta?.["@nodetool-ai/service-runtime"]).toEqual({
      optional: true
    });
    expect(manifest.devDependencies?.["@nodetool-ai/service-runtime"]).toBe("*");

    vi.resetModules();
    try {
      vi.doMock("@nodetool-ai/service-runtime", () => {
        throw Object.assign(
          new Error(
            "Cannot find package '@nodetool-ai/service-runtime' imported from native-session.js"
          ),
          { code: "ERR_MODULE_NOT_FOUND" }
        );
      });
      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "1",
        project_id: "default",
        name: "Optional Peer Fallback",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
        welcome: { capabilities: [DRAFT_ASSETS_CAPABILITY] },
        capabilities: new Set([DRAFT_ASSETS_CAPABILITY]),
        connected: true,
        onReconnect: () => () => {},
        async call() {
          return { result: { ok: true } };
        }
      };

      const manager = freshMod.createNativeDocumentSessionManager({
        getDaemonClient: () => daemon
      });

      const status = await manager.status();
      expect(status.available).toBe(false);
      expect(status.binaryPath).toBeNull();
      expect(status.reason).toBe("binary_unavailable");

      const opened = await manager.open({
        userId: "1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("fallback");
      if (opened.mode === "fallback") {
        expect(opened.reason).toBe("binary_unavailable");
        expect(opened.documentId).toBe(seq.id);
      }

      const draft = await manager.openDraftProtection({
        userId: "1",
        draftId: "missing-peer-draft",
        kind: "storyboard",
        document: { shots: [] }
      });
      expect(draft.active).toBe(false);
      expect(draft.protected).toBe(false);
      expect(manager.activeCount).toBe(0);
    } finally {
      vi.doUnmock("@nodetool-ai/service-runtime");
      vi.resetModules();
    }
  });

  it("refuses unauthorized or foreign users before launching or falling back", async () => {
    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: "default",
      name: "Private Timeline",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const manager = createNativeDocumentSessionManager({
      binary: join(makeTempDir("nt-ws-auth-"), "missing")
    });

    await expect(
      manager.open({
        userId: "u2",
        kind: "timeline",
        documentId: seq.id
      })
    ).rejects.toBeInstanceOf(DocumentSessionAccessError);
  });

  it("manages standalone daemon draft protection with graceful fallback and closeAll cleanup", async () => {
    const calls: string[] = [];
    const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
      welcome: { capabilities: [DRAFT_ASSETS_CAPABILITY] },
      capabilities: new Set([DRAFT_ASSETS_CAPABILITY]),
      connected: true,
      onReconnect: () => () => {},
      async call(method, _params, _payload, options) {
        options?.assertWelcome?.(this.welcome);
        calls.push(method);
        return { result: { ok: true } };
      }
    };

    const manager = createNativeDocumentSessionManager({
      getDaemonClient: (userId) => (userId === "1" ? daemon : null)
    });

    // Non-owner user degrades gracefully to a no-op draft handle.
    const fallbackDraft = await manager.openDraftProtection({
      userId: "2",
      draftId: "d-other",
      kind: "storyboard",
      document: { shots: [] }
    });
    expect(fallbackDraft.active).toBe(false);
    expect(fallbackDraft.protected).toBe(false);
    expect(manager.activeCount).toBe(0);

    // Local daemon owner registers and tracks active protection until closeAll().
    const activeDraft = await manager.openDraftProtection({
      userId: "1",
      draftId: "d-owner",
      kind: "storyboard",
      document: { shots: [{ id: "s1" }] }
    });
    expect(activeDraft.active).toBe(true);
    expect(activeDraft.protected).toBe(true);
    expect(manager.activeCount).toBe(1);

    await activeDraft.update({ shots: [{ id: "s1" }, { id: "s2" }] });
    await manager.closeAll();
    expect(manager.activeCount).toBe(0);
    expect(activeDraft.protected).toBe(false);
    expect(calls).toEqual([
      "documents.draft.register",
      "documents.draft.register",
      "documents.draft.release"
    ]);
  });

  it("CA2/OP5: rejects invalid document kind before authorization or filesystem writes", async () => {
    const script = await Script.create<Script>({
      user_id: "u1",
      project_id: "default",
      name: "Guard Script",
      document: JSON.stringify({ cast: [], sections: [] })
    });
    const sessionRoot = makeTempDir("nt-ws-ca2-root-");
    const manager = createNativeDocumentSessionManager({
      binary: process.execPath,
      sessionRootDir: sessionRoot
    });

    await expect(
      manager.open({
        userId: "u1",
        kind: "../escape" as unknown as DocumentServiceKind,
        documentId: script.id
      })
    ).rejects.toThrow(/document kind/i);
    expect(existsSync(join(sessionRoot, "..", "escape.seed.json"))).toBe(false);
    expect(readdirSync(sessionRoot)).toEqual([]);
  });

  it("CA5: retries native-session module loading after a transient import failure", async () => {
    vi.resetModules();
    let attempts = 0;
    try {
      vi.doMock("@nodetool-ai/document-services/native-session", async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient loader failure");
        }
        return {
          probeNativeDocumentService: ({ binary }: { binary?: string }) => ({
            available: Boolean(binary),
            binaryPath: binary ?? null,
            reason: binary ? "available" : "binary_unavailable"
          }),
          openNativeDocumentSession: async () => ({
            available: false,
            binaryPath: null,
            reason: "binary_unavailable"
          }),
          openNativeAssetDraft: async () => ({
            active: true,
            get protected() {
              return true;
            },
            async update() {},
            async release() {}
          })
        };
      });
      const freshMod = await import("../src/lib/native-document-sessions.js");
      const manager = freshMod.createNativeDocumentSessionManager({ binary: process.execPath });

      // First call hits transient failure and falls back without permanently caching null.
      expect(await manager.status()).toEqual({
        available: false,
        binaryPath: null,
        reason: "binary_unavailable"
      });
      expect(attempts).toBe(1);

      // Subsequent calls retry and succeed for both status() and daemon-only openDraftProtection().
      expect(await manager.status()).toEqual({
        available: true,
        binaryPath: process.execPath,
        reason: "available"
      });
      const draft = await manager.openDraftProtection({
        userId: "u1",
        draftId: "retry-draft",
        kind: "storyboard",
        document: { shots: [] }
      });
      expect(draft.active).toBe(true);
      expect(draft.protected).toBe(true);
      await draft.release();
      expect(attempts).toBe(2);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CA9: tracks pending open(), openDraftProtection(), and destroySession() across closeAll()", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-ca9-");
    let resolveDraftStart!: () => void;
    let draftStarted!: () => void;
    let resolveStandaloneStart!: () => void;
    let standaloneStarted!: () => void;
    let resolveNativeRelease!: () => void;
    let nativeReleaseCalled = 0;
    let sessionDraftReleaseCalled = 0;
    let standaloneReleaseCalled = 0;
    let releaseStarted!: () => void;

    const draftStartGate = new Promise<void>((r) => {
      resolveDraftStart = r;
    });
    const draftStartedPromise = new Promise<void>((r) => {
      draftStarted = r;
    });
    const standaloneStartGate = new Promise<void>((r) => {
      resolveStandaloneStart = r;
    });
    const standaloneStartedPromise = new Promise<void>((r) => {
      standaloneStarted = r;
    });
    const nativeReleaseGate = new Promise<void>((r) => {
      resolveNativeRelease = r;
    });
    const releaseStartedPromise = new Promise<void>((r) => {
      releaseStarted = r;
    });

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12345,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {
              nativeReleaseCalled += 1;
              releaseStarted();
              await nativeReleaseGate;
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async ({ draftId }: { draftId: string }) => {
          if (draftId.startsWith("ws-timeline-")) {
            draftStarted();
            await draftStartGate;
            return {
              active: true,
              get protected() {
                return true;
              },
              async update() {},
              async release() {
                sessionDraftReleaseCalled += 1;
              }
            };
          }
          standaloneStarted();
          await standaloneStartGate;
          return {
            active: true,
            get protected() {
              return true;
            },
            async update() {},
            async release() {
              standaloneReleaseCalled += 1;
            }
          };
        }
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Shutdown Race",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });

      const openPromise = manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      const standalonePromise = manager.openDraftProtection({
        userId: "u1",
        draftId: "pending-standalone",
        kind: "storyboard",
        document: { shots: [] }
      });

      await Promise.all([draftStartedPromise, standaloneStartedPromise]);
      expect(manager.activeCount).toBe(2);

      let closeAllResolved = false;
      const rawClose1 = manager.closeAll();
      const rawClose2 = manager.closeAll();
      expect(rawClose1).toBe(rawClose2);
      const close1 = rawClose1.then(() => {
        closeAllResolved = true;
      });
      const close2 = rawClose2;

      // Still waiting on pending opens.
      await new Promise((r) => setTimeout(r, 15));
      expect(closeAllResolved).toBe(false);

      resolveDraftStart();
      resolveStandaloneStart();
      await Promise.race([
        releaseStartedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("closeAll did not release late session")), 250)
        )
      ]);
      expect(closeAllResolved).toBe(false);

      await expect(standalonePromise).rejects.toThrow(/closing/i);
      resolveNativeRelease();
      await expect(openPromise).rejects.toThrow(/closing/i);
      await Promise.all([close1, close2]);
      expect(closeAllResolved).toBe(true);
      expect(manager.activeCount).toBe(0);
      expect(nativeReleaseCalled).toBe(1);
      expect(sessionDraftReleaseCalled).toBe(1);
      expect(standaloneReleaseCalled).toBe(1);
      expect(readdirSync(sessionRoot)).toEqual([]);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CA9: concurrent closeAll() awaits an already-in-flight destroySession()", async () => {
    vi.resetModules();
    let resolveRelease!: () => void;
    let releaseStarted!: () => void;
    const releaseGate = new Promise<void>((r) => {
      resolveRelease = r;
    });
    const releaseStartedPromise = new Promise<void>((r) => {
      releaseStarted = r;
    });

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12346,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {
              releaseStarted();
              await releaseGate;
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: false,
          reason: "no_daemon",
          get protected() {
            return false;
          },
          async update() {},
          async release() {}
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Inflight Destroy",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: makeTempDir("nt-ws-ca9-destroy-")
      });
      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const closeSessionPromise = manager.close(opened.sessionId, "u1");
      await releaseStartedPromise;
      expect(manager.activeCount).toBe(1);

      let closeAllDone = false;
      const closeAllPromise = manager.closeAll().then(() => {
        closeAllDone = true;
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(closeAllDone).toBe(false);

      resolveRelease();
      await Promise.all([closeSessionPromise, closeAllPromise]);
      expect(closeAllDone).toBe(true);
      expect(manager.activeCount).toBe(0);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CA10: removes session, releases draft, and cleans tempDir on unexpected disconnect and close race", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-ca10-");
    let triggerDisconnect!: () => void;
    let draftReleases = 0;
    let nativeReleases = 0;

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) => {
          const disconnected = new Promise<void>((r) => {
            triggerDisconnect = r;
          });
          return {
            available: true,
            binaryPath: process.execPath,
            kind,
            disconnected,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12347,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {
              nativeReleases += 1;
              await new Promise((r) => setTimeout(r, 10));
            }
          } satisfies ActiveNativeDocumentSession;
        },
        openNativeAssetDraft: async () => ({
          active: true,
          get protected() {
            return true;
          },
          async update() {},
          async release() {
            draftReleases += 1;
          }
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Crash Recovery",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });
      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      // First, unexpected native disconnect without any explicit close().
      triggerDisconnect();
      await new Promise((r) => setTimeout(r, 30));
      expect(manager.get(opened.sessionId, "u1")).toBeNull();
      expect(manager.activeCount).toBe(0);
      expect(draftReleases).toBe(1);
      expect(nativeReleases).toBe(1);
      expect(readdirSync(sessionRoot)).toEqual([]);

      // Second, race between unexpected disconnect and explicit close() is idempotent.
      const opened2 = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened2.mode).toBe("native");
      if (opened2.mode !== "native") return;
      triggerDisconnect();
      await manager.close(opened2.sessionId, "u1");
      await manager.closeAll();
      expect(manager.get(opened2.sessionId, "u1")).toBeNull();
      expect(manager.activeCount).toBe(0);
      expect(draftReleases).toBe(2);
      expect(nativeReleases).toBe(2);
      expect(readdirSync(sessionRoot)).toEqual([]);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CA11: prevents duplicate draftId collisions from evicting another live handle", async () => {
    const store = new Map<string, string>();
    const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
      welcome: { capabilities: [DRAFT_ASSETS_CAPABILITY] },
      capabilities: new Set([DRAFT_ASSETS_CAPABILITY]),
      connected: true,
      onReconnect: () => () => {},
      async call(method, params, payload, options) {
        options?.assertWelcome?.(this.welcome);
        const draftId = (params as { draftId: string }).draftId;
        if (method === "documents.draft.register") {
          store.set(draftId, Buffer.from(payload ?? []).toString("utf8"));
        } else if (method === "documents.draft.release") {
          store.delete(draftId);
        }
        return { result: { ok: true } };
      }
    };

    const manager = createNativeDocumentSessionManager({
      getDaemonClient: () => daemon
    });

    const h1 = await manager.openDraftProtection({
      userId: "1",
      draftId: "shared-draft",
      kind: "storyboard",
      document: { shots: [{ id: "a" }] }
    });
    const h2 = await manager.openDraftProtection({
      userId: "1",
      draftId: "shared-draft",
      kind: "storyboard",
      document: { shots: [{ id: "b" }] }
    });

    expect(store.size).toBe(2);
    await h1.release();
    expect(store.size).toBe(1);
    expect([...store.values()]).toEqual([JSON.stringify({ shots: [{ id: "b" }] })]);
    await h2.release();
    expect(store.size).toBe(0);
  });

  it("CA12: resolves 12-hex short document IDs only within the caller's authorized scope", async () => {
    const prefix = "abcdef012345";
    const foreign1 = await TimelineSequence.create<TimelineSequence>({
      id: `${prefix}00000000000000000001`,
      user_id: "other-1",
      project_id: "default",
      name: "Foreign 1",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const foreign2 = await TimelineSequence.create<TimelineSequence>({
      id: `${prefix}00000000000000000002`,
      user_id: "other-2",
      project_id: "default",
      name: "Foreign 2",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    // Viewer-only grant must not count as editor access or trigger ambiguity.
    await DocumentCollaborator.create({
      document_type: "timeline",
      document_id: foreign1.id,
      user_id: "u1",
      role: "viewer",
      invited_by: "other-1"
    });

    const manager = createNativeDocumentSessionManager({
      binary: join(makeTempDir("nt-ws-ca12-"), "missing")
    });

    // 0 authorized matches -> not_found (not AmbiguousResourceIdError).
    await expect(
      manager.open({ userId: "u1", kind: "timeline", documentId: prefix })
    ).rejects.toMatchObject({
      name: "DocumentSessionAccessError",
      code: "not_found"
    });

    // 1 authorized match alongside inaccessible rows -> succeeds with canonical full ID.
    const owned1 = await TimelineSequence.create<TimelineSequence>({
      id: `${prefix}00000000000000000003`,
      user_id: "u1",
      project_id: "default",
      name: "Owned 1",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const opened = await manager.open({ userId: "u1", kind: "timeline", documentId: prefix });
    expect(opened.documentId).toBe(owned1.id);

    // >=2 authorized matches (owned + editor-shared) -> AmbiguousResourceIdError.
    await DocumentCollaborator.create({
      document_type: "timeline",
      document_id: foreign2.id,
      user_id: "u1",
      role: "editor",
      invited_by: "other-2"
    });
    await expect(
      manager.open({ userId: "u1", kind: "timeline", documentId: prefix })
    ).rejects.toBeInstanceOf(AmbiguousResourceIdError);
  });

  it("CA13: refuses caller-supplied baseUpdatedAt that overrides session.baseUpdatedAt", async () => {
    vi.resetModules();
    let saveCalls = 0;
    const seenBaselines: string[] = [];

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12348,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            async saveToProject(opts) {
              saveCalls += 1;
              seenBaselines.push(opts.baseUpdatedAt);
              return {
                row: { id: opts.id, updatedAt: "2026-12-24T09:00:00Z" } as never,
                revision: opts.revision
              };
            },
            async release() {}
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: false,
          reason: "no_daemon",
          get protected() {
            return false;
          },
          async update() {},
          async release() {}
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshSaveRules = await import("@nodetool-ai/document-services/save-rules");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Baseline Guard",
        updated_at: "2026-12-24T08:00:00Z",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: makeTempDir("nt-ws-ca13-")
      });
      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      // Attempting to override the baseline with another editor's newer timestamp must fail.
      await expect(
        manager.save(opened.sessionId, "u1", {
          revision: 1,
          baseUpdatedAt: "2026-12-24T08:30:00Z"
        })
      ).rejects.toSatisfy(
        (err: unknown) => freshSaveRules.isDocumentSaveRefusal(err) && err.status === 409
      );
      expect(saveCalls).toBe(0);
      expect(manager.get(opened.sessionId, "u1")?.baseUpdatedAt).toBe(seq.updated_at);

      // Save with matching (or omitted) baseline succeeds and advances session.baseUpdatedAt.
      const saved = await manager.save(opened.sessionId, "u1", {
        revision: 1,
        baseUpdatedAt: seq.updated_at
      });
      expect(seenBaselines).toEqual([seq.updated_at]);
      expect(saved.updatedAt).toBe("2026-12-24T09:00:00Z");
      expect(manager.get(opened.sessionId, "u1")?.baseUpdatedAt).toBe("2026-12-24T09:00:00Z");
      await manager.closeAll();
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("SOL2-1/CA2-6: closeAll() and destroySession() drain in-flight save() before releasing draft, native session, or tempDir", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-sol2-1-");
    const events: string[] = [];
    let saveStarted!: () => void;
    let releaseSave!: () => void;
    const saveStartedPromise = new Promise<void>((r) => {
      saveStarted = r;
    });
    const saveGate = new Promise<void>((r) => {
      releaseSave = r;
    });

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12350,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            async saveToProject(opts) {
              events.push("save-start");
              saveStarted();
              await saveGate;
              events.push("save-finish");
              return {
                row: { id: opts.id, updatedAt: "2026-12-24T10:00:00Z" } as never,
                revision: opts.revision
              };
            },
            async release() {
              events.push("native-release");
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: true,
          get protected() {
            return !events.includes("draft-release");
          },
          async update() {},
          async release() {
            events.push("draft-release");
          }
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Deferred Save",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });

      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const sessionDirsBeforeSave = readdirSync(sessionRoot);
      expect(sessionDirsBeforeSave).toHaveLength(1);
      const sessionTempDir = join(sessionRoot, sessionDirsBeforeSave[0]!);

      const savePromise = manager.save(opened.sessionId, "u1", { revision: 1 });
      await saveStartedPromise;
      expect(manager.activeCount).toBe(2);

      let closeAllResolved = false;
      const closeAllPromise = manager.closeAll().then(() => {
        closeAllResolved = true;
      });

      // New save requests must be rejected once closing starts.
      await expect(
        manager.save(opened.sessionId, "u1", { revision: 1 })
      ).rejects.toThrow(/closing/i);

      // Give microtasks/timers a chance to settle; shutdown must wait for the in-flight save.
      await new Promise((r) => setTimeout(r, 20));
      expect(closeAllResolved).toBe(false);
      expect(events).toEqual(["save-start"]);
      expect(existsSync(sessionTempDir)).toBe(true);
      expect(manager.activeCount).toBeGreaterThan(0);

      releaseSave();
      const committed = await savePromise;
      expect(committed.updatedAt).toBe("2026-12-24T10:00:00Z");
      await closeAllPromise;

      expect(closeAllResolved).toBe(true);
      expect(events.indexOf("save-finish")).toBeLessThan(events.indexOf("native-release"));
      expect(events.indexOf("save-finish")).toBeLessThan(events.indexOf("draft-release"));
      expect(manager.activeCount).toBe(0);
      expect(readdirSync(sessionRoot)).toEqual([]);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CA2-5/SOL2-4: closes established and late in-flight subscribers before releasing owner, draft, and tempDir", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-ca2-5-");
    const events: string[] = [];
    let subCalls = 0;
    let resolvePendingSub!: () => void;
    let pendingSubStarted!: () => void;
    const pendingSubGate = new Promise<void>((r) => {
      resolvePendingSub = r;
    });
    const pendingSubStartedPromise = new Promise<void>((r) => {
      pendingSubStarted = r;
    });

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12351,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            async subscribe() {
              subCalls += 1;
              const id = subCalls;
              if (id === 2) {
                pendingSubStarted();
                await pendingSubGate;
              }
              return {
                snapshot: {
                  type: "snapshot",
                  kind,
                  revision: 0,
                  history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
                  document: {}
                },
                send() {},
                async next() {
                  throw new Error("Document service disconnected");
                },
                close() {
                  events.push(`sub${id}-close`);
                }
              } as never;
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {
              events.push("native-release");
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: true,
          get protected() {
            return !events.includes("draft-release");
          },
          async update() {},
          async release() {
            events.push("draft-release");
          }
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Subscriber Cleanup",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });

      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const sub1 = await manager.subscribe(opened.sessionId, "u1");
      expect(sub1.snapshot.type).toBe("snapshot");

      const sub2Promise = manager.subscribe(opened.sessionId, "u1");
      await pendingSubStartedPromise;

      let closeResolved = false;
      const closePromise = manager.close(opened.sessionId, "u1").then(() => {
        closeResolved = true;
      });

      // New subscribe after destruction starts must reject.
      await expect(
        manager.subscribe(opened.sessionId, "u1")
      ).rejects.toThrow(/not found|closing/i);

      await new Promise((r) => setTimeout(r, 20));
      expect(closeResolved).toBe(false);
      expect(events).toContain("sub1-close");
      expect(events).not.toContain("native-release");
      expect(events).not.toContain("draft-release");

      resolvePendingSub();
      await expect(sub2Promise).rejects.toThrow(/closing/i);
      await closePromise;

      expect(closeResolved).toBe(true);
      expect(events).toContain("sub2-close");
      expect(events.indexOf("sub1-close")).toBeLessThan(events.indexOf("native-release"));
      expect(events.indexOf("sub2-close")).toBeLessThan(events.indexOf("native-release"));
      expect(events.indexOf("native-release")).toBeLessThan(events.indexOf("draft-release"));
      expect(manager.activeCount).toBe(0);
      expect(readdirSync(sessionRoot)).toEqual([]);
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("CB2-5: non-shared manager.open() launches with --state (no --shared) and terminates child before tempDir removal", async () => {
    if (process.platform === "win32") return;
    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: "default",
      name: "Non-shared Close",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const root = makeTempDir("nt-ws-cb2-5-");
    const sessionRoot = makeTempDir("nt-ws-cb2-5-sessions-");
    const metaPath = join(root, "spawn-meta.json");
    const fakeBin = join(root, "fake-doc-service.mjs");
    writeFileSync(
      fakeBin,
      `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const persistent = args.includes("--state");
const shared = args.includes("--shared");
writeFileSync(${JSON.stringify(metaPath)}, JSON.stringify({ pid: process.pid, args, shared, persistent }));
const token = "tok-" + process.pid;
const server = createServer((socket) => {
  const lines = createInterface({ input: socket });
  if (shared) {
    // Mimic timeline-document-service's 3s idle timer in --shared mode.
    socket.on("close", () => setTimeout(() => server.close(() => process.exit(0)), 3000));
  }
  lines.on("line", (raw) => {
    const req = JSON.parse(raw);
    if (req.op === "open" && req.token === token) {
      socket.write(JSON.stringify({
        type: "snapshot",
        revision: 0,
        savedRevision: 0,
        history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
        document: { tracks: [], clips: [], markers: [] }
      }) + "\\n");
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(JSON.stringify({
    service: "nodetool-document-service",
    protocolVersion: 2,
    kind: "timeline",
    port,
    token,
    persistent
  }) + "\\n");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
      "utf8"
    );
    chmodSync(fakeBin, 0o755);

    const manager = createNativeDocumentSessionManager({
      binary: fakeBin,
      sessionRootDir: sessionRoot
    });

    let spawnedPid: number | null = null;
    try {
      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;
      expect(opened.endpoint.persistent).toBe(true);

      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
        pid: number;
        args: string[];
        shared: boolean;
        persistent: boolean;
      };
      spawnedPid = meta.pid;
      expect(meta.persistent).toBe(true);
      expect(meta.shared).toBe(false);
      expect(meta.args).not.toContain("--shared");
      expect(meta.args).toContain("--state");

      await manager.close(opened.sessionId, "u1");

      // Child process must already be dead before close() returns and removes tempDir.
      let alive = true;
      try {
        process.kill(meta.pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
      spawnedPid = null;
      expect(manager.activeCount).toBe(0);
      expect(readdirSync(sessionRoot)).toEqual([]);
    } finally {
      await manager.closeAll().catch(() => {});
      if (spawnedPid !== null) {
        try {
          process.kill(spawnedPid, "SIGKILL");
        } catch {}
      }
    }
  });

  it("OP56-7: closeAll({ drainSaves: false }) tears down immediately without awaiting in-flight save() and aborts active drain", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-op56-7-");
    const events: string[] = [];
    let saveStarted!: () => void;
    let releaseSave!: () => void;
    const saveStartedPromise = new Promise<void>((r) => {
      saveStarted = r;
    });
    const saveGate = new Promise<void>((r) => {
      releaseSave = r;
    });

    try {
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12352,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            async saveToProject(opts) {
              events.push("save-start");
              saveStarted();
              await saveGate;
              events.push("save-finish");
              return {
                row: { id: opts.id, updatedAt: "2026-12-24T11:00:00Z" } as never,
                revision: opts.revision
              };
            },
            async release() {
              events.push("native-release");
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: true,
          get protected() {
            return !events.includes("draft-release");
          },
          async update() {},
          async release() {
            events.push("draft-release");
          }
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Lock Lost Save",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });

      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const savePromise = manager.save(opened.sessionId, "u1", { revision: 1 });
      await saveStartedPromise;

      // With drainSaves: false (writer.lock lost), closeAll must NOT wait for saveGate.
      await Promise.race([
        manager.closeAll({ drainSaves: false }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("closeAll({ drainSaves: false }) waited for in-flight save")), 200)
        )
      ]);
      expect(events).toEqual(["save-start", "native-release", "draft-release"]);
      expect(readdirSync(sessionRoot)).toEqual([]);

      // Unblock deferred save so no dangling promise remains.
      releaseSave();
      await savePromise;

      // Part B: lock loss arriving after a draining closeAll() already started must unblock it immediately.
      events.length = 0;
      let save2Started!: () => void;
      let releaseSave2!: () => void;
      const save2StartedPromise = new Promise<void>((r) => {
        save2Started = r;
      });
      const save2Gate = new Promise<void>((r) => {
        releaseSave2 = r;
      });
      saveStarted = save2Started;
      const prevGate = saveGate;
      void prevGate;

      const manager2 = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });
      // Re-open with a fresh deferred save by remocking the save gate cleanly.
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12353,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            async saveToProject(opts) {
              events.push("save2-start");
              save2Started();
              await save2Gate;
              events.push("save2-finish");
              return {
                row: { id: opts.id, updatedAt: "2026-12-24T11:05:00Z" } as never,
                revision: opts.revision
              };
            },
            async release() {
              events.push("native2-release");
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: true,
          get protected() {
            return !events.includes("draft2-release");
          },
          async update() {},
          async release() {
            events.push("draft2-release");
          }
        })
      }));
      await manager2.closeAll();

      const freshMod2 = await import("../src/lib/native-document-sessions.js");
      const freshModels2 = await import("@nodetool-ai/models");
      freshModels2.initTestDb();
      const seq2 = await freshModels2.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Lock Lost Mid-Drain",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager3 = freshMod2.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });
      const opened3 = await manager3.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq2.id
      });
      expect(opened3.mode).toBe("native");
      if (opened3.mode !== "native") return;

      const save2Promise = manager3.save(opened3.sessionId, "u1", { revision: 1 });
      await save2StartedPromise;

      let drainingDone = false;
      const drainingClose = manager3.closeAll().then(() => {
        drainingDone = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(drainingDone).toBe(false);

      // Lock loss calls closeAll({ drainSaves: false }) while drainingClose is still waiting.
      await Promise.race([
        Promise.all([drainingClose, manager3.closeAll({ drainSaves: false })]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("closeAll({ drainSaves: false }) failed to abort active drain")), 200)
        )
      ]);
      expect(drainingDone).toBe(true);
      expect(events).toEqual(["save2-start", "native2-release", "draft2-release"]);
      expect(readdirSync(sessionRoot)).toEqual([]);

      releaseSave2();
      await save2Promise;
    } finally {
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("OP56-10: tempDir removal passes retry options and reports failures via onError and logger warning", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-op56-10-");
    const rmCalls: Array<{ path: string; options: unknown }> = [];
    const warnCalls: Array<{ msg: string; meta: unknown }> = [];
    let failRm = false;
    let openBehavior: "ok" | "unavailable" | "draft_throw" = "ok";

    try {
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual = await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          rm: async (target: Parameters<typeof actual.rm>[0], opts?: Parameters<typeof actual.rm>[1]) => {
            rmCalls.push({ path: String(target), options: opts });
            if (failRm) {
              const err = new Error("EBUSY: resource busy or locked") as NodeJS.ErrnoException;
              err.code = "EBUSY";
              throw err;
            }
            return actual.rm(target, opts);
          }
        };
      });
      vi.doMock("@nodetool-ai/config", async (importOriginal) => {
        const actual = await importOriginal<typeof import("@nodetool-ai/config")>();
        return {
          ...actual,
          createLogger: (name: string) => {
            const inner = actual.createLogger(name);
            return {
              ...inner,
              warn: (msg: string, meta?: unknown) => {
                warnCalls.push({ msg, meta });
              }
            };
          }
        };
      });
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) => {
          if (openBehavior === "unavailable") {
            return {
              available: false as const,
              binaryPath: null,
              reason: "launch_failed" as const,
              error: "spawn failed"
            };
          }
          return {
            available: true as const,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12354,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {}
          } satisfies ActiveNativeDocumentSession;
        },
        openNativeAssetDraft: async () => {
          if (openBehavior === "draft_throw") {
            throw new Error("draft boom");
          }
          return {
            active: false as const,
            reason: "no_daemon" as const,
            get protected() {
              return false;
            },
            async update() {},
            async release() {}
          };
        }
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "TempDir Cleanup",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });

      const onErrors: Array<{ error: unknown; context: unknown }> = [];
      const managerWithHook = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot,
        onError: (error, context) => {
          onErrors.push({ error, context });
        }
      });

      // 1. destroySession path with failing rm -> retries options passed + onError invoked.
      failRm = true;
      const opened = await managerWithHook.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;
      await managerWithHook.close(opened.sessionId, "u1");
      expect(rmCalls).toHaveLength(1);
      expect(rmCalls[0]!.options).toEqual({
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100
      });
      expect(onErrors).toHaveLength(1);
      expect((onErrors[0]!.error as Error).message).toMatch(/EBUSY/);
      expect(onErrors[0]!.context).toMatchObject({
        operation: "remove_temp_dir",
        sessionId: opened.sessionId,
        kind: "timeline",
        tempDir: rmCalls[0]!.path
      });

      // 2. open() unavailable path without onError -> retries options passed + logger warning emitted.
      const managerDefaultLog = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });
      openBehavior = "unavailable";
      const fallback = await managerDefaultLog.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(fallback.mode).toBe("fallback");
      expect(rmCalls).toHaveLength(2);
      expect(rmCalls[1]!.options).toEqual({
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100
      });
      expect(warnCalls.some((w) => /temporary document session directory/i.test(w.msg))).toBe(true);

      // 3. open() error rollback path -> retries options passed + onError invoked.
      openBehavior = "draft_throw";
      await expect(
        managerWithHook.open({
          userId: "u1",
          kind: "timeline",
          documentId: seq.id
        })
      ).rejects.toThrow(/draft boom/);
      expect(rmCalls).toHaveLength(3);
      expect(rmCalls[2]!.options).toEqual({
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100
      });
      expect(onErrors).toHaveLength(2);
      expect(onErrors[1]!.context).toMatchObject({
        operation: "remove_temp_dir",
        kind: "timeline",
        tempDir: rmCalls[2]!.path
      });
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.doUnmock("@nodetool-ai/config");
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  it("ASTRA2-8: defers staging directory removal until exitConfirmed settles across websocket -> document-services -> service-runtime", async () => {
    vi.resetModules();
    const workRoot = makeTempDir("nt-ws-astra2-8-");
    const sessionRoot = makeTempDir("nt-ws-astra2-8-sessions-");
    const fakeBin = join(workRoot, "fake-doc-service");
    writeFileSync(fakeBin, "");
    if (process.platform !== "win32") {
      chmodSync(fakeBin, 0o755);
    }

    // Bundle real packages/service-runtime/index.js with a controllable spawn hook so
    // this test exercises the real websocket -> document-services -> service-runtime path.
    const serviceRuntimeEntry = resolve(
      fileURLToPath(new URL("../../service-runtime/index.js", import.meta.url))
    );
    const bundled = await esbuild({
      entryPoints: [serviceRuntimeEntry],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      external: ["@nodetool-ai/daemon-client"],
      plugins: [
        {
          name: "mock-child-process-for-astra2-8",
          setup(build) {
            build.onResolve({ filter: /^node:child_process$/ }, () => ({
              path: "mock-child-process",
              namespace: "mock-cp"
            }));
            build.onLoad({ filter: /.*/, namespace: "mock-cp" }, () => ({
              contents: "export const spawn = (...args) => globalThis.__ntWsMockSpawn(...args);",
              loader: "js"
            }));
            build.onResolve({ filter: /^@nodetool-ai\/native-runtime$/ }, () => ({
              path: "stub-native-runtime",
              namespace: "stub-nr"
            }));
            build.onLoad({ filter: /.*/, namespace: "stub-nr" }, () => ({
              contents: [
                'import { accessSync, constants } from "node:fs";',
                "export const documentServiceBinary = () => null;",
                "export const isSupportedNativeRuntimePlatform = () => true;",
                'export const nativeRuntimePlatformPackageName = (p, a) => "@nodetool-ai/native-runtime-" + p + "-" + a;',
                "export const resolveDocumentService = (explicit) => {",
                '  if (typeof explicit === "string" && explicit.length > 0) {',
                '    if (process.platform !== "win32") accessSync(explicit, constants.X_OK);',
                '    return { status: "found", service: "timeline-document-service", source: "explicit", executable: explicit, assets: {} };',
                "  }",
                '  return { status: "missing", service: "timeline-document-service", source: "none", assets: {}, reason: "not_installed", detail: "missing" };',
                "};"
              ].join("\n"),
              loader: "js"
            }));
          }
        }
      ]
    });
    const mockedRuntimePath = join(workRoot, "service-runtime-mocked.mjs");
    writeFileSync(mockedRuntimePath, bundled.outputFiles[0]!.text, "utf8");
    const mockedRuntime = await import(pathToFileURL(mockedRuntimePath).href);

    type MockChild = EventEmitter & {
      pid: number;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      unref: () => void;
      kill: (sig?: NodeJS.Signals) => boolean;
    };

    const makeBadEndpointChild = (killImpl: (sig?: NodeJS.Signals) => boolean): MockChild => {
      const child = Object.assign(new EventEmitter(), {
        pid: 99_991,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        unref: () => {},
        kill: killImpl
      });
      process.nextTick(() => {
        child.stdout.write(
          JSON.stringify({
            service: "nodetool-document-service",
            protocolVersion: 1,
            kind: "timeline",
            port: 4321,
            token: "bad-proto",
            persistent: true
          }) + "\n"
        );
      });
      return child;
    };

    const g = globalThis as typeof globalThis & {
      __ntWsMockSpawn?: (...args: unknown[]) => MockChild;
    };
    const prevMockSpawn = g.__ntWsMockSpawn;

    try {
      vi.doMock("@nodetool-ai/service-runtime", () => mockedRuntime);
      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Unconfirmed Termination Staging",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });

      const manager = freshMod.createNativeDocumentSessionManager({
        binary: fakeBin,
        sessionRootDir: sessionRoot
      });

      // 1. Confirmed startup failure: child exits cleanly on stdin close -> staging dir removed immediately.
      g.__ntWsMockSpawn = () => {
        const child = makeBadEndpointChild(() => true);
        child.stdin.on("finish", () => {
          child.exitCode = 0;
          child.emit("exit", 0, null);
        });
        return child;
      };
      let confirmedErr: unknown = null;
      try {
        await manager.open({
          userId: "u1",
          kind: "timeline",
          documentId: seq.id
        });
      } catch (err) {
        confirmedErr = err;
      }
      expect(confirmedErr).toBeInstanceOf(Error);
      expect((confirmedErr as Error).message).toMatch(/Incompatible document service endpoint/);
      expect((confirmedErr as { terminationUnconfirmed?: unknown }).terminationUnconfirmed).toBeUndefined();
      expect((confirmedErr as { exitConfirmed?: unknown }).exitConfirmed).toBeUndefined();
      expect(readdirSync(sessionRoot)).toEqual([]);
      expect(manager.activeCount).toBe(0);

      // 2. Unconfirmed startup termination on the default (non-shared) openDocument path:
      //    kill fails with EPERM while child stays alive.
      //    Staging dir MUST remain intact until child actually exits and exitConfirmed settles.
      let stubbornChild: MockChild | null = null;
      g.__ntWsMockSpawn = () => {
        stubbornChild = makeBadEndpointChild(() => {
          const err = new Error("kill EPERM") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        });
        // Prevent stdin close from ending the mock child before our assertion.
        stubbornChild.stdin.resume();
        return stubbornChild;
      };

      let unconfirmedErr: unknown = null;
      try {
        await manager.open({
          userId: "u1",
          kind: "timeline",
          documentId: seq.id
        });
      } catch (err) {
        unconfirmedErr = err;
      }

      expect(unconfirmedErr).toBeInstanceOf(Error);
      const typedErr = unconfirmedErr as Error & {
        terminationUnconfirmed?: boolean;
        exitConfirmed?: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
      };
      expect(typedErr.message).toMatch(/Incompatible document service endpoint/);
      expect(typedErr.message).toMatch(/child termination unconfirmed/);
      expect(typedErr.terminationUnconfirmed).toBe(true);
      expect(typedErr.exitConfirmed).toBeInstanceOf(Promise);

      // Staging directory and seed.json must still be intact while child is alive.
      const stagingEntries = readdirSync(sessionRoot);
      expect(stagingEntries).toHaveLength(1);
      const stagingDir = join(sessionRoot, stagingEntries[0]!);
      expect(existsSync(join(stagingDir, "seed.json"))).toBe(true);
      expect(manager.activeCount).toBe(1);

      // closeAll() must wait for deferred cleanup while child is still alive.
      let closeAllSettled = false;
      const closeAllPromise = manager.closeAll().then(() => {
        closeAllSettled = true;
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(closeAllSettled).toBe(false);
      expect(existsSync(stagingDir)).toBe(true);

      // Once the child actually exits, exitConfirmed resolves, staging dir is removed, and closeAll() finishes.
      expect(stubbornChild).not.toBeNull();
      stubbornChild!.exitCode = 0;
      stubbornChild!.emit("exit", 0, null);

      await expect(typedErr.exitConfirmed).resolves.toEqual({ code: 0, signal: null });
      await closeAllPromise;
      expect(closeAllSettled).toBe(true);
      expect(existsSync(stagingDir)).toBe(false);
      expect(readdirSync(sessionRoot)).toEqual([]);
      expect(manager.activeCount).toBe(0);

      // 3. Defensive check: a rejected exitConfirmed never causes an unhandled rejection
      //    and does not delete the staging directory while exit remains unconfirmed.
      const rejectedRoot = makeTempDir("nt-ws-astra2-8-rejected-");
      let rejectExit!: (reason?: unknown) => void;
      const rejectedExitConfirmed = new Promise<never>((_resolve, reject) => {
        rejectExit = reject;
      });
      const rejectedErr = Object.assign(new Error("startup failed (child termination unconfirmed)"), {
        terminationUnconfirmed: true as const,
        exitConfirmed: rejectedExitConfirmed
      });
      vi.doUnmock("@nodetool-ai/service-runtime");
      vi.resetModules();
      vi.doMock("@nodetool-ai/service-runtime", () => ({
        findDocumentBinary: () => fakeBin,
        resolveDocumentBinary: () => ({
          status: "found",
          service: "timeline-document-service",
          source: "explicit",
          executable: fakeBin,
          assets: {}
        }),
        binaryName: () => "@nodetool-ai/native-runtime-darwin-arm64",
        openDocument: async () => {
          throw rejectedErr;
        }
      }));
      const freshMod2 = await import("../src/lib/native-document-sessions.js");
      const freshModels2 = await import("@nodetool-ai/models");
      freshModels2.initTestDb();
      const seq2 = await freshModels2.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Rejected ExitConfirmed",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const manager2 = freshMod2.createNativeDocumentSessionManager({
        binary: fakeBin,
        sessionRootDir: rejectedRoot
      });
      await expect(
        manager2.open({
          userId: "u1",
          kind: "timeline",
          documentId: seq2.id
        })
      ).rejects.toBe(rejectedErr);
      expect(readdirSync(rejectedRoot)).toHaveLength(1);
      expect(manager2.activeCount).toBe(1);
      rejectExit(new Error("exit observer failed"));
      await manager2.closeAll();
      expect(manager2.activeCount).toBe(0);
      expect(readdirSync(rejectedRoot)).toHaveLength(1);
    } finally {
      if (prevMockSpawn === undefined) {
        delete g.__ntWsMockSpawn;
      } else {
        g.__ntWsMockSpawn = prevMockSpawn;
      }
      vi.doUnmock("@nodetool-ai/service-runtime");
      vi.resetModules();
    }
  });

  it("OPUS-4: closeAll() completes within the bounded temp-dir cleanup timeout when a child never confirms exit", async () => {
    vi.resetModules();
    const sessionRoot = makeTempDir("nt-ws-opus4-");
    const warnCalls: Array<{ msg: string; meta: unknown }> = [];
    let confirmExit!: () => void;
    const exitConfirmed = new Promise<void>((resolve) => {
      confirmExit = resolve;
    });

    try {
      vi.doMock("@nodetool-ai/config", async (importOriginal) => {
        const actual = await importOriginal<typeof import("@nodetool-ai/config")>();
        return {
          ...actual,
          createLogger: (name: string) => {
            const inner = actual.createLogger(name);
            return {
              ...inner,
              warn: (msg: string, meta?: unknown) => {
                warnCalls.push({ msg, meta });
              }
            };
          }
        };
      });
      vi.doMock("@nodetool-ai/document-services/native-session", () => ({
        probeNativeDocumentService: () => ({
          available: true,
          binaryPath: process.execPath,
          reason: "available"
        }),
        openNativeDocumentSession: async ({ kind }: { kind: DocumentServiceKind }) =>
          ({
            available: true,
            binaryPath: process.execPath,
            kind,
            endpoint: {
              service: "nodetool-document-service",
              protocolVersion: 2,
              kind,
              port: 12355,
              token: "tok",
              persistent: true
            },
            handle: {} as ActiveNativeDocumentSession["handle"],
            subscribe: async () => {
              throw new Error("unused");
            },
            saveToProject: async () => {
              throw new Error("unused");
            },
            async release() {
              throw Object.assign(new Error("release failed (child termination unconfirmed)"), {
                terminationUnconfirmed: true as const,
                exitConfirmed
              });
            }
          }) satisfies ActiveNativeDocumentSession,
        openNativeAssetDraft: async () => ({
          active: false,
          reason: "no_daemon",
          get protected() {
            return false;
          },
          async update() {},
          async release() {}
        })
      }));

      const freshMod = await import("../src/lib/native-document-sessions.js");
      const freshModels = await import("@nodetool-ai/models");
      freshModels.initTestDb();
      const seq = await freshModels.TimelineSequence.create<TimelineSequence>({
        user_id: "u1",
        project_id: "default",
        name: "Hung Child Cleanup",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });

      const manager = freshMod.createNativeDocumentSessionManager({
        binary: process.execPath,
        sessionRootDir: sessionRoot
      });

      const opened = await manager.open({
        userId: "u1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const stagingEntries = readdirSync(sessionRoot);
      expect(stagingEntries).toHaveLength(1);
      const sessionTempDir = join(sessionRoot, stagingEntries[0]!);

      // Child never confirms exit during shutdown; closeAll() must finish within the bounded wait.
      const startedAt = Date.now();
      await Promise.race([
        manager.closeAll({ drainSaves: false, tempDirCleanupTimeoutMs: 50 }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("closeAll() hung on unconfirmed temp-dir cleanup")), 1_000)
        )
      ]);
      expect(Date.now() - startedAt).toBeLessThan(1_000);

      // Staging dir stays intact while exit is unconfirmed and the timeout warning records it.
      expect(existsSync(sessionTempDir)).toBe(true);
      expect(manager.activeCount).toBe(1);
      expect(
        warnCalls.some(
          (w) =>
            /timed out waiting for deferred temporary document session directory cleanups/i.test(w.msg) &&
            typeof w.meta === "object" &&
            w.meta !== null &&
            (w.meta as { pendingCount?: number }).pendingCount === 1 &&
            (w.meta as { timeoutMs?: number }).timeoutMs === 50 &&
            Array.isArray((w.meta as { tempDirs?: unknown }).tempDirs) &&
            ((w.meta as { tempDirs: string[] }).tempDirs).includes(sessionTempDir)
        )
      ).toBe(true);

      // Once the child later confirms exit, the deferred cleanup still finishes cleanly.
      confirmExit();
      await vi.waitFor(
        () => {
          expect(existsSync(sessionTempDir)).toBe(false);
        },
        { timeout: 2000, interval: 10 }
      );
      expect(readdirSync(sessionRoot)).toEqual([]);
      expect(manager.activeCount).toBe(0);
    } finally {
      confirmExit();
      vi.doUnmock("@nodetool-ai/config");
      vi.doUnmock("@nodetool-ai/document-services/native-session");
      vi.resetModules();
    }
  });

  describe.skipIf(!HAS_LOCAL_BINARY)("with native timeline-document-service binary", () => {
    it("opens, isolates per-user sessions, tracks daemon drafts, commits saves, and cleans up temp files", async () => {
      const seq = await TimelineSequence.create<TimelineSequence>({
        user_id: "1",
        project_id: "default",
        name: "Native Cut",
        document: JSON.stringify({
          tracks: [{ id: "v", type: "video" }],
          clips: [
            {
              id: "c1",
              trackId: "v",
              mediaType: "video",
              startMs: 0,
              durationMs: 4000
            }
          ],
          markers: []
        })
      });

      const draftCalls: Array<{ method: string; draftId?: string }> = [];
      const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
        welcome: { capabilities: [DRAFT_ASSETS_CAPABILITY] },
        capabilities: new Set([DRAFT_ASSETS_CAPABILITY]),
        connected: true,
        onReconnect: () => () => {},
        async call(method, params, _payload, options) {
          options?.assertWelcome?.(this.welcome);
          draftCalls.push({
            method,
            draftId: (params as { draftId?: string } | undefined)?.draftId
          });
          return { result: { ok: true } };
        }
      };

      const sessionRoot = makeTempDir("nt-ws-sessions-");
      const manager = createNativeDocumentSessionManager({
        binary: LOCAL_BINARY,
        sessionRootDir: sessionRoot,
        getDaemonClient: (userId) => (userId === "1" ? daemon : null)
      });

      const opened = await manager.open({
        userId: "1",
        kind: "timeline",
        documentId: seq.id.slice(0, 12)
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      expect(opened.documentId).toBe(seq.id);
      expect(opened.draftActive).toBe(true);
      expect(opened.draftProtected).toBe(true);
      expect(manager.activeCount).toBe(1);

      // Cross-user isolation: another user cannot read, subscribe, save, or close the session.
      expect(manager.get(opened.sessionId, "2")).toBeNull();
      await expect(manager.subscribe(opened.sessionId, "2")).rejects.toBeInstanceOf(
        DocumentSessionAccessError
      );
      await expect(
        manager.save(opened.sessionId, "2", { revision: 0 })
      ).rejects.toBeInstanceOf(DocumentSessionAccessError);
      expect(await manager.close(opened.sessionId, "2")).toBe(false);
      expect(manager.activeCount).toBe(1);

      const sub = await manager.subscribe(opened.sessionId, "1");
      try {
        sub.send({
          op: "split_clip",
          clipId: "c1",
          atMs: 1500,
          expectedRevision: 0,
          mutationId: "ws-split-1"
        });
        const changed = await sub.next();
        expect(changed.type).toBe("changed");
        if (changed.type !== "changed") return;

        sub.send({ op: "read" });
        const snap = await sub.next();
        expect(snap.type).toBe("snapshot");
        if (snap.type === "snapshot") {
          const draftStatus = await manager.updateDraft(
            opened.sessionId,
            "1",
            snap.document
          );
          expect(draftStatus).toEqual({ draftProtected: true, draftActive: true });
        }

        sub.send({
          op: "save",
          expectedRevision: changed.revision,
          expectedSavedRevision: 0,
          mutationId: "ws-save-1"
        });
        expect((await sub.next()).type).toBe("saved");

        const committed = await manager.save(opened.sessionId, "1", {
          revision: changed.revision
        });
        expect(committed.revision).toBe(1);
        expect(committed.row.id).toBe(seq.id);

        const stored = await TimelineSequence.findById(seq.id);
        expect(stored?.toDocument().clips).toHaveLength(2);
        expect(manager.get(opened.sessionId, "1")?.baseUpdatedAt).toBe(
          committed.updatedAt
        );

        // Stale explicit baseUpdatedAt triggers a 409 conflict and leaves session state intact.
        await expect(
          manager.save(opened.sessionId, "1", {
            revision: changed.revision,
            baseUpdatedAt: seq.updated_at
          })
        ).rejects.toSatisfy(
          (err: unknown) => isDocumentSaveRefusal(err) && err.status === 409
        );
      } finally {
        sub.close();
        await manager.closeAll();
      }

      expect(manager.activeCount).toBe(0);
      expect(readdirSync(sessionRoot)).toEqual([]);
      expect(draftCalls.map((c) => c.method)).toEqual([
        "documents.draft.register",
        "documents.draft.register",
        "documents.draft.release"
      ]);
    });

    it("supports storyboard and script sessions and custom daemon-store models", async () => {
      const board = await Storyboard.create<Storyboard>({
        user_id: "1",
        project_id: "default",
        name: "WS Storyboard",
        document: JSON.stringify({
          shots: [
            { id: "s1", index: 0, scene_id: "sc1", action: "Wide" },
            { id: "s2", index: 1, scene_id: "sc1", action: "Close" }
          ]
        })
      });
      const script = await Script.create<Script>({
        user_id: "1",
        project_id: "default",
        name: "WS Script",
        document: JSON.stringify({
          cast: [],
          sections: [
            { id: "sec1", title: "Act 1", lines: [{ id: "l1", text: "Old", takes: [] }] }
          ]
        })
      });

      const recorded: Array<{ kind: string; id: string; document: unknown }> = [];
      const manager = createNativeDocumentSessionManager({
        binary: LOCAL_BINARY,
        getProjectSaveModels: () => ({
          async updateTimelineSequence({ id, sequence }) {
            recorded.push({ kind: "timeline", id, document: sequence.document });
            return { id, updatedAt: "2026-12-24T01:00:00Z" };
          },
          async updateStoryboard({ id, document }) {
            recorded.push({ kind: "storyboard", id, document });
            return { id, updatedAt: "2026-12-24T01:00:01Z" };
          },
          async updateScript({ id, document }) {
            recorded.push({ kind: "script", id, document });
            return { id, updatedAt: "2026-12-24T01:00:02Z" };
          }
        })
      });

      try {
        const sb = await manager.open({
          userId: "1",
          kind: "storyboard",
          documentId: board.id
        });
        expect(sb.mode).toBe("native");
        if (sb.mode === "native") {
          const sub = await manager.subscribe(sb.sessionId, "1");
          try {
            sub.send({
              op: "edit",
              name: "moveShot",
              format: "canonical",
              payload: { shotId: "s1", sceneId: "sc1", position: 1 },
              expectedRevision: 0,
              mutationId: "sb-move"
            });
            expect((await sub.next()).type).toBe("changed");
            sub.send({
              op: "save",
              expectedRevision: 1,
              expectedSavedRevision: 0,
              mutationId: "sb-save"
            });
            expect((await sub.next()).type).toBe("saved");
            const saved = await manager.save(sb.sessionId, "1", { revision: 1 });
            expect(saved.updatedAt).toBe("2026-12-24T01:00:01Z");
          } finally {
            sub.close();
          }
        }

        const sc = await manager.open({
          userId: "1",
          kind: "script",
          documentId: script.id
        });
        expect(sc.mode).toBe("native");
        if (sc.mode === "native") {
          const sub = await manager.subscribe(sc.sessionId, "1");
          try {
            sub.send({
              op: "edit",
              name: "patchScriptLineText",
              payload: { lineId: "l1", text: "New" },
              expectedRevision: 0,
              mutationId: "sc-edit"
            });
            expect((await sub.next()).type).toBe("changed");
            sub.send({
              op: "save",
              expectedRevision: 1,
              expectedSavedRevision: 0,
              mutationId: "sc-save"
            });
            expect((await sub.next()).type).toBe("saved");
            const saved = await manager.save(sc.sessionId, "1", { revision: 1 });
            expect(saved.updatedAt).toBe("2026-12-24T01:00:02Z");
          } finally {
            sub.close();
          }
        }

        expect(recorded.map((entry) => [entry.kind, entry.id])).toEqual([
          ["storyboard", board.id],
          ["script", script.id]
        ]);
      } finally {
        await manager.closeAll();
      }
    });

    it("CA2-5/CB2-5: disconnects active native subscribers and exits non-shared binary cleanly on close()", async () => {
      const seq = await TimelineSequence.create<TimelineSequence>({
        user_id: "1",
        project_id: "default",
        name: "Native Subscriber Revoke",
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const sessionRoot = makeTempDir("nt-ws-native-sub-close-");
      const manager = createNativeDocumentSessionManager({
        binary: LOCAL_BINARY,
        sessionRootDir: sessionRoot
      });

      const opened = await manager.open({
        userId: "1",
        kind: "timeline",
        documentId: seq.id
      });
      expect(opened.mode).toBe("native");
      if (opened.mode !== "native") return;

      const sub = await manager.subscribe(opened.sessionId, "1");
      try {
        const nextEventOutcome = sub.next().then(
          () => null,
          (err: unknown) => err
        );

        await manager.close(opened.sessionId, "1");

        const disconnectError = await Promise.race([
          nextEventOutcome,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("subscriber remained connected after close()")), 500)
          )
        ]);
        expect(disconnectError).toBeInstanceOf(Error);
        expect((disconnectError as Error).message).toMatch(/disconnected/i);
        expect(() => sub.send({ op: "read" })).toThrow(/closed/i);
        expect(manager.activeCount).toBe(0);
        expect(readdirSync(sessionRoot)).toEqual([]);
      } finally {
        sub.close();
        await manager.closeAll().catch(() => {});
      }
    });
  });
});
