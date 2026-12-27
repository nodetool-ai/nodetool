import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ModelObserver,
  Script,
  Storyboard,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import {
  DRAFT_ASSETS_CAPABILITY,
  createDocumentServiceSaveModels,
  openNativeAssetDraft,
  openNativeDocumentSession,
  probeNativeDocumentService,
  type NativeAssetDraftDaemon
} from "../src/native-session.js";
import { isDocumentSaveRefusal } from "../src/save-rules.js";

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

afterEach(() => {
  ModelObserver.clear();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("probeNativeDocumentService", () => {
  it("OP2-4/CB2-17: declares @nodetool-ai/service-runtime as an optional peer + devDependency, not a hard dependency", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    expect(manifest.dependencies?.["@nodetool-ai/service-runtime"]).toBeUndefined();
    expect(manifest.peerDependencies?.["@nodetool-ai/service-runtime"]).toBe("*");
    expect(manifest.peerDependenciesMeta?.["@nodetool-ai/service-runtime"]).toEqual({
      optional: true
    });
    expect(manifest.devDependencies?.["@nodetool-ai/service-runtime"]).toBe("*");
  });

  it("OP2-4/CB2-17: lazy-loads @nodetool-ai/service-runtime and surfaces a clear error when absent", async () => {
    vi.resetModules();
    let importAttempts = 0;
    try {
      vi.doMock("@nodetool-ai/service-runtime", () => {
        importAttempts += 1;
        const err = Object.assign(
          new Error("Cannot find package '@nodetool-ai/service-runtime' imported from native-session.js"),
          { code: "ERR_MODULE_NOT_FOUND" }
        );
        throw err;
      });
      const fresh = await import("../src/native-session.js");
      // Importing native-session must not eagerly load the optional peer.
      expect(importAttempts).toBe(0);

      const probed = await fresh.probeNativeDocumentService();
      expect(probed.available).toBe(false);
      expect(probed.binaryPath).toBeNull();
      expect(probed.reason).toBe("binary_unavailable");
      if (!probed.available) {
        expect(probed.error).toMatch(/@nodetool-ai\/service-runtime/);
      }

      const dir = makeTempDir("nt-missing-sr-");
      const seed = join(dir, "seed.json");
      writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
      const opened = await fresh.openNativeDocumentSession({
        kind: "timeline",
        file: seed,
        state: join(dir, "state")
      });
      expect(opened.available).toBe(false);
      if (!opened.available) {
        expect(opened.reason).toBe("binary_unavailable");
        expect(opened.error).toMatch(/@nodetool-ai\/service-runtime/);
      }

      const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
        welcome: { capabilities: [fresh.DRAFT_ASSETS_CAPABILITY] },
        capabilities: new Set([fresh.DRAFT_ASSETS_CAPABILITY]),
        connected: true,
        onReconnect: () => () => {},
        async call() {
          return { result: { ok: true } };
        }
      };
      await expect(
        fresh.openNativeAssetDraft({
          daemon,
          draftId: "missing-sr-draft",
          kind: "storyboard",
          document: { shots: [] },
          onError: () => {}
        })
      ).rejects.toThrow(/@nodetool-ai\/service-runtime/);
    } finally {
      vi.doUnmock("@nodetool-ai/service-runtime");
      vi.resetModules();
    }
  });

  it("reports unavailable cleanly for a missing explicit binary path", async () => {
    const missing = join(makeTempDir("nt-probe-"), "missing-binary");
    expect(await probeNativeDocumentService({ binary: missing })).toMatchObject({
      available: false,
      binaryPath: null,
      reason: "binary_unavailable",
      invalidReason: "invalid_override"
    });
  });

  it("reports available for an explicit executable path and rejects non-executable files", async () => {
    const dir = makeTempDir("nt-probe-");
    const file = join(dir, "fake-binary");
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      expect(await probeNativeDocumentService({ binary: file })).toMatchObject({
        available: false,
        binaryPath: null,
        reason: "binary_unavailable",
        invalidReason: "not_executable"
      });
      chmodSync(file, 0o755);
    }
    expect(await probeNativeDocumentService({ binary: file })).toEqual({
      available: true,
      binaryPath: file,
      reason: "available"
    });
  });

  it("ASTRA2-9: rejects relative, bare, missing, and non-executable explicit binary paths before spawn even with a CWD decoy", async () => {
    const decoyDir = makeTempDir("nt-probe-cwd-decoy-");
    const seed = join(decoyDir, "seed.json");
    const state = join(decoyDir, "state");
    const marker = join(decoyDir, "decoy-spawned.txt");
    const exeName =
      process.platform === "win32"
        ? "timeline-document-service.exe"
        : "timeline-document-service";
    const decoyBin = join(decoyDir, exeName);
    const nonExecBin = join(decoyDir, "non-exec-doc");
    writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
    writeFileSync(
      decoyBin,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "RAN");\nprocess.exit(0);\n`,
      "utf8"
    );
    writeFileSync(nonExecBin, "not executable\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(decoyBin, 0o755);
      chmodSync(nonExecBin, 0o644);
    }

    const origCwd = process.cwd();
    const prevPath = process.env.PATH;
    const pathSep = process.platform === "win32" ? ";" : ":";
    process.chdir(decoyDir);
    process.env.PATH = `${decoyDir}${pathSep}${prevPath ?? ""}`;
    try {
      for (const badBinary of [`./${exeName}`, exeName, decoyDir, join(decoyDir, "missing")]) {
        expect(await probeNativeDocumentService({ binary: badBinary })).toMatchObject({
          available: false,
          binaryPath: null,
          reason: "binary_unavailable",
          invalidReason: "invalid_override"
        });
        expect(
          await openNativeDocumentSession({
            kind: "timeline",
            file: seed,
            state,
            binary: badBinary
          })
        ).toMatchObject({
          available: false,
          binaryPath: null,
          reason: "binary_unavailable",
          invalidReason: "invalid_override"
        });
      }

      if (process.platform !== "win32") {
        expect(
          await openNativeDocumentSession({
            kind: "timeline",
            file: seed,
            state,
            binary: nonExecBin
          })
        ).toMatchObject({
          available: false,
          binaryPath: null,
          reason: "binary_unavailable",
          invalidReason: "not_executable"
        });
      }

      // Relative invocationDir is rejected.
      expect(
        await probeNativeDocumentService({
          binary: `./${exeName}`,
          invocationDir: "."
        })
      ).toMatchObject({
        available: false,
        binaryPath: null,
        reason: "binary_unavailable",
        invalidReason: "invalid_override"
      });

      // Explicit relative binary paired with explicit absolute invocationDir resolves to absolute path.
      expect(
        await probeNativeDocumentService({
          binary: `./${exeName}`,
          invocationDir: decoyDir
        })
      ).toEqual({
        available: true,
        binaryPath: decoyBin,
        reason: "available"
      });

      expect(existsSync(marker)).toBe(false);
    } finally {
      process.chdir(origCwd);
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    }
  });

  it("degrades gracefully without throwing when optional native package is absent", async () => {
    const prev = process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    try {
      const status = await probeNativeDocumentService();
      expect(typeof status.available).toBe("boolean");
      if (!status.available) {
        expect(status.binaryPath).toBeNull();
        expect(["binary_unavailable", "unsupported_platform", "incompatible_package"]).toContain(
          status.reason
        );
      }
    } finally {
      if (prev === undefined) delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
      else process.env.NODETOOL_DOCUMENT_SERVICE_PATH = prev;
    }
  });
});

describe("openNativeDocumentSession fallback", () => {
  it("returns available:false without throwing when binary is missing", async () => {
    const dir = makeTempDir("nt-doc-fallback-");
    const seed = join(dir, "seed.json");
    writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
    const result = await openNativeDocumentSession({
      kind: "timeline",
      file: seed,
      state: join(dir, "state.json"),
      binary: join(dir, "no-such-binary")
    });
    expect(result).toMatchObject({
      available: false,
      binaryPath: null,
      reason: "binary_unavailable",
      invalidReason: "invalid_override"
    });
  });

  it("ASTRA2-8: preserves terminationUnconfirmed and exitConfirmed when startup fails with unconfirmed termination", async () => {
    vi.resetModules();
    const dir = makeTempDir("nt-doc-unconfirmed-");
    const seed = join(dir, "seed.json");
    const fakeBin = join(dir, "fake-doc-service");
    writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
    writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") {
      chmodSync(fakeBin, 0o755);
    }

    let resolveExit!: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
    const exitConfirmed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolvePromise) => {
        resolveExit = resolvePromise;
      }
    );
    const startupError = new Error("Incompatible document service endpoint");
    const terminationError = new Error("kill EPERM");
    const unconfirmedErr = Object.assign(
      new Error("Incompatible document service endpoint (child termination unconfirmed: kill EPERM)", {
        cause: startupError
      }),
      {
        terminationUnconfirmed: true as const,
        terminationError,
        startupError,
        exitConfirmed
      }
    );

    try {
      vi.doMock("@nodetool-ai/service-runtime", () => ({
        resolveDocumentBinary: () => ({
          status: "found",
          service: "timeline-document-service",
          source: "explicit",
          executable: fakeBin,
          installationRoot: dir,
          assets: {}
        }),
        findDocumentBinary: () => fakeBin,
        binaryName: () => "@nodetool-ai/native-runtime-darwin-arm64",
        openDocument: async () => {
          throw unconfirmedErr;
        },
        openSharedDocument: async () => {
          throw unconfirmedErr;
        }
      }));
      const fresh = await import("../src/native-session.js");

      for (const shared of [false, true]) {
        let caught: unknown = null;
        try {
          await fresh.openNativeDocumentSession({
            kind: "timeline",
            file: seed,
            state: join(dir, `state-${String(shared)}`),
            shared,
            binary: fakeBin
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBe(unconfirmedErr);
        expect(fresh.isUnconfirmedDocumentServiceTerminationError(caught)).toBe(true);
        if (fresh.isUnconfirmedDocumentServiceTerminationError(caught)) {
          expect(caught.terminationUnconfirmed).toBe(true);
          expect(caught.exitConfirmed).toBe(exitConfirmed);
          expect(caught.terminationError).toBe(terminationError);
          expect(caught.startupError).toBe(startupError);
        }
      }

      resolveExit({ code: 0, signal: null });
      await expect(exitConfirmed).resolves.toEqual({ code: 0, signal: null });
    } finally {
      vi.doUnmock("@nodetool-ai/service-runtime");
      vi.resetModules();
    }
  });
});

describe("openNativeAssetDraft", () => {
  it("falls back cleanly when no daemon is connected", async () => {
    const handle = await openNativeAssetDraft({
      daemon: null,
      draftId: "d1",
      kind: "timeline",
      document: { tracks: [], clips: [] },
      onError: () => {}
    });
    expect(handle.active).toBe(false);
    expect(handle.protected).toBe(false);
    if (!handle.active) {
      expect(handle.reason).toBe("no_daemon");
    }
    await handle.update({ tracks: [], clips: [] });
    await handle.release();
  });

  it("falls back cleanly when daemon lacks documents.draft-assets.v1", async () => {
    const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
      welcome: { capabilities: ["rows.read.v1"] },
      capabilities: new Set(["rows.read.v1"]),
      connected: true,
      onReconnect: () => () => {},
      async call() {
        throw new Error("should not be called");
      }
    };
    const handle = await openNativeAssetDraft({
      daemon,
      draftId: "d2",
      kind: "storyboard",
      document: { shots: [] },
      onError: () => {}
    });
    expect(handle.active).toBe(false);
    expect(handle.protected).toBe(false);
    if (!handle.active) {
      expect(handle.reason).toBe("missing_capability");
    }
  });

  it("registers, updates, restores on reconnect, and releases when capability is advertised", async () => {
    let reconnectListener: (() => void) | null = null;
    const calls: Array<{ method: string; doc?: unknown }> = [];
    const daemon: NativeAssetDraftDaemon<{ capabilities: string[] }> = {
      welcome: { capabilities: [DRAFT_ASSETS_CAPABILITY] },
      capabilities: new Set([DRAFT_ASSETS_CAPABILITY]),
      connected: true,
      onReconnect(fn) {
        reconnectListener = fn;
        return () => {
          reconnectListener = null;
        };
      },
      async call(method, _params, payload, options) {
        options?.assertWelcome?.(this.welcome);
        const entry: { method: string; doc?: unknown } = { method };
        if (payload) {
          entry.doc = JSON.parse(Buffer.from(payload).toString("utf8"));
        }
        calls.push(entry);
        return { result: { ok: true } };
      }
    };
    const errors: unknown[] = [];
    const handle = await openNativeAssetDraft({
      daemon,
      draftId: "board-1",
      kind: "storyboard",
      document: { shots: [{ id: "s1" }] },
      onError: (err) => errors.push(err)
    });
    expect(handle.active).toBe(true);
    expect(handle.protected).toBe(true);

    await handle.update({ shots: [{ id: "s1" }, { id: "s2" }] });
    daemon.welcome = { capabilities: [DRAFT_ASSETS_CAPABILITY] };
    expect(handle.protected).toBe(false);
    reconnectListener?.();
    await handle.update({ shots: [{ id: "s3" }] });
    expect(handle.protected).toBe(true);
    await handle.release();
    expect(handle.protected).toBe(false);
    expect(errors).toEqual([]);
    expect(calls.map((c) => c.method)).toEqual([
      "documents.draft.register",
      "documents.draft.register",
      "documents.draft.register",
      "documents.draft.register",
      "documents.draft.release"
    ]);
  });
});

describe.skipIf(!HAS_LOCAL_BINARY)("openNativeDocumentSession + saveDocument integration", () => {
  beforeEach(() => initTestDb());

  it("edits a timeline in timeline-document-service and commits via canonical saveDocument with CAS", async () => {
    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: "default",
      name: "Cut",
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
    const dir = makeTempDir("nt-doc-tl-");
    const seed = join(dir, "timeline.json");
    const state = join(dir, "timeline.state");
    writeFileSync(seed, JSON.stringify(seq.toDocument()));

    const session = await openNativeDocumentSession({
      kind: "timeline",
      file: seed,
      state,
      binary: LOCAL_BINARY
    });
    expect(session.available).toBe(true);
    if (!session.available) return;

    const sub = await session.subscribe();
    try {
      sub.send({
        op: "split_clip",
        clipId: "c1",
        atMs: 2000,
        expectedRevision: 0,
        mutationId: "split-1"
      });
      const changed = await sub.next();
      expect(changed.type).toBe("changed");
      if (changed.type !== "changed") return;

      sub.send({
        op: "save",
        expectedRevision: changed.revision,
        expectedSavedRevision: 0,
        mutationId: "save-1"
      });
      const savedEv = await sub.next();
      expect(savedEv.type).toBe("saved");

      const committed = await session.saveToProject({
        userId: "u1",
        id: seq.id,
        baseUpdatedAt: seq.updated_at,
        revision: changed.revision
      });
      expect(committed.revision).toBe(1);
      expect(committed.row.id).toBe(seq.id);

      const reloaded = await TimelineSequence.findById(seq.id);
      expect(reloaded?.toDocument().clips).toHaveLength(2);

      // Re-saving with the stale baseUpdatedAt is refused with a 409 conflict.
      await expect(
        session.saveToProject({
          userId: "u1",
          id: seq.id,
          baseUpdatedAt: seq.updated_at,
          revision: changed.revision
        })
      ).rejects.toSatisfy((err: unknown) => isDocumentSaveRefusal(err) && err.status === 409);
    } finally {
      sub.close();
      await session.release();
    }
  });

  it("commits storyboard and script checkpoints through createDocumentServiceSaveModels", async () => {
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: "default",
      name: "Board",
      document: JSON.stringify({
        shots: [
          { id: "a", index: 0, scene_id: "s1", action: "First" },
          { id: "b", index: 1, scene_id: "s1", action: "Second" }
        ]
      })
    });
    const script = await Script.create<Script>({
      user_id: "u1",
      project_id: "default",
      name: "Script",
      document: JSON.stringify({
        cast: [],
        sections: [
          { id: "sec1", title: "Intro", lines: [{ id: "line1", text: "Hello", takes: [] }] }
        ]
      })
    });

    const dir = makeTempDir("nt-doc-sb-sc-");
    const sbSeed = join(dir, "board.json");
    writeFileSync(sbSeed, JSON.stringify({ id: board.id, document: board.toDocument() }));
    const sbSession = await openNativeDocumentSession({
      kind: "storyboard",
      file: sbSeed,
      state: join(dir, "board.state"),
      binary: LOCAL_BINARY
    });
    expect(sbSession.available).toBe(true);
    if (sbSession.available) {
      const sub = await sbSession.subscribe();
      try {
        sub.send({
          op: "edit",
          name: "moveShot",
          format: "canonical",
          payload: { shotId: "a", sceneId: "s1", position: 1 },
          expectedRevision: 0,
          mutationId: "move-1"
        });
        const changed = await sub.next();
        expect(changed.type).toBe("changed");
        sub.send({
          op: "save",
          expectedRevision: 1,
          expectedSavedRevision: 0,
          mutationId: "save-sb"
        });
        expect((await sub.next()).type).toBe("saved");
        const models = createDocumentServiceSaveModels();
        const res = await sbSession.saveToProject({
          userId: "u1",
          id: board.id,
          baseUpdatedAt: board.updated_at,
          revision: 1,
          models
        });
        expect(res.row.id).toBe(board.id);
        const stored = await Storyboard.findById(board.id);
        expect(stored?.toDocument().shots.map((s) => s.id)).toEqual(["b", "a"]);
      } finally {
        sub.close();
        await sbSession.release();
      }
    }

    const scSeed = join(dir, "script.json");
    writeFileSync(scSeed, JSON.stringify({ id: script.id, document: script.toDocument() }));
    const scSession = await openNativeDocumentSession({
      kind: "script",
      file: scSeed,
      state: join(dir, "script.state"),
      binary: LOCAL_BINARY
    });
    expect(scSession.available).toBe(true);
    if (scSession.available) {
      const sub = await scSession.subscribe();
      try {
        sub.send({
          op: "edit",
          name: "patchScriptLineText",
          payload: { lineId: "line1", text: "Updated line" },
          expectedRevision: 0,
          mutationId: "patch-1"
        });
        expect((await sub.next()).type).toBe("changed");
        sub.send({
          op: "save",
          expectedRevision: 1,
          expectedSavedRevision: 0,
          mutationId: "save-sc"
        });
        expect((await sub.next()).type).toBe("saved");
        const res = await scSession.saveToProject({
          userId: "u1",
          id: script.id,
          baseUpdatedAt: script.updated_at,
          revision: 1
        });
        expect(res.row.id).toBe(script.id);
        const stored = await Script.findById(script.id);
        expect(stored?.toDocument().sections[0]?.lines[0]?.text).toBe("Updated line");
      } finally {
        sub.close();
        await scSession.release();
      }
    }
  });
});
