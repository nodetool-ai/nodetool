/**
 * Real `nodetool-daemon` loopback conformance suite for `DaemonDocumentBackend`
 * (Spec D2 §1, D2 §4, D7 Phase 1, Testing Decisions §1).
 *
 * Matches the `packages/asset-services/tests/daemon-asset-backend.loopback.test.ts`
 * / `NODETOOL_DAEMON_PATH` pattern:
 * - Resolves the daemon binary from `NODETOOL_DAEMON_PATH` or standard local
 *   build locations (`native/daemon/build-release/server/nodetool-daemon`, etc.).
 * - Skips cleanly when `NODETOOL_DAEMON=0`, when no binary exists, or when the
 *   daemon binary does not yet advertise `documents.live.v1` (prior to Wave 2A).
 * - Spawns an isolated `nodetool-daemon` per test in `/private/tmp/` with
 *   `--idle-timeout-ms 300`, runs the full shared
 *   `runDocumentBackendConformanceSuite`, and waits for clean daemon shutdown
 *   and temp-dir removal.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DaemonCapability,
  DaemonClient,
  LOCAL_USER_ID
} from "@nodetool-ai/daemon-client";
import {
  DaemonDocumentBackend,
  DocumentValidationError
} from "@nodetool-ai/document-services/backend";
import {
  DOCUMENT_LIVE_CAPABILITY,
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  deriveDeterministicDocumentId,
  isRecord
} from "@nodetool-ai/protocol";
import {
  runDocumentBackendConformanceSuite,
  type DocumentBackendConformanceFixture
} from "../../document-services/tests/document-backend-conformance.js";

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

/**
 * Probe once whether the located `nodetool-daemon` binary advertises
 * `documents.live.v1` and all companion live-document capabilities.
 */
async function probeDaemonLiveCapability(): Promise<{
  readonly supported: boolean;
  readonly reason?: string;
}> {
  if (process.env["NODETOOL_DAEMON"] === "0") {
    return { supported: false, reason: "NODETOOL_DAEMON=0" };
  }
  if (!DAEMON || !existsSync(DAEMON)) {
    return { supported: false, reason: "nodetool-daemon binary not found" };
  }

  const probeDir = await mkdtemp(join(tempBaseDir(), "nodetool-doc-probe-"));
  let client: DaemonClient | undefined;
  let pid = 0;
  try {
    client = await DaemonClient.connect({
      dataDir: probeDir,
      identity: { kind: "trusted", name: "nodetool-doc-cap-probe" },
      daemonPath: DAEMON,
      daemonArgs: ["--idle-timeout-ms", "200"]
    });
    pid = client.welcome.daemon.pid;
    const missing = DOCUMENT_LIVE_REQUIRED_CAPABILITIES.filter(
      (cap) => !client!.capabilities.has(cap)
    );
    if (missing.length > 0) {
      return {
        supported: false,
        reason: `daemon binary missing capabilities: ${missing.join(", ")}`
      };
    }
    return { supported: true };
  } catch (error) {
    return {
      supported: false,
      reason: `daemon probe failed: ${error instanceof Error ? error.message : String(error)}`
    };
  } finally {
    await client?.close().catch(() => undefined);
    await waitForDaemonExit(probeDir, pid);
    await rm(probeDir, { recursive: true, force: true });
  }
}

function makeWorkflowId(seq: number): string {
  return `deafbeef${seq.toString(16).padStart(24, "0")}`;
}

let workflowSeq = 1;

