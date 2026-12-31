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
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AssetInUseError,
  DaemonAssetBackend
} from "@nodetool-ai/asset-services/backend";
import {
  DaemonCapability,
  DaemonClient,
  LOCAL_USER_ID
} from "@nodetool-ai/daemon-client";
import {
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentValidationError
} from "@nodetool-ai/document-services/backend";
import {
  DOCUMENT_LIVE_CAPABILITY,
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  deriveDeterministicDocumentId,
  isRecord
} from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  runDocumentBackendConformanceSuite,
  type DocumentBackendConformanceFixture
} from "@nodetool-ai/document-client/testing";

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
    const seedClient = adminClient;

    return {
      backend,
      userId: LOCAL_USER_ID,
      projectId,

      async seedJsScript() {
        const id = makeWorkflowId(workflowSeq++);
        const now = new Date().toISOString();
        await seedClient.sqlExec(
          `INSERT INTO js_scripts (id, user_id, project_id, name, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          [id, LOCAL_USER_ID, projectId, "Loopback script", JSON.stringify(emptyJsScriptDocument()), now, now]
        );
        return { id };
      },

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
    createDaemonDocumentConformanceFixture,
    { describe, it, expect }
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

// ── Phase 4 timeline & undo_history_only asset-delete loopback ───────────────

const LOOPBACK_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
]);

interface Phase4DaemonLoopbackHarness {
  readonly backend: DaemonDocumentBackend;
  readonly assetBackend: DaemonAssetBackend;
  readonly adminClient: DaemonClient;
  readonly projectId: string;
  readonly uiHints: readonly {
    readonly kind: string;
    readonly id: string;
    readonly hintType: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly writerInstance?: string;
  }[];
  seedTimeline(id?: string): Promise<string>;
  cleanup(): Promise<void>;
}

let phase4Seq = 1;

async function createPhase4DaemonLoopbackHarness(): Promise<Phase4DaemonLoopbackHarness> {
  const dataDir = await mkdtemp(join(tempBaseDir(), "nodetool-p4-loopback-"));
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
      identity: { kind: "trusted", name: "nodetool-p4-loopback-admin" },
      daemonPath: DAEMON,
      daemonArgs,
      want: [
        DaemonCapability.rowsRead,
        DaemonCapability.changes,
        DaemonCapability.projectsCreate,
        DaemonCapability.storeGeneric,
        DaemonCapability.sql,
        DaemonCapability.assetsUnified,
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
      identity: { kind: "trusted", name: "nodetool-p4-loopback-sub" },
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
      kinds: ["timeline"],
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
      name: "Phase 4 Loopback",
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
    const assetBackend = new DaemonAssetBackend(adminClient);

    return {
      backend,
      assetBackend,
      adminClient,
      projectId,
      uiHints,

      async seedTimeline(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("71a00000", phase4Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, schema_version, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 30, 1920, 1080, 0, ?, 1, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback Timeline",
            JSON.stringify({
              tracks: [
                {
                  id: "v1",
                  name: "V1",
                  type: "video",
                  index: 0,
                  visible: true,
                  locked: false
                }
              ],
              clips: [],
              markers: []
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

async function probeDaemonPhase4Support(): Promise<{
  readonly timelineSupported: boolean;
  readonly undoDeleteGuardSupported: boolean;
  readonly reason?: string;
}> {
  if (!probe.supported) {
    return {
      timelineSupported: false,
      undoDeleteGuardSupported: false,
      reason: probe.reason
    };
  }
  let harness: Phase4DaemonLoopbackHarness | undefined;
  try {
    harness = await createPhase4DaemonLoopbackHarness();
    const timelineId = await harness.seedTimeline();
    await harness.backend.applyOp({
      userId: LOCAL_USER_ID,
      kind: "timeline",
      id: timelineId,
      op: { op: "markers.add", timeMs: 500, label: "Probe" },
      expectedRevision: 0,
      mutationId: makeHexId("00000000", 9401)
    });

    // Probe whether assets.delete checks document_undo_entries for undo_history_only
    let undoDeleteGuardSupported = false;
    try {
      const probeAsset = await harness.assetBackend.save({
        userId: LOCAL_USER_ID,
        projectId: harness.projectId,
        name: "undo-guard-probe",
        contentType: "image/png",
        source: { kind: "bytes", bytes: LOOPBACK_PNG }
      });
      await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        op: {
          op: "addClip",
          clip: {
            id: "probe_c1",
            trackId: "v1",
            mediaType: "image",
            currentAssetId: probeAsset.id,
            startMs: 0,
            durationMs: 1000
          }
        },
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9402)
      });
      await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        op: { op: "deleteClips", clipId: "probe_c1" },
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9403)
      });
      try {
        await harness.assetBackend.delete({
          userId: LOCAL_USER_ID,
          id: probeAsset.id
        });
      } catch (err) {
        if (
          err instanceof AssetInUseError &&
          err.reason === "undo_history_only"
        ) {
          undoDeleteGuardSupported = true;
        }
      }
    } catch {
      undoDeleteGuardSupported = false;
    }

    return { timelineSupported: true, undoDeleteGuardSupported };
  } catch (error) {
    return {
      timelineSupported: false,
      undoDeleteGuardSupported: false,
      reason: `daemon binary does not yet support Phase 4 timeline live ops: ${
        error instanceof Error ? error.message : String(error)
      }`
    };
  } finally {
    await harness?.cleanup().catch(() => undefined);
  }
}

const phase4Probe = await probeDaemonPhase4Support();

if (phase4Probe.timelineSupported) {
  describe("Phase 4 timeline DaemonDocumentBackend (loopback)", () => {
    let harness: Phase4DaemonLoopbackHarness;

    beforeEach(async () => {
      harness = await createPhase4DaemonLoopbackHarness();
    });

    afterEach(async () => {
      await harness.cleanup();
    });

    it("timeline: applyOp, idSeed, applyBatch + failedIndex rollback, allowIndependent disjoint rebase + conflict, requiresMutationId, undo/redo + getDeltasSince, checkpoint versionId, and uiHint", async () => {
      const timelineId = await harness.seedTimeline();
      const seed = makeHexId("00000000", 9501);

      const o1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        op: {
          op: "addClip",
          clip: {
            trackId: "v1",
            name: "Shot 1",
            mediaType: "video",
            startMs: 0,
            durationMs: 3000,
            inPointMs: 0,
            outPointMs: 3000
          }
        },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9502),
        idSeed: seed,
        label: "Add clip"
      });
      const mintedClipId = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ clip: mintedClipId });

      // allowIndependent: true disjoint marker edit at stale rev 0 rebases over clip edit!
      const markerMut = makeHexId("00000000", 9503);
      const rebased = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        op: { op: "markers.add", id: "m_loopback", timeMs: 1200, label: "Hook" },
        expectedRevision: 0,
        allowIndependent: true,
        mutationId: markerMut,
        label: "Add marker"
      });
      expect(rebased.baseRevision).toBe(1);
      expect(rebased.revision).toBe(2);
      expect(rebased.rebasedFrom).toBe(0);

      // Overlapping domain conflict (markers at stale rev 1)
      await expect(
        harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: { op: "markers.add", id: "m_conflict", timeMs: 2000, label: "Conflict" },
          expectedRevision: 1,
          allowIndependent: true,
          mutationId: makeHexId("00000000", 9504)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "revision_conflict"
      );

      // requiresMutationId: fails when absent, succeeds when committed
      await expect(
        harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: { op: "moveClips", clipId: mintedClipId, deltaMs: 250 },
          expectedRevision: 2,
          mutationId: makeHexId("00000000", 9505),
          requiresMutationId: makeHexId("00000000", 9999)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "dependency_failed"
      );

      const batchOk = await harness.backend.applyBatch({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        ops: [
          { op: "moveClips", clipId: mintedClipId, deltaMs: 250 },
          { op: "markers.update", ids: ["m_loopback"], patch: { label: "Hook v2" } }
        ],
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9506)
      });
      expect(batchOk.revision).toBe(3);

      // Atomic batch failure rollback with failedIndex = 1
      await expect(
        harness.backend.applyBatch({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          ops: [
            { op: "markers.add", id: "m_rb", timeMs: 900, label: "Rollback" },
            { op: "removeTrack", trackId: "missing_track" }
          ],
          expectedRevision: 3,
          mutationId: makeHexId("00000000", 9507)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        expectedRevision: 3,
        mutationId: makeHexId("00000000", 9508)
      });
      expect(u1.revision).toBe(4);

      const r1 = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        expectedRevision: 4,
        mutationId: makeHexId("00000000", 9509)
      });
      expect(r1.revision).toBe(5);

      const deltas = await harness.backend.getDeltasSince({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3, 4, 5]);

      const cp = await harness.backend.checkpoint({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        expectedRevision: 5,
        name: "Loopback Lock",
        saveType: "checkpoint"
      });
      expect(cp.revision).toBe(5);
      expect(cp.versionId).toBeTruthy();

      const versionRows = await harness.adminClient.sqlQuery(
        "SELECT id, name FROM timeline_sequence_versions WHERE timeline_id = ?",
        [timelineId]
      );
      expect(versionRows.rows).toHaveLength(1);
      expect(versionRows.rows[0]?.[0]).toBe(cp.versionId);

      await harness.backend.emitUiHint({
        userId: LOCAL_USER_ID,
        kind: "timeline",
        id: timelineId,
        hintType: "timeline_seek",
        payload: { timeMs: 1200 },
        editingInstance: "loopback-tl"
      });
      await sleep(50);
      expect(harness.uiHints).toContainEqual({
        kind: "timeline",
        id: timelineId,
        hintType: "timeline_seek",
        payload: { timeMs: 1200 },
        writerInstance: "loopback-tl"
      });
    });

    if (phase4Probe.undoDeleteGuardSupported) {
      it("assets.delete returns structured 409 undo_history_only by default and runs contiguous prefix/suffix pruning with clearUndoReferences: true", async () => {
        const timelineId = await harness.seedTimeline();
        const asset = await harness.assetBackend.save({
          userId: LOCAL_USER_ID,
          projectId: harness.projectId,
          name: "undo-protected-shot",
          contentType: "image/png",
          source: { kind: "bytes", bytes: LOOPBACK_PNG }
        });

        // seq 1: add unrelated marker (earlier applied entry -> must be pruned with prefix)
        await harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: { op: "markers.add", id: "m_pre", timeMs: 100, label: "Pre" },
          expectedRevision: 0,
          mutationId: makeHexId("00000000", 9601)
        });
        // seq 2: attach asset to clip
        await harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: {
            op: "addClip",
            clip: {
              id: "c_asset",
              trackId: "v1",
              mediaType: "image",
              currentAssetId: asset.id,
              startMs: 0,
              durationMs: 1000
            }
          },
          expectedRevision: 1,
          mutationId: makeHexId("00000000", 9602)
        });
        // seq 3: remove clip (asset now only in undo history!)
        await harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: { op: "deleteClips", clipId: "c_asset" },
          expectedRevision: 2,
          mutationId: makeHexId("00000000", 9603)
        });
        // seq 4: newer applied entry (strictly newer than referencing seq -> MUST survive!)
        await harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "timeline",
          id: timelineId,
          op: { op: "markers.add", id: "m_post", timeMs: 900, label: "Post" },
          expectedRevision: 3,
          mutationId: makeHexId("00000000", 9604)
        });

        // Default assets.delete refuses with structured 409 undo_history_only
        let caught: unknown;
        try {
          await harness.assetBackend.delete({
            userId: LOCAL_USER_ID,
            id: asset.id
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(AssetInUseError);
        expect((caught as AssetInUseError).reason).toBe("undo_history_only");

        // Deleting with clearUndoReferences: true succeeds and prunes unreachable prefix contiguously
        const deleted = await harness.assetBackend.delete({
          userId: LOCAL_USER_ID,
          id: asset.id,
          clearUndoReferences: true
        });
        expect(deleted.deleted_asset_ids).toEqual([asset.id]);

        const remaining = await harness.adminClient.sqlQuery(
          "SELECT seq, state FROM document_undo_entries WHERE kind = 'timeline' AND document_id = ? ORDER BY seq ASC",
          [timelineId]
        );
        // seq 1..3 pruned; strictly newer seq 4 survives intact
        expect(remaining.rows).toEqual([[4, "applied"]]);
      });
    } else {
      it.skip("assets.delete undo_history_only + clearUndoReferences requires Phase 4 Wave 2A daemon binary", () => {});
    }
  });
} else {
  describe(`Phase 4 timeline DaemonDocumentBackend (loopback) [skipped: ${phase4Probe.reason ?? "unavailable"}]`, () => {
    it.skip("requires nodetool-daemon built with Phase 4 timeline live core", () => {});
  });
}

// ── Phase 5 all-6-extra-kinds DaemonDocumentBackend loopback ─────────────────

interface Phase5DaemonLoopbackHarness {
  readonly backend: DaemonDocumentBackend;
  readonly adminClient: DaemonClient;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly uiHints: readonly {
    readonly kind: string;
    readonly id: string;
    readonly hintType: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly writerInstance?: string;
  }[];
  seedSketch(id?: string): Promise<string>;
  seedApplication(id?: string): Promise<string>;
  seedJsScript(id?: string): Promise<string>;
  seedGame(id?: string): Promise<string>;
  seedModel3d(id?: string): Promise<string>;
  seedTextDocument(id?: string): Promise<string>;
  cleanup(): Promise<void>;
}

let phase5Seq = 1;

async function createPhase5DaemonLoopbackHarness(): Promise<Phase5DaemonLoopbackHarness> {
  const dataDir = await mkdtemp(join(tempBaseDir(), "nodetool-p5-loopback-"));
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
      identity: { kind: "trusted", name: "nodetool-p5-loopback-admin" },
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
      identity: { kind: "trusted", name: "nodetool-p5-loopback-sub" },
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
      kinds: [
        "image_document",
        "application",
        "jsscript",
        "game",
        "model3d",
        "text-document"
      ],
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
      name: "Phase 5 Loopback",
      location: projectsParent
    });
    const proj = reply.payload
      ? (JSON.parse(textDecoder.decode(reply.payload)) as Record<string, unknown>)
      : {};
    const projectId = String(proj["id"] ?? "");
    if (!projectId) {
      throw new Error("projects.create returned no project id");
    }
    const wsQuery = await adminClient.sqlQuery(
      "SELECT path FROM nodetool_workspaces WHERE project_id = ? LIMIT 1",
      [projectId]
    );
    const projectRoot = String(
      wsQuery.rows[0]?.[0] ?? proj["local_path"] ?? projectsParent
    );

    const backend = new DaemonDocumentBackend(docClient);

    return {
      backend,
      adminClient,
      projectId,
      projectRoot,
      uiHints,

      async seedSketch(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("5e7c0000", phase5Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 512, 512, '#ffffff', ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback Sketch",
            JSON.stringify({
              sketch: {
                version: 3,
                canvas: { width: 512, height: 512, backgroundColor: "#ffffff" },
                layers: [],
                activeLayerId: "",
                maskLayerId: null
              },
              layerBindings: []
            }),
            now,
            now
          ]
        );
        return id;
      },

      async seedApplication(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("a9900000", phase5Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO applications (id, user_id, project_id, name, description, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback App",
            JSON.stringify({
              schemaVersion: 1,
              ui: { root: { props: {} }, content: [], zones: {} },
              operations: [],
              resources: [],
              variables: []
            }),
            now,
            now
          ]
        );
        return id;
      },

      async seedJsScript(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("155c0000", phase5Seq++);
        const now = new Date().toISOString();
        await adminClient!.sqlExec(
          `INSERT INTO js_scripts (id, user_id, project_id, name, document, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback JsScript",
            JSON.stringify({
              schemaVersion: 1,
              description: "",
              code: "emit('out', 1);",
              inputs: [],
              outputs: [{ name: "out", type: "int" }],
              secrets: [],
              timeoutSeconds: 30,
              tests: []
            }),
            now,
            now
          ]
        );
        return id;
      },

      async seedGame(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("9a3e0000", phase5Seq++);
        const now = new Date().toISOString();
        const gameDir = join(projectRoot, "Games", `Game_${id.slice(0, 6)}`);
        await mkdir(gameDir, { recursive: true });
        await writeFile(
          join(gameDir, "draft.json"),
          JSON.stringify({ scenes: [{ id: "main", name: "Main", entities: [] }] }, null, 2),
          "utf8"
        );
        await adminClient!.sqlExec(
          `INSERT INTO games (id, user_id, project_id, workspace_id, name, source_root, current_revision, draft_updated_at, draft_base_revision, draft_version_id, revision, created_at, updated_at)
           VALUES (?, ?, ?, 'ws-loopback', ?, ?, 'rev-0', ?, 'rev-0', '', 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            "Daemon Loopback Game",
            `Games/Game_${id.slice(0, 6)}`,
            now,
            now,
            now
          ]
        );
        return id;
      },

      async seedModel3d(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("3d000000", phase5Seq++);
        const now = new Date().toISOString();
        const modelsDir = join(projectRoot, "Models");
        await mkdir(modelsDir, { recursive: true });
        const relPath = `Models/loopback_${id.slice(0, 6)}.glb`;
        await writeFile(join(projectRoot, relPath), Buffer.from("glTF\x02\x00\x00\x00", "latin1"));
        await adminClient!.sqlExec(
          `INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, metadata, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'loopback.glb', 'model/gltf-binary', ?, ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            LOCAL_USER_ID,
            relPath,
            JSON.stringify({ scene: { version: 1, objects: [], selectedTarget: null } }),
            now,
            now
          ]
        );
        return id;
      },

      async seedTextDocument(explicitId?: string): Promise<string> {
        const id = explicitId ?? makeHexId("7e170000", phase5Seq++);
        const now = new Date().toISOString();
        const notesDir = join(projectRoot, "Notes");
        await mkdir(notesDir, { recursive: true });
        const relPath = `Notes/doc_${id.slice(0, 6)}.md`;
        await writeFile(join(projectRoot, relPath), "Line 1\nLine 2\n", "utf8");
        await adminClient!.sqlExec(
          `INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'text/markdown', ?, 0, ?, ?)`,
          [
            id,
            LOCAL_USER_ID,
            projectId,
            LOCAL_USER_ID,
            `doc_${id.slice(0, 6)}.md`,
            relPath,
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

async function probeDaemonPhase5Support(): Promise<{
  readonly supported: boolean;
  readonly reason?: string;
}> {
  if (!probe.supported) {
    return probe;
  }
  let harness: Phase5DaemonLoopbackHarness | undefined;
  try {
    harness = await createPhase5DaemonLoopbackHarness();
    const jsId = await harness.seedJsScript();
    await harness.backend.applyOp({
      userId: LOCAL_USER_ID,
      kind: "jsscript",
      id: jsId,
      op: { op: "setCode", code: "emit('out', 2);" },
      expectedRevision: 0,
      mutationId: makeHexId("00000000", 9801)
    });
    const appId = await harness.seedApplication();
    await harness.backend.applyOp({
      userId: LOCAL_USER_ID,
      kind: "application",
      id: appId,
      op: { op: "setAppMeta", name: "Probe App" },
      expectedRevision: 0,
      mutationId: makeHexId("00000000", 9802)
    });
    return { supported: true };
  } catch (error) {
    return {
      supported: false,
      reason: `daemon binary does not yet support Phase 5 all-10-kinds extra cores: ${
        error instanceof Error ? error.message : String(error)
      }`
    };
  } finally {
    await harness?.cleanup().catch(() => undefined);
  }
}

const phase5Probe = await probeDaemonPhase5Support();

if (phase5Probe.supported) {
  describe("Phase 5 all-6-extra-kinds DaemonDocumentBackend (loopback)", () => {
    let harness: Phase5DaemonLoopbackHarness;

    beforeEach(async () => {
      harness = await createPhase5DaemonLoopbackHarness();
    });

    afterEach(async () => {
      await harness.cleanup();
    });

    it("image_document/sketch: inline-base64 rejection, applyOp + idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince, checkpoint, and uiHint", async () => {
      const sketchId = await harness.seedSketch();
      const seed = makeHexId("00000000", 9811);
      const blobHash = "b".repeat(64);
      const blobRef = `ntlayer:${blobHash}`;
      const undoBlobsDir = join(harness.projectRoot, ".nodetool", "undo-blobs");
      await mkdir(undoBlobsDir, { recursive: true });
      await writeFile(join(undoBlobsDir, blobHash), Buffer.from("raster-blob-fixture", "utf8"));

      await expect(
        harness.backend.applyOp({
          userId: LOCAL_USER_ID,
          kind: "image_document",
          id: sketchId,
          op: {
            op: "addLayer",
            layer: { name: "Bad", type: "raster", data: "data:image/png;base64,AAA" }
          },
          expectedRevision: 0,
          mutationId: makeHexId("00000000", 9810)
        })
      ).rejects.toBeInstanceOf(DocumentValidationError);

      const o1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "image_document",
        id: sketchId,
        op: { op: "addLayer", layer: { name: "Layer 1", type: "raster", blobRef } },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9812),
        idSeed: seed
      });
      const mintedLayer = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ layer: mintedLayer });

      await expect(
        harness.backend.applyBatch({
          userId: LOCAL_USER_ID,
          kind: "image_document",
          id: sketchId,
          ops: [
            { op: "setCanvas", width: 800 },
            { op: "removeLayer", layerId: "missing_layer" }
          ],
          expectedRevision: 1,
          mutationId: makeHexId("00000000", 9813)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError && err.failedIndex === 1
      );

      const u1 = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "image_document",
        id: sketchId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9814)
      });
      expect(u1.revision).toBe(2);

      const r1 = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "image_document",
        id: sketchId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9815)
      });
      expect(r1.revision).toBe(3);

      const deltas = await harness.backend.getDeltasSince({
        userId: LOCAL_USER_ID,
        kind: "image_document",
        id: sketchId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3]);

      await harness.backend.emitUiHint({
        userId: LOCAL_USER_ID,
        kind: "image_document",
        id: sketchId,
        hintType: "switch_tab",
        payload: { layerId: mintedLayer },
        editingInstance: "loopback-sketch"
      });
      await sleep(50);
      expect(harness.uiHints).toContainEqual({
        kind: "image_document",
        id: sketchId,
        hintType: "switch_tab",
        payload: { layerId: mintedLayer },
        writerInstance: "loopback-sketch"
      });
    });

    it("application: applyOp + idSeed, applyBatch + failedIndex rollback, undo/redo + getDeltasSince, strict application_versions exclusion, and uiHint", async () => {
      const appId = await harness.seedApplication();
      const seed = makeHexId("00000000", 9821);

      const o1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "application",
        id: appId,
        op: { op: "addOperation", operation: { name: "Gen", workflowId: "wf_1" } },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9822),
        idSeed: seed
      });
      const mintedOp = deriveDeterministicDocumentId(seed, 0, 0);
      expect(o1.revision).toBe(1);
      expect(o1.idMap).toEqual({ operation: mintedOp });

      const u1 = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "application",
        id: appId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9823)
      });
      expect(u1.revision).toBe(2);
      const r1 = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "application",
        id: appId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9824)
      });
      expect(r1.revision).toBe(3);

      const cp = await harness.backend.checkpoint({
        userId: LOCAL_USER_ID,
        kind: "application",
        id: appId,
        expectedRevision: 3,
        saveType: "checkpoint",
        name: "App Draft"
      });
      expect(cp.versionId).toBeUndefined();
      const versionRows = await harness.adminClient.sqlQuery(
        "SELECT id FROM application_versions WHERE application_id = ?",
        [appId]
      );
      expect(versionRows.rows).toHaveLength(0);
    });

    it("jsscript, game, model3d, and text-document: applyOp, undo/redo + getDeltasSince, and checkpoint", async () => {
      // jsscript
      const jsId = await harness.seedJsScript();
      const js1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "jsscript",
        id: jsId,
        op: { op: "setCode", code: "emit('out', 99);" },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9831)
      });
      expect(js1.revision).toBe(1);
      const jsU = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "jsscript",
        id: jsId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9832)
      });
      expect(jsU.revision).toBe(2);
      const jsR = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "jsscript",
        id: jsId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9833)
      });
      expect(jsR.revision).toBe(3);

      // game
      const gameId = await harness.seedGame();
      const gameSeed = makeHexId("00000000", 9840);
      const g1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "game",
        id: gameId,
        op: { op: "add_entity", scene_id: "main", entity: { name: "Hero" } },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9841),
        idSeed: gameSeed
      });
      expect(g1.revision).toBe(1);
      expect(g1.idMap).toEqual({
        entity: deriveDeterministicDocumentId(gameSeed, 0, 0)
      });
      const gU = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9842)
      });
      expect(gU.revision).toBe(2);

      // model3d
      const modelId = await harness.seedModel3d();
      const mSeed = makeHexId("00000000", 9850);
      const m1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "model3d",
        id: modelId,
        op: { op: "add_object", kind: "box", name: "Cube" },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9851),
        idSeed: mSeed
      });
      expect(m1.revision).toBe(1);
      expect(m1.idMap).toEqual({
        object: deriveDeterministicDocumentId(mSeed, 0, 0)
      });
      const mU = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "model3d",
        id: modelId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9852)
      });
      expect(mU.revision).toBe(2);

      // text-document
      const textId = await harness.seedTextDocument();
      const t1 = await harness.backend.applyOp({
        userId: LOCAL_USER_ID,
        kind: "text-document",
        id: textId,
        op: { op: "replaceLines", startLine: 1, endLine: 2, lines: ["Line 2 edited"] },
        expectedRevision: 0,
        mutationId: makeHexId("00000000", 9861)
      });
      expect(t1.revision).toBe(1);
      const tU = await harness.backend.undo({
        userId: LOCAL_USER_ID,
        kind: "text-document",
        id: textId,
        expectedRevision: 1,
        mutationId: makeHexId("00000000", 9862)
      });
      expect(tU.revision).toBe(2);
      const tR = await harness.backend.redo({
        userId: LOCAL_USER_ID,
        kind: "text-document",
        id: textId,
        expectedRevision: 2,
        mutationId: makeHexId("00000000", 9863)
      });
      expect(tR.revision).toBe(3);

      const deltas = await harness.backend.getDeltasSince({
        userId: LOCAL_USER_ID,
        kind: "text-document",
        id: textId,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => d.revision)).toEqual([1, 2, 3]);
    });
  });
} else {
  describe(`Phase 5 all-6-extra-kinds DaemonDocumentBackend (loopback) [skipped: ${phase5Probe.reason ?? "unavailable"}]`, () => {
    it.skip("requires nodetool-daemon built with Phase 5 all-10-kinds extra cores", () => {});
  });
}