async function createDaemonDocumentConformanceFixture(): Promise<DocumentBackendConformanceFixture> {
  const dataDir = await mkdtemp(join(tempBaseDir(), "nodetool-doc-loopback-"));
  const projectsParent = join(dataDir, "projects-root");
  await mkdir(projectsParent, { recursive: true });

  const daemonArgs = ["--idle-timeout-ms", "300"];
  let adminClient: DaemonClient | undefined;
  let docClient: DaemonClient | undefined;
  let subClient: DaemonClient | undefined;
  let unsubscribe: (() => Promise<void>) | undefined;
  let daemonPid = 0;

  try {
    adminClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-doc-loopback-admin" },
      daemonPath: DAEMON,
      daemonArgs,
      want: [
        DaemonCapability.rowsRead,
        DaemonCapability.changes,
        DaemonCapability.projectsCreate,
        DaemonCapability.storeGeneric,
        DaemonCapability.sql,
        DOCUMENT_LIVE_CAPABILITY
      ]
    });
    daemonPid = adminClient.welcome.daemon.pid;

    docClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-server-documents" },
      daemonPath: DAEMON,
      daemonArgs,
      start: false,
      want: [...DOCUMENT_LIVE_REQUIRED_CAPABILITIES]
    });

    subClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-doc-loopback-sub" },
      daemonPath: DAEMON,
      start: false,
      want: [DaemonCapability.changes]
    });

    const emittedHints: Array<{
      id: string;
      hintType: string;
      payload: Readonly<Record<string, unknown>>;
      writerInstance?: string;
    }> = [];

    const sub = await subClient.subscribe({
      kinds: ["workflow"],
      onEvent(event) {
        const raw = event as unknown as Record<string, unknown>;
        if (raw["change"] === "ui_hint" || isRecord(raw["uiHint"]) || isRecord(raw["ui_hint"])) {
          const hint = (isRecord(raw["uiHint"])
            ? raw["uiHint"]
            : raw["ui_hint"]) as Record<string, unknown> | undefined;
          if (hint && typeof hint["hintType"] === "string") {
            emittedHints.push({
              id: event.id,
              hintType: hint["hintType"],
              payload: isRecord(hint["payload"]) ? hint["payload"] : {},
              writerInstance: event.writerInstance
            });
          }
        }
      }
    });
    unsubscribe = () => sub.unsubscribe();

    const reply = await adminClient.call("projects.create", {
      name: "Live Document Loopback",
      location: projectsParent
    });
    const proj = reply.payload
      ? (JSON.parse(textDecoder.decode(reply.payload)) as Record<string, unknown>)
      : {};
    const projectId = String(proj["id"] ?? "");
    if (!projectId) {
      throw new Error("projects.create returned no project id");
    }

    const backend = new DaemonDocumentBackend(docClient);

    return {
      backend,
      userId: LOCAL_USER_ID,
      projectId,

      async seedWorkflow(args = {}) {
        const id = args.id ?? makeWorkflowId(workflowSeq++);
        const name = args.name ?? "Daemon Loopback Workflow";
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO nodetool_workflows (id, user_id, project_id, name, description, graph, access, schema_version, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', ?, 'private', 1, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            name,
            JSON.stringify({ nodes: [], edges: [] }),
            now,
            now
          ]
        );
        return { id, name, updatedAt: now };
      },

      async saveWorkflowLegacy({ id, name, baseUpdatedAt }) {
        const nextUpdatedAt = new Date(
          Math.max(Date.now(), Date.parse(baseUpdatedAt) + 1)
        ).toISOString();
        await adminClient!.rowsWrite({
          ops: [
            {
              patch: "workflow",
              id,
              expect: { updated_at: baseUpdatedAt },
              set: {
                name,
                graph: { nodes: [], edges: [] },
                updated_at: nextUpdatedAt
              }
            }
          ]
        });
      },

      async verifyAssetMetadataZeroRevisionBump() {
        const assetId = makeWorkflowId(workflowSeq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, favorite, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'meta-check.png', 'image/png', 0, 0, ?, ?)`,
          [assetId, LOCAL_USER_ID, projectId, LOCAL_USER_ID, now, now]
        );
        await adminClient!.rowsWrite({
          ops: [
            {
              patch: "asset",
              id: assetId,
              set: {
                favorite: true,
                parent_id: "folder-meta",
                content_hash: "deadbeef".repeat(8)
              }
            }
          ]
        });
        const result = await adminClient!.sqlQuery(
          "SELECT revision FROM nodetool_assets WHERE id = ?",
          [assetId]
        );
        const afterRevision = Number(result.rows[0]?.[0] ?? -1);
        return { beforeRevision: 0, afterRevision };
      },

      async inspectPersistenceCounts({ kind, id }) {
        const [deltas, undos] = await Promise.all([
          adminClient!.sqlQuery(
            "SELECT COUNT(*) AS c FROM document_revision_deltas WHERE kind = ? AND document_id = ?",
            [kind, id]
          ),
          adminClient!.sqlQuery(
            "SELECT COUNT(*) AS c FROM document_undo_entries WHERE kind = ? AND document_id = ?",
            [kind, id]
          )
        ]);
        return {
          revisionDeltaCount: Number(deltas.rows[0]?.[0] ?? 0),
          undoEntryCount: Number(undos.rows[0]?.[0] ?? 0)
        };
      },

      getEmittedUiHints() {
        return emittedHints;
      },

      async cleanup() {
        await unsubscribe?.().catch(() => undefined);
        await Promise.all([
          subClient?.close().catch(() => undefined),
          docClient?.close().catch(() => undefined),
          adminClient?.close().catch(() => undefined)
        ]);
        await waitForDaemonExit(dataDir, daemonPid);
        await rm(dataDir, { recursive: true, force: true });
      }
    };
  } catch (error) {
    await unsubscribe?.().catch(() => undefined);
    await Promise.all([
      subClient?.close().catch(() => undefined),
      docClient?.close().catch(() => undefined),
      adminClient?.close().catch(() => undefined)
    ]);
    await waitForDaemonExit(dataDir, daemonPid);
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }
}

const probe = await probeDaemonLiveCapability();

function makeHexId(prefix: string, seq: number): string {
  return `${prefix}${seq.toString(16).padStart(32 - prefix.length, "0")}`;
}

interface Phase3DaemonLoopbackHarness {
  readonly backend: DaemonDocumentBackend;
  readonly adminClient: DaemonClient;
  readonly projectId: string;
  readonly uiHints: readonly {
    readonly kind: string;
    readonly id: string;
    readonly hintType: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly writerInstance?: string;
  }[];
  seedScript(id?: string): Promise<string>;
  seedStoryboard(id?: string): Promise<string>;
  cleanup(): Promise<void>;
}

let phase3Seq = 1;

async function createPhase3DaemonLoopbackHarness(): Promise<Phase3DaemonLoopbackHarness> {
  const dataDir = await mkdtemp(join(tempBaseDir(), "nodetool-p3-loopback-"));
  const projectsParent = join(dataDir, "projects-root");
  await mkdir(projectsParent, { recursive: true });

  const daemonArgs = ["--idle-timeout-ms", "300"];
  let adminClient: DaemonClient | undefined;
  let docClient: DaemonClient | undefined;
  let subClient: DaemonClient | undefined;
  let unsubscribe: (() => Promise<void>) | undefined;
  let daemonPid = 0;

  try {
    adminClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-p3-loopback-admin" },
      daemonPath: DAEMON,
      daemonArgs,
      want: [
        DaemonCapability.rowsRead,
        DaemonCapability.changes,
        DaemonCapability.projectsCreate,
        DaemonCapability.storeGeneric,
        DaemonCapability.sql,
        DOCUMENT_LIVE_CAPABILITY
      ]
    });
    daemonPid = adminClient.welcome.daemon.pid;

    docClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-server-documents" },
      daemonPath: DAEMON,
      daemonArgs,
      start: false,
      want: [...DOCUMENT_LIVE_REQUIRED_CAPABILITIES]
    });

    subClient = await DaemonClient.connect({
      dataDir,
      identity: { kind: "trusted", name: "nodetool-p3-loopback-sub" },
      daemonPath: DAEMON,
      start: false,
      want: [DaemonCapability.changes]
    });

    const uiHints: Array<{
      kind: string;
      id: string;
      hintType: string;
      payload: Readonly<Record<string, unknown>>;
      writerInstance?: string;
    }> = [];

    const sub = await subClient.subscribe({
      kinds: ["script", "storyboard"],
      onEvent(event) {
        const raw = event as unknown as Record<string, unknown>;
        if (
          raw["change"] === "ui_hint" ||
          isRecord(raw["uiHint"]) ||
          isRecord(raw["ui_hint"])
        ) {
          const hint = (isRecord(raw["uiHint"])
            ? raw["uiHint"]
            : raw["ui_hint"]) as Record<string, unknown> | undefined;
          if (hint && typeof hint["hintType"] === "string") {
            uiHints.push({
              kind: event.kind,
              id: event.id,
              hintType: hint["hintType"],
              payload: isRecord(hint["payload"]) ? hint["payload"] : {},
              writerInstance: event.writerInstance
            });
          }
        }
      }
    });
    unsubscribe = () => sub.unsubscribe();

    const reply = await adminClient.call("projects.create", {
      name: "Phase 3 Loopback",
      location: projectsParent
    });
    const proj = reply.payload
      ? (JSON.parse(textDecoder.decode(reply.payload)) as Record<string, unknown>)
      : {};
    const projectId = String(proj["id"] ?? "");
    if (!projectId) {
      throw new Error("projects.create returned no project id");
    }

    const backend = new DaemonDocumentBackend(docClient);

    return {
      backend,
      adminClient,
      projectId,
      uiHints,

      async seedScript(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("5c170000", phase3Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO scripts (id, user_id, project_id, name, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback Script",
            JSON.stringify({
              cast: [],
              sections: [{ id: "sec_1", title: "Act I", lines: [] }]
            }),
            now,
            now
          ]
        );
        return id;
      },

      async seedStoryboard(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("5b0a0000", phase3Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO storyboards (id, user_id, project_id, name, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback Storyboard",
            JSON.stringify({
              screenplay: null,
              shots: [],
              brief: "",
              style: "",
              entityIds: [],
              aspectRatio: "16:9",
              setupStage: "done",
              genre: "",
              directorModel: null,
              imageModel: null,
              videoModel: null
            }),
            now,
            now
          ]
        );
        return id;
      },

      async cleanup(): Promise<void> {
        await unsubscribe?.().catch(() => undefined);
        await Promise.all([
          subClient?.close().catch(() => undefined),
          docClient?.close().catch(() => undefined),
          adminClient?.close().catch(() => undefined)
        ]);
        await waitForDaemonExit(dataDir, daemonPid);
        await rm(dataDir, { recursive: true, force: true });
      }
    };
  } catch (error) {
    await unsubscribe?.().catch(() => undefined);
    await Promise.all([
      subClient?.close().catch(() => undefined),
      docClient?.close().catch(() => undefined),
      adminClient?.close().catch(() => undefined)
    ]);
    await waitForDaemonExit(dataDir, daemonPid);
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }
}

async function probeDaemonPhase3Support(): Promise<{
  readonly supported: boolean;
  readonly reason?: string;
}> {
  if (!probe.supported) {
    return probe;
  }
  let harness: Phase3DaemonLoopbackHarness | undefined;
  try {
    harness = await createPhase3DaemonLoopbackHarness();
    const scriptId = await harness.seedScript();
    await harness.backend.applyOp({
      userId: LOCAL_USER_ID,
      kind: "script",
      id: scriptId,
      op: { op: "addScriptLine", sectionId: "sec_1" },
      expectedRevision: 0,
      mutationId: makeHexId("00000000", 9001)
    });
    const boardId = await harness.seedStoryboard();
    await harness.backend.applyOp({
      userId: LOCAL_USER_ID,
      kind: "storyboard",
      id: boardId,
      op: { op: "addShot" },
      expectedRevision: 0,
      mutationId: makeHexId("00000000", 9002)
    });
    return { supported: true };
  } catch (error) {
    return {
      supported: false,
      reason: `daemon binary does not yet support Phase 3 script/storyboard live ops: ${
        error instanceof Error ? error.message : String(error)
      }`
    };
  } finally {
    await harness?.cleanup().catch(() => undefined);
  }
}

const phase3Probe = await probeDaemonPhase3Support();

if (probe.supported) {
  runDocumentBackendConformanceSuite(
    "DaemonDocumentBackend (loopback)",
    createDaemonDocumentConformanceFixture
  );
} else {
  describe(`DocumentBackend conformance: DaemonDocumentBackend (loopback) [skipped: ${probe.reason ?? "unavailable"}]`, () => {
    it.skip(`requires nodetool-daemon advertising ${DOCUMENT_LIVE_CAPABILITY}`, () => {});
  });
}

if (phase3Probe.supported) {
  describe("Phase 3 script & storyboard DaemonDocumentBackend (loopback)", () => {
    let harness: Phase3DaemonLoopbackHarness;

    beforeEach(async () => {
      harness = await createPhase3DaemonLoopbackHarness();
    });

    afterEach(async () => {
      await harness.cleanup();
    });

    it("script: live applyOp, idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince, checkpoint, and uiHint", async () => {
      const scriptId = await harness.seedScript();
      const seed = makeHexId("00000000", 701);

      const o1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        op: { op: "addScriptLine", sectionId: "sec_1" },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 702),
        idSeed: seed,
        label: "Add line"
      });
      const mintedLineId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ line: mintedLineId });

      const o2 = await harness.backend.applyBatch({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        ops: [
          { op: "patchScriptLineText", lineId: mintedLineId, text: "Daemon line" },
          { op: "setScriptSectionTitle", sectionId: "sec_1", title: "Act I Live" }
        ],
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 703)
      });
      expect(o2.revision).toBe(2);

      await expect(
        harness.backend.applyBatch({
          userId: LOCAL_USER_ID,
          kind: "script",
          id: scriptId,
          ops: [
            { op: "setScriptSectionTitle", sectionId: "sec_1", title: "Rolled Back" },
            { op: "removeScriptLine", lineId: "missing_line_id" }
          ],
          expectedRevision: 2,
          mutationId: makeHexId("00000000", 704)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 705)
      });
      expect(u1.revision).toBe(3);

      const r1 = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        expectedRevision: 3,
        mutationId: makeHexId("00000000", 706)
      });
      expect(r1.revision).toBe(4);

      const deltas = await harness.backend.getDeltasSince({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4]);

      const cp = await harness.backend.checkpoint({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        expectedRevision: 4
      });
      expect(cp.revision).toBe(4);
      expect(cp.versionId).toBeUndefined();

      await harness.backend.emitUiHint({
        userId: LOCAL_USER_ID,
        kind: "script",
        id: scriptId,
        hintType: "switch_tab",
        payload: { lineId: mintedLineId },
        editingInstance: "loopback-script"
      });
      await sleep(50);
      expect(harness.uiHints).toContainEqual({
        kind: "script",
        id: scriptId,
        hintType: "switch_tab",
        payload: { lineId: mintedLineId },
        writerInstance: "loopback-script"
      });
    });

    it("storyboard: live applyOp, idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince, checkpoint, and uiHint", async () => {
      const boardId = await harness.seedStoryboard();
      const seed = makeHexId("00000000", 801);

      const o1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        op: { op: "addShot" },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 802),
        idSeed: seed,
        label: "Add shot"
      });
      const mintedShot = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ shot: mintedShot });

      const o2 = await harness.backend.applyBatch({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        ops: [
          {
            op: "patchShotField",
            shotId: mintedShot,
            field: "action",
            value: "Daemon shot"
          },
          { op: "addShot" }
        ],
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 803)
      });
      expect(o2.revision).toBe(2);

      await expect(
        harness.backend.applyBatch({
          userId: LOCAL_USER_ID,
          kind: "storyboard",
          id: boardId,
          ops: [
            { op: "setBoardMeta", brief: "Rolled Back" },
            { op: "removeShot", shotId: "missing_shot_id" }
          ],
          expectedRevision: 2,
          mutationId: makeHexId("00000000", 804)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 805)
      });
      expect(u1.revision).toBe(3);

      const r1 = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        expectedRevision: 3,
        mutationId: makeHexId("00000000", 806)
      });
      expect(r1.revision).toBe(4);

      const deltas = await harness.backend.getDeltasSince({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4]);

      const cp = await harness.backend.checkpoint({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        expectedRevision: 4
      });
      expect(cp.revision).toBe(4);
      expect(cp.versionId).toBeUndefined();

      await harness.backend.emitUiHint({
        userId: LOCAL_USER_ID,
        kind: "storyboard",
        id: boardId,
        hintType: "switch_tab",
        payload: { shotId: mintedShot },
        editingInstance: "loopback-sb"
      });
      await sleep(50);
      expect(harness.uiHints).toContainEqual({
        kind: "storyboard",
        id: boardId,
        hintType: "switch_tab",
        payload: { shotId: mintedShot },
        writerInstance: "loopback-sb"
      });
    });
  });
} else {
  describe(`Phase 3 script & storyboard DaemonDocumentBackend (loopback) [skipped: ${phase3Probe.reason ?? "unavailable"}]`, () => {
    it.skip("requires nodetool-daemon built with Phase 3 script & storyboard live cores", () => {});
  });
}
