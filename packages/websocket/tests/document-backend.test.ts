import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  Application,
  Asset,
  DocumentCollaborator,
  DocumentRefs,
  ImageDocument,
  Script,
  Storyboard,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowCollaborator,
  WorkflowVersion,
  closeDb,
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries,
  getPortableDb,
  initTestDb,
  scripts,
  setScriptFileSync,
  setStoryboardFileSync,
  setTimelineFileSync,
  storyboards,
  timelineSequences,
  workflows
} from "@nodetool-ai/models";
import { AssetInUseError } from "@nodetool-ai/asset-services/backend";
import {
  DaemonDocumentBackend,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  WorkspaceDocumentBackend,
  clearDocumentBackendResolver,
  type DocumentCoreEvaluator,
  type DocumentDaemonClient
} from "@nodetool-ai/document-services/backend";
import {
  areTimelineDomainsIndependent,
  classifyTimelineDeltaDomain,
  classifyTimelineOpDomain,
  DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
  type TimelineDocumentDelta
} from "@nodetool-ai/protocol";
import { assetBackendErrorToHttpResponse } from "../src/lib/asset-backend.js";
import {
  DrizzleDocumentPersistence,
  LOCAL_DAEMON_OWNER_ID,
  connectServerDocumentBackend,
  createServerWorkspaceDocumentBackend,
  getServerDocumentBackend,
  installServerDocumentBackendResolver,
  resetServerDocumentBackendDefaults,
  setServerDocumentCoreEvaluator
} from "../src/lib/document-backend.js";
import {
  ResourceChangeBus,
  type ResourceBusSignal,
  type ResourceChange
} from "../src/lib/resource-change-bus.js";

const ASSET_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ASSET_C = "cccccccccccccccccccccccccccccccc";
const MUT_1 = "11111111111111111111111111111111";
const MUT_2 = "22222222222222222222222222222222";
const MUT_3 = "33333333333333333333333333333333";
const MUT_4 = "44444444444444444444444444444444";
const MUT_5 = "55555555555555555555555555555555";

function makeHexId(n: number): string {
  return n.toString(16).padStart(32, "0");
}

/**
 * Minimal deterministic test `DocumentCoreEvaluator` supporting `workflow`,
 * `script`, `image_document`, and `application` for Drizzle persistence and
 * security pipeline round-trip tests.
 */
function createTestCoreEvaluator(): DocumentCoreEvaluator {
  const supported = new Set([
    "workflow",
    "timeline",
    "script",
    "storyboard",
    "image_document",
    "application"
  ]);

  return {
    supportsKind: (kind) => supported.has(kind),
    applyOp({ kind, document, op, idSeed }) {
      const prev = structuredClone(document) as Record<string, unknown>;
      const next = structuredClone(document) as Record<string, unknown>;

      if (kind === "workflow") {
        const graph = (next["graph"] ?? { nodes: [], edges: [] }) as {
          nodes: Array<Record<string, unknown>>;
          edges: Array<Record<string, unknown>>;
        };
        if (op.op === "addNode") {
          const rawNode = (op["node"] ?? {}) as Record<string, unknown>;
          const nodeId =
            typeof rawNode["id"] === "string" && rawNode["id"].length > 0
              ? rawNode["id"]
              : idSeed;
          const node = { ...rawNode, id: nodeId };
          graph.nodes.push(node);
          next["graph"] = graph;
          const nextJson = JSON.stringify(next);
          return {
            ok: true,
            changed: true,
            nextDocument: next,
            nextDocumentJson: nextJson,
            payloadFormat: "delta",
            forwardPayload: nextJson,
            inversePayload: JSON.stringify(prev),
            delta: {
              kind: "workflow",
              nodes: { removed: [], upserted: [node] }
            },
            idMap: { node: nodeId }
          };
        }
        if (op.op === "setWorkflowMeta") {
          if (typeof op["name"] === "string") {
            next["name"] = op["name"];
          }
          const nextJson = JSON.stringify(next);
          return {
            ok: true,
            changed: true,
            nextDocument: next,
            nextDocumentJson: nextJson,
            payloadFormat: "delta",
            forwardPayload: nextJson,
            inversePayload: JSON.stringify(prev),
            delta: {
              kind: "workflow",
              meta: { set: { name: next["name"] }, unset: [] }
            }
          };
        }
      }

      if (op.op === "setField") {
        const key = String(op["key"] ?? "value");
        next[key] = op["value"];
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: { kind, set: { [key]: op["value"] } }
        };
      }

      if (kind === "script" && op.op === "setScriptMeta") {
        const wrapped: Record<string, unknown> = {
          document: next
        };
        if (typeof op["name"] === "string") wrapped["name"] = op["name"];
        if (typeof op["timelineId"] === "string" || op["timelineId"] === null) {
          wrapped["timelineId"] = op["timelineId"];
        }
        if (
          typeof op["storyboardId"] === "string" ||
          op["storyboardId"] === null
        ) {
          wrapped["storyboardId"] = op["storyboardId"];
        }
        const nextJson = JSON.stringify(wrapped);
        return {
          ok: true,
          changed: true,
          nextDocument: wrapped,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "script",
            meta: { set: { name: op["name"] }, unset: [] }
          }
        };
      }

      if (kind === "script" && op.op === "appendScriptTake") {
        const sections = Array.isArray(next["sections"])
          ? (next["sections"] as Array<Record<string, unknown>>)
          : [];
        const lineId = String(op["lineId"] ?? "");
        const takeObj = (op["take"] ?? {}) as Record<string, unknown>;
        for (const section of sections) {
          const lines = Array.isArray(section["lines"])
            ? (section["lines"] as Array<Record<string, unknown>>)
            : [];
          for (const line of lines) {
            if (line["id"] === lineId) {
              const takes = Array.isArray(line["takes"])
                ? [...(line["takes"] as unknown[])]
                : [];
              takes.push(takeObj);
              line["takes"] = takes;
              line["currentTakeId"] = takeObj["id"] ?? null;
            }
          }
        }
        next["sections"] = sections;
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "script",
            lines: {
              fields: [
                {
                  id: lineId,
                  set: { currentTakeId: takeObj["id"] ?? null },
                  unset: []
                }
              ]
            }
          }
        };
      }

      if (kind === "storyboard" && op.op === "setBoardMeta") {
        if (typeof op["brief"] === "string") next["brief"] = op["brief"];
        if (typeof op["style"] === "string") next["style"] = op["style"];
        if (typeof op["aspectRatio"] === "string") {
          next["aspectRatio"] = op["aspectRatio"];
        }
        const hasEnvelopeFields =
          typeof op["name"] === "string" ||
          typeof op["timelineId"] === "string" ||
          op["timelineId"] === null;
        const outDoc: Record<string, unknown> = hasEnvelopeFields
          ? {
              document: next,
              ...(typeof op["name"] === "string" && { name: op["name"] }),
              ...((typeof op["timelineId"] === "string" ||
                op["timelineId"] === null) && { timelineId: op["timelineId"] })
            }
          : next;
        const nextJson = JSON.stringify(outDoc);
        return {
          ok: true,
          changed: true,
          nextDocument: outDoc,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "storyboard",
            meta: { set: { brief: next["brief"] }, unset: [] }
          }
        };
      }

      if (kind === "timeline" && op.op === "markers.add") {
        const markers = Array.isArray(next["markers"])
          ? [...(next["markers"] as Array<Record<string, unknown>>)]
          : [];
        const markerId =
          typeof op["id"] === "string" && op["id"].length > 0
            ? op["id"]
            : `m_${idSeed.slice(0, 8)}`;
        const marker = {
          id: markerId,
          timeMs: Number(op["timeMs"] ?? 0),
          ...(typeof op["label"] === "string" && { label: op["label"] })
        };
        markers.push(marker);
        next["markers"] = markers;
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "timeline",
            markers: {
              removed: [],
              inserted: [{ index: markers.length - 1, marker }]
            }
          },
          idMap: { marker: markerId }
        };
      }

      if (kind === "timeline" && op.op === "addClip") {
        const clips = Array.isArray(next["clips"])
          ? [...(next["clips"] as Array<Record<string, unknown>>)]
          : [];
        const rawClip = (op["clip"] ?? {}) as Record<string, unknown>;
        const clipId =
          typeof rawClip["id"] === "string" && rawClip["id"].length > 0
            ? rawClip["id"]
            : `c_${idSeed.slice(0, 8)}`;
        const clip = { ...rawClip, id: clipId };
        clips.push(clip);
        next["clips"] = clips;
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "timeline",
            removed: [],
            inserted: [{ index: clips.length - 1, clip }]
          },
          idMap: { clip: clipId }
        };
      }

      if (kind === "timeline" && op.op === "setTimelineMeta") {
        const setFields: Record<string, unknown> = {};
        for (const key of ["name", "fps", "width", "height", "durationMs"] as const) {
          if (op[key] !== undefined) {
            next[key] = op[key];
            setFields[key] = op[key];
          }
        }
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "timeline",
            metadata: { set: setFields, unset: [] }
          }
        };
      }

      if (kind === "storyboard" && op.op === "assignShotMedia") {
        const shots = Array.isArray(next["shots"])
          ? (next["shots"] as Array<Record<string, unknown>>)
          : [];
        const shotId = String(op["shotId"] ?? "");
        const assetId = String(op["assetId"] ?? "");
        const key = op["mediaKind"] === "video" ? "clip" : "keyframe";
        const ref = {
          type: op["mediaKind"] === "video" ? "video" : "image",
          asset_id: assetId,
          uri: `asset://${assetId}`
        };
        for (const shot of shots) {
          if (shot["id"] === shotId) {
            shot[key] = ref;
          }
        }
        next["shots"] = shots;
        const nextJson = JSON.stringify(next);
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: nextJson,
          payloadFormat: "delta",
          forwardPayload: nextJson,
          inversePayload: JSON.stringify(prev),
          delta: {
            kind: "storyboard",
            shots: {
              fields: [{ id: shotId, set: { [key]: ref }, unset: [] }]
            }
          }
        };
      }

      return {
        ok: false,
        errorCode: "validation",
        message: `Unsupported test op: ${op.op}`
      };
    },
    applyBatch({ kind, document, ops, idSeed }) {
      const prev = structuredClone(document);
      let current = structuredClone(document);
      const idMap: Record<string, string> = {};
      for (let i = 0; i < ops.length; i += 1) {
        const step = this.applyOp({
          kind,
          document: current,
          op: ops[i],
          idSeed,
          batchOpIndex: i
        });
        if ("then" in step) {
          throw new Error("Unexpected async step");
        }
        if (!step.ok) {
          return { ...step, failedIndex: i };
        }
        current = step.nextDocument;
        if (step.idMap) {
          Object.assign(idMap, step.idMap);
        }
      }
      const nextJson = JSON.stringify(current);
      return {
        ok: true,
        changed: true,
        nextDocument: current,
        nextDocumentJson: nextJson,
        payloadFormat: "delta",
        forwardPayload: nextJson,
        inversePayload: JSON.stringify(prev),
        delta: { kind, batchSize: ops.length },
        ...(Object.keys(idMap).length > 0 && { idMap })
      };
    },
    applyUndoPayload({ kind, payload }) {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      return {
        ok: true,
        nextDocument: parsed,
        nextDocumentJson: payload,
        delta: { kind, restored: true }
      };
    },
    tryRebaseIndependentOp(args) {
      if (args.kind !== "timeline") {
        return null;
      }
      const incomingDomain = classifyTimelineOpDomain(args.op.op);
      for (const entry of args.interveningDeltas) {
        if (!entry.delta || entry.deltaOmitted) {
          return null;
        }
        const interveningDomain = classifyTimelineDeltaDomain(
          entry.delta as TimelineDocumentDelta
        );
        if (!areTimelineDomainsIndependent(incomingDomain, interveningDomain)) {
          return null;
        }
      }
      return this.applyOp({
        kind: args.kind,
        document: args.document,
        op: args.op,
        idSeed: args.idSeed,
        batchOpIndex: args.batchOpIndex,
        nodeTypeContracts: args.nodeTypeContracts,
        allowIndependent: args.allowIndependent
      });
    },
    composeForwardPayload({ nextForwardPayload }) {
      return nextForwardPayload;
    },
    composeInversePayload({ earlierInversePayload }) {
      return earlierInversePayload;
    }
  };
}

function makeFakeDaemonClient(
  caps: readonly string[],
  overrides: Partial<DocumentDaemonClient> = {}
): DocumentDaemonClient {
  return {
    welcome: { owner: LOCAL_DAEMON_OWNER_ID, capabilities: [...caps] },
    capabilities: new Set(caps),
    call: vi.fn(async () => ({ result: {} })),
    close: vi.fn(async () => undefined),
    ...overrides
  };
}

describe("packages/websocket document-backend (R8, security, Drizzle SQLite persistence)", () => {
  beforeEach(async () => {
    await initTestDb();
    clearDocumentBackendResolver();
    resetServerDocumentBackendDefaults();
  });

  afterEach(async () => {
    setScriptFileSync(null);
    setStoryboardFileSync(null);
    setTimelineFileSync(null);
    clearDocumentBackendResolver();
    resetServerDocumentBackendDefaults();
    await closeDb();
    vi.restoreAllMocks();
  });

  describe("R8 tenant routing & §6.5 retire upgrade handoff", () => {
    it("routes only local owner '1' on active daemon to DaemonDocumentBackend and all other tenants/configs to WorkspaceDocumentBackend", () => {
      const daemonClient = makeFakeDaemonClient(DOCUMENT_LIVE_REQUIRED_CAPABILITIES);
      const daemonBackend = new DaemonDocumentBackend(daemonClient);
      const workspaceBackend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      let usingDaemon = true;
      let enforceAuth = false;
      let authProvider: string | undefined;

      installServerDocumentBackendResolver({
        usingDaemonDb: () => usingDaemon,
        daemonBackend,
        workspaceBackend,
        enforceAuth: () => enforceAuth,
        authProvider: () => authProvider
      });

      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(daemonBackend);
      expect(getServerDocumentBackend("user_bob")).toBe(workspaceBackend);

      // Multi-tenant / enforceAuth / Supabase / OIDC must never select daemon even for userId "1".
      enforceAuth = true;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      enforceAuth = false;

      authProvider = "supabase";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = "oidc";
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
      authProvider = undefined;

      usingDaemon = false;
      expect(getServerDocumentBackend(LOCAL_DAEMON_OWNER_ID)).toBe(workspaceBackend);
    });

    it("retires a stale daemon lacking documents.live.v1 and upgrades or falls back as a whole", async () => {
      const stale = makeFakeDaemonClient(["changes.v1", "rows.read.v1"]);
      const upgraded = makeFakeDaemonClient(DOCUMENT_LIVE_REQUIRED_CAPABILITIES);
      const retireDaemon = vi.fn(async () => undefined);
      let attempt = 0;

      const handle = await connectServerDocumentBackend({
        database: "/tmp/test-nodetool.sqlite3",
        connectClient: async () => (++attempt === 1 ? stale : upgraded),
        retireDaemon
      });

      expect(handle.mode).toBe("daemon");
      expect(handle.retired).toBe(true);
      expect(handle.daemonBackend).toBeInstanceOf(DaemonDocumentBackend);
      expect(retireDaemon).toHaveBeenCalledTimes(1);
      expect(stale.close).toHaveBeenCalledTimes(1);
      await handle.close();

      // When upgraded daemon STILL lacks documents.live.v1, falls back to WorkspaceDocumentBackend.
      const stillStale = makeFakeDaemonClient(["changes.v1"]);
      const fallbackHandle = await connectServerDocumentBackend({
        database: "/tmp/test-nodetool.sqlite3",
        connectClient: async () => stillStale,
        retireDaemon: vi.fn(async () => undefined)
      });
      expect(fallbackHandle.mode).toBe("workspace_fallback");
      expect(fallbackHandle.daemonBackend).toBeNull();
      expect(fallbackHandle.workspaceBackend).toBeInstanceOf(WorkspaceDocumentBackend);
      expect(fallbackHandle.retired).toBe(true);
      await fallbackHandle.close();
    });

    it("wires injectable DocumentCoreEvaluator into default getServerDocumentBackend()", async () => {
      setServerDocumentCoreEvaluator(createTestCoreEvaluator());
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Default Resolver Test",
        graph: { nodes: [], edges: [] }
      });

      const backend = getServerDocumentBackend("owner_1");
      expect(backend).toBeInstanceOf(WorkspaceDocumentBackend);
      const outcome = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Renamed via Evaluator" },
        expectedRevision: 0,
        mutationId: MUT_1
      });
      expect(outcome.revision).toBe(1);
      const snap = await backend.getSnapshot({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id
      });
      expect((snap.document as { name: string }).name).toBe("Renamed via Evaluator");
    });
  });

  describe("WorkflowCollaborator & DocumentCollaborator authorization + cross-user undo", () => {
    it("allows WorkflowCollaborator editors, refuses viewers and non-collaborators, and enforces cross-user undo confirmation", async () => {
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Shared Workflow",
        graph: { nodes: [], edges: [] }
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });
      await WorkflowCollaborator.upsert({
        workflowId: wf.id,
        userId: "viewer_c",
        role: "viewer",
        invitedBy: "owner_a"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      // Non-collaborator refused on both snapshot and applyOp.
      await expect(
        backend.getSnapshot({ userId: "stranger_d", kind: "workflow", id: wf.id })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        backend.applyOp({
          userId: "stranger_d",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Hacked" },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Viewer can read snapshot, refused on edit.
      const viewerSnap = await backend.getSnapshot({
        userId: "viewer_c",
        kind: "workflow",
        id: wf.id
      });
      expect(viewerSnap.id).toBe(wf.id);
      await expect(
        backend.applyOp({
          userId: "viewer_c",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Viewer Edit" },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // Editor collaborator can applyOp.
      const editorOutcome = await backend.applyOp({
        userId: "editor_b",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Editor Renamed" },
        expectedRevision: 0,
        mutationId: MUT_1,
        label: "Rename"
      });
      expect(editorOutcome.revision).toBe(1);

      // Owner attempting to undo editor_b's entry requires allowCrossUserUndo: true.
      await expect(
        backend.undo({
          userId: "owner_a",
          kind: "workflow",
          id: wf.id,
          expectedRevision: 1,
          mutationId: MUT_2
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const confirmedUndo = await backend.undo({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 1,
        mutationId: MUT_3,
        allowCrossUserUndo: true
      });
      expect(confirmedUndo.revision).toBe(2);
    });

    it("enforces DocumentCollaborator editor access on shared script documents", async () => {
      const script = await Script.create<Script>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Shared Script",
        document: JSON.stringify({ cast: [], sections: [] })
      });
      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator()
      });

      const out = await backend.applyOp({
        userId: "editor_b",
        kind: "script",
        id: script.id,
        op: { op: "setField", key: "title", value: "Updated by Editor" },
        expectedRevision: 0,
        mutationId: MUT_1
      });
      expect(out.revision).toBe(1);

      await expect(
        backend.applyOp({
          userId: "stranger_x",
          kind: "script",
          id: script.id,
          op: { op: "setField", key: "title", value: "Nope" },
          expectedRevision: 1,
          mutationId: MUT_2
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
    });
  });

  describe("checkSaveAttach, publishSave, workflowSaved, and ResourceChangeBus delta forwarding", () => {
    it("refuses unauthorized third-party asset IDs via checkSaveAttach, publishes owned asset refs via publishSave, invokes host.workflowSaved, and broadcasts ResourceChangeBus deltas + ui_hint", async () => {
      await Asset.create<Asset>({
        id: ASSET_A,
        user_id: "owner_a",
        name: "owned.png",
        content_type: "image/png"
      });
      await Asset.create<Asset>({
        id: ASSET_C,
        user_id: "other_user_c",
        name: "secret.png",
        content_type: "image/png"
      });
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Attach Test",
        graph: { nodes: [], edges: [] }
      });

      const bus = new ResourceChangeBus("test-doc-backend");
      const signals: ResourceBusSignal[] = [];
      bus.subscribe((signal) => signals.push(signal));

      const workflowSaved = vi.fn(async () => undefined);
      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        bus,
        workflowSaved
      });

      // 1. Third-party private asset reference is refused with FILE_NOT_READABLE (403).
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "workflow",
          id: wf.id,
          op: {
            op: "addNode",
            node: {
              id: "n_bad",
              type: "nodetool.image.Load",
              data: { image: { uri: `asset://${ASSET_C}` } }
            }
          },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);
      expect(workflowSaved).not.toHaveBeenCalled();
      expect(signals).toHaveLength(0);

      // Verify DB revision stayed at 0 after refusal.
      const afterRefusal = await backend.getSnapshot({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id
      });
      expect(afterRefusal.revision).toBe(0);

      // 2. Owner's own asset is admitted, published to nodetool_document_ref_sets, triggers workflowSaved, and broadcasts delta.
      const outcome = await backend.applyOp({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        op: {
          op: "addNode",
          node: {
            id: "n_ok",
            type: "nodetool.image.Load",
            data: { image: { uri: `asset://${ASSET_A}` } }
          }
        },
        expectedRevision: 0,
        mutationId: MUT_2,
        editingInstance: "tab-alpha",
        label: "Add image node"
      });

      expect(outcome.revision).toBe(1);
      expect(workflowSaved).toHaveBeenCalledTimes(1);
      expect(workflowSaved.mock.calls[0]?.[0]).toMatchObject({ id: wf.id });

      // Verify publishSave wrote nodetool_document_ref_sets with ASSET_A.
      expect(await DocumentRefs.namesFile("workflow", wf.id, ASSET_A)).toBe(true);
      const sets = await DocumentRefs.listSets("workflow", wf.id);
      expect(sets.length).toBeGreaterThan(0);

      // Verify ResourceChangeBus received delta + history + revision metadata.
      expect(signals).toHaveLength(1);
      const change = signals[0] as ResourceChange;
      expect(change).toMatchObject({
        resource_type: "workflow",
        event: "updated",
        owner_user_id: "owner_a",
        writer_instance: "tab-alpha",
        revision: 1,
        base_revision: 0,
        mutation_id: MUT_2,
        delta: {
          kind: "workflow",
          nodes: {
            removed: [],
            upserted: [expect.objectContaining({ id: "n_ok" })]
          }
        },
        history: {
          canUndo: true,
          canRedo: false,
          undoLabel: "Add image node",
          undoDepth: 1,
          redoDepth: 0
        }
      });

      // 3. Advisory ui_hint broadcasts without mutating revision.
      await backend.emitUiHint({
        userId: "owner_a",
        kind: "workflow",
        id: wf.id,
        hintType: "focus_nodes",
        payload: { nodeIds: ["n_ok"] },
        editingInstance: "mcp-agent"
      });
      expect(signals).toHaveLength(2);
      expect(signals[1]).toMatchObject({
        resource_type: "workflow",
        event: "ui_hint",
        owner_user_id: "owner_a",
        writer_instance: "mcp-agent",
        ui_hint: {
          hintType: "focus_nodes",
          payload: { nodeIds: ["n_ok"] }
        }
      });
    });
  });

  describe("Drizzle SQLite persistence round-trips (undo, coalescing, deltas, mutations, checkpoint)", () => {
    it("persists revision, file_hash=NULL dirty marker, 500ms groupId coalescing, contiguous undo/redo deltas, idempotent replay, and checkpoint version rules", async () => {
      let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
      const wf = await Workflow.create<Workflow>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Initial",
        graph: { nodes: [], edges: [] },
        file_hash: "initial-file-hash"
      });

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        now: () => nowMs
      });

      // Apply 1 with groupId "typing"
      const o1 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed A" },
        expectedRevision: 0,
        mutationId: MUT_1,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename"
      });
      expect(o1.revision).toBe(1);
      expect(o1.history.undoDepth).toBe(1);

      // Verify file_hash was cleared to NULL (dirty marker per D2 §4).
      const [dbRowAfterEdit] = await getPortableDb()
        .select({ file_hash: workflows.file_hash, revision: workflows.revision })
        .from(workflows)
        .where(eq(workflows.id, wf.id));
      expect(dbRowAfterEdit.file_hash).toBeNull();
      expect(dbRowAfterEdit.revision).toBe(1);

      // Apply 2 with SAME groupId within 200ms -> coalesces into 1 undo entry!
      nowMs += 200;
      const o2 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed AB" },
        expectedRevision: 1,
        mutationId: MUT_2,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename"
      });
      expect(o2.revision).toBe(2);
      expect(o2.history.undoDepth).toBe(1);

      // Apply 3 after 600ms (> 500ms window) -> creates second undo entry!
      nowMs += 600;
      const o3 = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed ABC" },
        expectedRevision: 2,
        mutationId: MUT_3,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename again"
      });
      expect(o3.revision).toBe(3);
      expect(o3.history.undoDepth).toBe(2);

      // Idempotent retry of MUT_3 returns replayed: true with identical outcome.
      const replay = await backend.applyOp({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        op: { op: "setWorkflowMeta", name: "Typed ABC" },
        expectedRevision: 2,
        mutationId: MUT_3,
        groupId: "typing",
        editingInstance: "tab-1",
        label: "Rename again"
      });
      expect(replay.replayed).toBe(true);
      expect(replay.revision).toBe(3);

      // Reusing MUT_3 with differing arguments returns MUTATION_ID_REUSED.
      await expect(
        backend.applyOp({
          userId: "owner_1",
          kind: "workflow",
          id: wf.id,
          op: { op: "setWorkflowMeta", name: "Different!" },
          expectedRevision: 3,
          mutationId: MUT_3,
          groupId: "typing",
          editingInstance: "tab-1",
          label: "Rename again"
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "mutation_id_reused"
      );

      // Undo -> rev 4 ("Typed AB"), Redo -> rev 5 ("Typed ABC").
      const u1 = await backend.undo({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 3,
        mutationId: MUT_4
      });
      expect(u1.revision).toBe(4);
      expect(u1.history.undoDepth).toBe(1);
      expect(u1.history.redoDepth).toBe(1);

      const r1 = await backend.redo({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        expectedRevision: 4,
        mutationId: MUT_5
      });
      expect(r1.revision).toBe(5);
      expect(r1.history.undoDepth).toBe(2);
      expect(r1.history.redoDepth).toBe(0);

      // getDeltasSince(0) stays strictly contiguous across apply + coalesced apply + undo + redo!
      const deltas = await backend.getDeltasSince({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(deltas.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])).toEqual([
        [0, 1, "apply"],
        [1, 2, "apply"],
        [2, 3, "apply"],
        [3, 4, "undo"],
        [4, 5, "redo"]
      ]);

      // Checkpoint updates file_hash and creates a WorkflowVersion row.
      const ckpt = await backend.checkpoint({
        userId: "owner_1",
        kind: "workflow",
        id: wf.id,
        name: "Milestone 1",
        saveType: "checkpoint"
      });
      expect(ckpt.revision).toBe(5);
      expect(ckpt.versionId).toBeTruthy();
      expect(ckpt.fileHash).toBeTruthy();
      const versions = await WorkflowVersion.listForWorkflow(wf.id);
      expect(versions).toHaveLength(1);
      expect(versions[0].id).toBe(ckpt.versionId);

      // Application checkpoint NEVER creates an application_versions row (D1 §3).
      const app = await Application.create<Application>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Mini App",
        description: ""
      });
      const appCkpt = await backend.checkpoint({
        userId: "owner_1",
        kind: "application",
        id: app.id,
        saveType: "checkpoint"
      });
      expect(appCkpt.versionId).toBeUndefined();
      expect(appCkpt.fileHash).toBeTruthy();
    });

    it("enforces undo retention caps (30 for sketch + byte budget), delta log cap, and mutation record pruning", async () => {
      const sketch = await ImageDocument.create<ImageDocument>({
        user_id: "owner_1",
        project_id: "personal:owner_1",
        name: "Sketch Cap Test",
        document: JSON.stringify({
          sketch: { layers: [], activeLayerId: null, maskLayerId: null },
          layerBindings: []
        })
      });

      const persistence = new DrizzleDocumentPersistence({
        undoByteBudget: 16 * 1024 * 1024,
        deltaLogLimit: 10,
        mutationRecordLimit: 12
      });
      const backend = new WorkspaceDocumentBackend({
        persistence,
        evaluator: createTestCoreEvaluator()
      });

      let rev = sketch.revision;
      for (let i = 1; i <= 35; i += 1) {
        const out = await backend.applyOp({
          userId: "owner_1",
          kind: "image_document",
          id: sketch.id,
          op: { op: "setField", key: "step", value: i },
          expectedRevision: rev,
          mutationId: makeHexId(i)
        });
        rev = out.revision;
      }

      const db = getPortableDb();
      const undoRows = await db
        .select()
        .from(documentUndoEntries)
        .where(eq(documentUndoEntries.document_id, sketch.id));
      expect(undoRows).toHaveLength(30);

      const deltaRows = await db
        .select()
        .from(documentRevisionDeltas)
        .where(eq(documentRevisionDeltas.document_id, sketch.id));
      expect(deltaRows).toHaveLength(10);

      const mutationRows = await db
        .select()
        .from(documentMutations)
        .where(eq(documentMutations.document_id, sketch.id));
      expect(mutationRows).toHaveLength(12);

      // Asking for deltas before the pruned window signals fullReloadRequired.
      const prunedDeltas = await backend.getDeltasSince({
        userId: "owner_1",
        kind: "image_document",
        id: sketch.id,
        fromRevision: 0
      });
      expect(prunedDeltas.fullReloadRequired).toBe(true);
      expect(prunedDeltas.deltas).toEqual([]);
    });
  });

  describe("script & storyboard Drizzle persistence, auth, checkpoint file flush, attach rules, and ResourceChangeBus", () => {
    it("supports full live lifecycle for script (collaborator auth, checkSaveAttach/publishSave, batch, undo/redo, deltas, sync file checkpoint without draft versions, uiHint, saveLegacy)", async () => {
      await Asset.create<Asset>({
        id: ASSET_A,
        user_id: "owner_a",
        name: "take_owned.wav",
        content_type: "audio/wav"
      });
      await Asset.create<Asset>({
        id: ASSET_C,
        user_id: "other_user_c",
        name: "take_secret.wav",
        content_type: "audio/wav"
      });

      const script = await Script.create<Script>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Episode 1",
        document: JSON.stringify({
          cast: [{ id: "spk_1", name: "Host", voice: null }],
          sections: [
            {
              id: "sec_1",
              title: "Intro",
              lines: [{ id: "line_1", text: "Welcome", takes: [] }]
            }
          ]
        })
      });

      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });
      await DocumentCollaborator.upsert({
        documentType: "script",
        documentId: script.id,
        userId: "viewer_c",
        role: "viewer",
        invitedBy: "owner_a"
      });

      const syncedHashes: string[] = [];
      setScriptFileSync({
        async saved(row) {
          const fakeHash = `synced-script-hash-rev-${row.revision}`;
          syncedHashes.push(fakeHash);
          await Script.setFileState(row.id, {
            file_path: `Scripts/${row.name}.script.json`,
            file_hash: fakeHash,
            file_error: null
          });
        },
        async deleted() {},
        async deleting(_row, remove) {
          return remove();
        },
        async hasOutsideEdit() {
          return false;
        }
      });

      const bus = new ResourceChangeBus("test-script-backend");
      const signals: ResourceBusSignal[] = [];
      bus.subscribe((signal) => signals.push(signal));

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        bus
      });

      // Viewer can read snapshot, refused on edit; stranger refused on both.
      const viewerSnap = await backend.getSnapshot({
        userId: "viewer_c",
        kind: "script",
        id: script.id
      });
      expect(viewerSnap.revision).toBe(0);
      await expect(
        backend.applyOp({
          userId: "viewer_c",
          kind: "script",
          id: script.id,
          op: { op: "setScriptMeta", name: "Viewer Rename" },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        backend.getSnapshot({
          userId: "stranger_d",
          kind: "script",
          id: script.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // checkSaveAttach refuses unauthorized third-party assetId in a script take.
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "script",
          id: script.id,
          op: {
            op: "appendScriptTake",
            lineId: "line_1",
            take: {
              id: "t_bad",
              assetId: ASSET_C,
              durationMs: 1000,
              words: [],
              textSnapshot: "Welcome",
              voiceSnapshot: null,
              createdAt: "2026-12-26T12:00:00.000Z"
            }
          },
          expectedRevision: 0,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      // Owner attaches owned asset take via applyOp -> publishes refs + clears file_hash + broadcasts ResourceChangeBus delta.
      const op1 = await backend.applyOp({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        op: {
          op: "appendScriptTake",
          lineId: "line_1",
          take: {
            id: "t_ok",
            assetId: ASSET_A,
            durationMs: 1200,
            words: [],
            textSnapshot: "Welcome",
            voiceSnapshot: null,
            createdAt: "2026-12-26T12:00:00.000Z"
          }
        },
        expectedRevision: 0,
        mutationId: MUT_1,
        editingInstance: "script-tab-1",
        label: "Record take"
      });
      expect(op1.revision).toBe(1);
      expect(await DocumentRefs.namesFile("script", script.id, ASSET_A)).toBe(
        true
      );

      // Editor applies batch including metadata column update (`name`, `timelineId`, `storyboardId`).
      const batch = await backend.applyBatch({
        userId: "editor_b",
        kind: "script",
        id: script.id,
        ops: [
          {
            op: "setScriptMeta",
            name: "Episode 1 Revised",
            timelineId: "tl_linked_1",
            storyboardId: "sb_linked_1"
          }
        ],
        expectedRevision: 1,
        mutationId: MUT_2,
        editingInstance: "script-tab-2",
        label: "Update script meta"
      });
      expect(batch.revision).toBe(2);

      const [scriptRowAfterBatch] = await getPortableDb()
        .select()
        .from(scripts)
        .where(eq(scripts.id, script.id));
      expect(scriptRowAfterBatch.name).toBe("Episode 1 Revised");
      expect(scriptRowAfterBatch.timeline_id).toBe("tl_linked_1");
      expect(scriptRowAfterBatch.storyboard_id).toBe("sb_linked_1");
      expect(scriptRowAfterBatch.file_hash).toBeNull();

      // Cross-user undo by owner_a on editor_b's entry requires confirmation.
      await expect(
        backend.undo({
          userId: "owner_a",
          kind: "script",
          id: script.id,
          expectedRevision: 2,
          mutationId: MUT_3
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const undone = await backend.undo({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        expectedRevision: 2,
        mutationId: MUT_3,
        allowCrossUserUndo: true
      });
      expect(undone.revision).toBe(3);

      const redone = await backend.redo({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        expectedRevision: 3,
        mutationId: MUT_4
      });
      expect(redone.revision).toBe(4);

      const deltas = await backend.getDeltasSince({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        fromRevision: 0
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(
        deltas.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])
      ).toEqual([
        [0, 1, "apply"],
        [1, 2, "apply"],
        [2, 3, "undo"],
        [3, 4, "redo"]
      ]);

      // Checkpoint flushes project-folder file synchronously via DocumentFileSync,
      // writes no draft version row (`versionId === undefined`), and returns real fileHash.
      syncedHashes.length = 0;
      const ckpt = await backend.checkpoint({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        saveType: "checkpoint"
      });
      expect(ckpt.revision).toBe(4);
      expect(ckpt.versionId).toBeUndefined();
      expect(ckpt.fileHash).toBe("synced-script-hash-rev-4");
      expect(syncedHashes).toEqual(["synced-script-hash-rev-4"]);

      // emitUiHint broadcasts on ResourceChangeBus without advancing revision.
      await backend.emitUiHint({
        userId: "viewer_c",
        kind: "script",
        id: script.id,
        hintType: "switch_tab",
        payload: { tab: "script" },
        editingInstance: "agent-1"
      });

      const scriptSignals = signals as ResourceChange[];
      expect(scriptSignals[0]).toMatchObject({
        resource_type: "script",
        event: "updated",
        owner_user_id: "owner_a",
        revision: 1,
        base_revision: 0,
        mutation_id: MUT_1
      });
      expect(scriptSignals[scriptSignals.length - 1]).toMatchObject({
        resource_type: "script",
        event: "ui_hint",
        writer_instance: "agent-1",
        ui_hint: { hintType: "switch_tab", payload: { tab: "script" } }
      });

      // saveLegacy increments revision monotonically and appends legacy_save delta_omitted=1.
      const legacyRes = await backend.saveLegacy({
        kind: "script",
        id: script.id,
        userId: "owner_a",
        body: { name: "Legacy Saved Script" }
      });
      expect(legacyRes.row.revision).toBe(5);
      const afterLegacyDeltas = await backend.getDeltasSince({
        userId: "owner_a",
        kind: "script",
        id: script.id,
        fromRevision: 4
      });
      expect(afterLegacyDeltas.fullReloadRequired).toBe(true);
    });

    it("supports full live lifecycle for storyboard (collaborator auth, checkSaveAttach/publishSave, batch, undo/redo, deltas, sync file checkpoint without draft versions, uiHint, saveLegacy)", async () => {
      await Asset.create<Asset>({
        id: ASSET_A,
        user_id: "owner_a",
        name: "still_owned.png",
        content_type: "image/png"
      });
      await Asset.create<Asset>({
        id: ASSET_C,
        user_id: "other_user_c",
        name: "still_secret.png",
        content_type: "image/png"
      });

      const board = await Storyboard.create<Storyboard>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Commercial Board",
        document: JSON.stringify({
          screenplay: null,
          shots: [
            {
              type: "shot",
              id: "shot_1",
              index: 0,
              action: "Hero product reveal",
              status: "planned"
            }
          ],
          brief: "Launch spot",
          style: "clean",
          entityIds: [],
          aspectRatio: "16:9",
          setupStage: "done",
          genre: "commercial",
          directorModel: null,
          imageModel: null,
          videoModel: null
        })
      });
      const initialRev = board.revision; // Storyboard.beforeSave starts at 1

      await DocumentCollaborator.upsert({
        documentType: "storyboard",
        documentId: board.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });
      await DocumentCollaborator.upsert({
        documentType: "storyboard",
        documentId: board.id,
        userId: "viewer_c",
        role: "viewer",
        invitedBy: "owner_a"
      });

      const syncedHashes: string[] = [];
      setStoryboardFileSync({
        async saved(row) {
          const fakeHash = `synced-board-hash-rev-${row.revision}`;
          syncedHashes.push(fakeHash);
          await Storyboard.setFileState(row.id, {
            file_path: `Storyboards/${row.name}.storyboard.json`,
            file_hash: fakeHash,
            file_error: null
          });
        },
        async deleted() {},
        async deleting(_row, remove) {
          return remove();
        },
        async hasOutsideEdit() {
          return false;
        }
      });

      const bus = new ResourceChangeBus("test-storyboard-backend");
      const signals: ResourceBusSignal[] = [];
      bus.subscribe((signal) => signals.push(signal));

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        bus
      });

      // Viewer reads snapshot, refused on write; stranger refused on read.
      const viewerSnap = await backend.getSnapshot({
        userId: "viewer_c",
        kind: "storyboard",
        id: board.id
      });
      expect(viewerSnap.revision).toBe(initialRev);
      await expect(
        backend.applyOp({
          userId: "viewer_c",
          kind: "storyboard",
          id: board.id,
          op: { op: "setBoardMeta", brief: "Unauthorized" },
          expectedRevision: initialRev,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        backend.getSnapshot({
          userId: "stranger_d",
          kind: "storyboard",
          id: board.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // checkSaveAttach refuses third-party asset assigned to shot keyframe.
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "storyboard",
          id: board.id,
          op: {
            op: "assignShotMedia",
            shotId: "shot_1",
            mediaKind: "image",
            assetId: ASSET_C
          },
          expectedRevision: initialRev,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      // Owner attaches owned still asset via applyOp -> publishes refs + clears file_hash + broadcasts delta.
      const op1 = await backend.applyOp({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        op: {
          op: "assignShotMedia",
          shotId: "shot_1",
          mediaKind: "image",
          assetId: ASSET_A
        },
        expectedRevision: initialRev,
        mutationId: MUT_1,
        editingInstance: "board-tab-1",
        label: "Assign still"
      });
      expect(op1.revision).toBe(initialRev + 1);
      expect(
        await DocumentRefs.namesFile("storyboard", board.id, ASSET_A)
      ).toBe(true);

      // Editor runs applyBatch updating board metadata + SQL columns (`name`, `timeline_id`).
      const batch = await backend.applyBatch({
        userId: "editor_b",
        kind: "storyboard",
        id: board.id,
        ops: [
          {
            op: "setBoardMeta",
            name: "Commercial Board v2",
            brief: "Updated launch brief",
            timelineId: "tl_board_1"
          }
        ],
        expectedRevision: initialRev + 1,
        mutationId: MUT_2,
        editingInstance: "board-tab-2",
        label: "Update board meta"
      });
      expect(batch.revision).toBe(initialRev + 2);

      const [boardRowAfterBatch] = await getPortableDb()
        .select()
        .from(storyboards)
        .where(eq(storyboards.id, board.id));
      expect(boardRowAfterBatch.name).toBe("Commercial Board v2");
      expect(boardRowAfterBatch.timeline_id).toBe("tl_board_1");
      expect(boardRowAfterBatch.file_hash).toBeNull();

      // Cross-user undo requires explicit confirmation.
      await expect(
        backend.undo({
          userId: "owner_a",
          kind: "storyboard",
          id: board.id,
          expectedRevision: initialRev + 2,
          mutationId: MUT_3
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "cross_user_undo_confirmation_required"
      );

      const undone = await backend.undo({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        expectedRevision: initialRev + 2,
        mutationId: MUT_3,
        allowCrossUserUndo: true
      });
      expect(undone.revision).toBe(initialRev + 3);

      const redone = await backend.redo({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        expectedRevision: initialRev + 3,
        mutationId: MUT_4
      });
      expect(redone.revision).toBe(initialRev + 4);

      const deltas = await backend.getDeltasSince({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        fromRevision: initialRev
      });
      expect(deltas.fullReloadRequired).toBe(false);
      expect(
        deltas.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])
      ).toEqual([
        [initialRev, initialRev + 1, "apply"],
        [initialRev + 1, initialRev + 2, "apply"],
        [initialRev + 2, initialRev + 3, "undo"],
        [initialRev + 3, initialRev + 4, "redo"]
      ]);

      // Checkpoint flushes project-folder file synchronously via DocumentFileSync
      // without writing any draft version row.
      syncedHashes.length = 0;
      const ckpt = await backend.checkpoint({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        saveType: "checkpoint"
      });
      expect(ckpt.revision).toBe(initialRev + 4);
      expect(ckpt.versionId).toBeUndefined();
      expect(ckpt.fileHash).toBe(`synced-board-hash-rev-${initialRev + 4}`);
      expect(syncedHashes).toEqual([`synced-board-hash-rev-${initialRev + 4}`]);

      // Advisory uiHint broadcasts on ResourceChangeBus.
      await backend.emitUiHint({
        userId: "viewer_c",
        kind: "storyboard",
        id: board.id,
        hintType: "switch_tab",
        payload: { tab: "storyboard", shotId: "shot_1" },
        editingInstance: "agent-2"
      });

      const boardSignals = signals as ResourceChange[];
      expect(boardSignals[0]).toMatchObject({
        resource_type: "storyboard",
        event: "updated",
        owner_user_id: "owner_a",
        revision: initialRev + 1,
        base_revision: initialRev,
        mutation_id: MUT_1
      });
      expect(boardSignals[boardSignals.length - 1]).toMatchObject({
        resource_type: "storyboard",
        event: "ui_hint",
        writer_instance: "agent-2",
        ui_hint: {
          hintType: "switch_tab",
          payload: { tab: "storyboard", shotId: "shot_1" }
        }
      });

      // saveLegacy advances revision by exactly +1 (no double bump) and records delta_omitted=1.
      const legacyRes = await backend.saveLegacy({
        kind: "storyboard",
        id: board.id,
        userId: "owner_a",
        body: { name: "Legacy Saved Board" }
      });
      expect(legacyRes.row.revision).toBe(initialRev + 5);
      const afterLegacyDeltas = await backend.getDeltasSince({
        userId: "owner_a",
        kind: "storyboard",
        id: board.id,
        fromRevision: initialRev + 4
      });
      expect(afterLegacyDeltas.fullReloadRequired).toBe(true);
    });
  });

  describe("timeline Drizzle persistence, collaborator auth, allowIndependent rebase, requiresMutationId, checkpoint versions, and undo_history_only HTTP mapping", () => {
    it("supports full live lifecycle for timeline (hydrated loadRow, DocumentCollaborator auth, checkSaveAttach/publishSave, allowIndependent disjoint rebase, requiresMutationId, undo/redo, sync file checkpoint + timeline_sequence_versions, ResourceChangeBus)", async () => {
      await Asset.create<Asset>({
        id: ASSET_A,
        user_id: "owner_a",
        name: "clip_owned.mp4",
        content_type: "video/mp4"
      });
      await Asset.create<Asset>({
        id: ASSET_C,
        user_id: "other_user_c",
        name: "clip_secret.mp4",
        content_type: "video/mp4"
      });

      const seq = await TimelineSequence.create<TimelineSequence>({
        user_id: "owner_a",
        project_id: "personal:owner_a",
        name: "Launch Edit",
        fps: 30,
        width: 1920,
        height: 1080,
        duration_ms: 0,
        document: JSON.stringify({
          tracks: [
            {
              id: "track_v1",
              name: "V1",
              type: "video",
              index: 0,
              muted: false,
              locked: false,
              visible: true,
              heightPx: 64
            }
          ],
          clips: [],
          markers: []
        })
      });
      const initialRev = seq.revision;

      await DocumentCollaborator.upsert({
        documentType: "timeline",
        documentId: seq.id,
        userId: "editor_b",
        role: "editor",
        invitedBy: "owner_a"
      });
      await DocumentCollaborator.upsert({
        documentType: "timeline",
        documentId: seq.id,
        userId: "viewer_c",
        role: "viewer",
        invitedBy: "owner_a"
      });

      const syncedHashes: string[] = [];
      setTimelineFileSync({
        async saved(row) {
          const fakeHash = `synced-timeline-hash-rev-${row.revision}`;
          syncedHashes.push(fakeHash);
          await TimelineSequence.setFileState(row.id, {
            file_path: `Timelines/${row.name}.timeline.json`,
            file_hash: fakeHash,
            file_error: null
          });
        },
        async deleted() {},
        async deleting(_row, remove) {
          return remove();
        },
        async hasOutsideEdit() {
          return false;
        }
      });

      const bus = new ResourceChangeBus("test-timeline-backend");
      const signals: ResourceBusSignal[] = [];
      bus.subscribe((signal) => signals.push(signal));

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createTestCoreEvaluator(),
        bus
      });

      // 1. Hydrated loadRow exposes SQL columns (fps/width/height/durationMs/name) and enforces collaborator auth.
      const viewerSnap = await backend.getSnapshot({
        userId: "viewer_c",
        kind: "timeline",
        id: seq.id
      });
      expect(viewerSnap.document).toMatchObject({
        name: "Launch Edit",
        fps: 30,
        width: 1920,
        height: 1080,
        durationMs: 0
      });
      await expect(
        backend.applyOp({
          userId: "viewer_c",
          kind: "timeline",
          id: seq.id,
          op: { op: "markers.add", timeMs: 500, label: "Viewer" },
          expectedRevision: initialRev,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);
      await expect(
        backend.getSnapshot({
          userId: "stranger_d",
          kind: "timeline",
          id: seq.id
        })
      ).rejects.toBeInstanceOf(DocumentNotFoundError);

      // 2. checkSaveAttach refuses unauthorized third-party asset in a clip.
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "timeline",
          id: seq.id,
          op: {
            op: "addClip",
            clip: {
              id: "c_bad",
              trackId: "track_v1",
              startMs: 0,
              durationMs: 2000,
              currentAssetId: ASSET_C
            }
          },
          expectedRevision: initialRev,
          mutationId: MUT_1
        })
      ).rejects.toBeInstanceOf(DocumentForbiddenError);

      // 3. Owner adds a clip referencing owned ASSET_A -> publishes refs, updates duration_ms & file_hash=NULL.
      const clipOp = await backend.applyOp({
        userId: "owner_a",
        kind: "timeline",
        id: seq.id,
        op: {
          op: "addClip",
          clip: {
            id: "c_1",
            trackId: "track_v1",
            startMs: 500,
            durationMs: 2500,
            currentAssetId: ASSET_A
          }
        },
        expectedRevision: initialRev,
        mutationId: MUT_1,
        editingInstance: "tl-tab-1",
        label: "Add clip"
      });
      expect(clipOp.revision).toBe(initialRev + 1);
      expect(await DocumentRefs.namesFile("timeline", seq.id, ASSET_A)).toBe(true);

      const [rowAfterClip] = await getPortableDb()
        .select()
        .from(timelineSequences)
        .where(eq(timelineSequences.id, seq.id));
      expect(rowAfterClip.duration_ms).toBe(3000);
      expect(rowAfterClip.file_hash).toBeNull();
      expect(rowAfterClip.last_writer_instance).toBe("tl-tab-1");
      // Stored document column stays clean TimelineDocument JSON (without SQL wrapper keys).
      const storedDocJson = JSON.parse(rowAfterClip.document) as Record<string, unknown>;
      expect(storedDocJson["fps"]).toBeUndefined();
      expect(Array.isArray(storedDocJson["clips"])).toBe(true);

      // 4. allowIndependent: true disjoint-domain rebase (`markers.add` at stale expectedRevision=initialRev rebases cleanly over `clips` edit!).
      const rebasedMarker = await backend.applyOp({
        userId: "editor_b",
        kind: "timeline",
        id: seq.id,
        op: { op: "markers.add", id: "m_rebased", timeMs: 1000, label: "Beat 1" },
        expectedRevision: initialRev,
        allowIndependent: true,
        mutationId: MUT_2,
        editingInstance: "tl-tab-2",
        label: "Add marker"
      });
      expect(rebasedMarker.baseRevision).toBe(initialRev + 1);
      expect(rebasedMarker.revision).toBe(initialRev + 2);
      expect(rebasedMarker.rebasedFrom).toBe(initialRev);

      // Overlapping domain (`clips` at stale expectedRevision=initialRev) is refused even with allowIndependent: true!
      await expect(
        backend.applyOp({
          userId: "editor_b",
          kind: "timeline",
          id: seq.id,
          op: {
            op: "addClip",
            clip: { id: "c_conflict", trackId: "track_v1", startMs: 3000, durationMs: 1000 }
          },
          expectedRevision: initialRev,
          allowIndependent: true,
          mutationId: MUT_3
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "revision_conflict"
      );

      // 5. requiresMutationId fails with dependency_failed when absent, succeeds when committed!
      const MISSING_MUT = makeHexId(999);
      await expect(
        backend.applyOp({
          userId: "owner_a",
          kind: "timeline",
          id: seq.id,
          op: { op: "setTimelineMeta", name: "Launch Cut 24fps", fps: 24, width: 3840, height: 2160 },
          expectedRevision: initialRev + 2,
          mutationId: MUT_3,
          requiresMutationId: MISSING_MUT
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.conflictCode === "dependency_failed"
      );

      const metaOp = await backend.applyOp({
        userId: "owner_a",
        kind: "timeline",
        id: seq.id,
        op: { op: "setTimelineMeta", name: "Launch Cut 24fps", fps: 24, width: 3840, height: 2160 },
        expectedRevision: initialRev + 2,
        mutationId: MUT_3,
        requiresMutationId: MUT_2,
        editingInstance: "tl-tab-1",
        label: "Set timeline meta"
      });
      expect(metaOp.revision).toBe(initialRev + 3);

      const [rowAfterMeta] = await getPortableDb()
        .select()
        .from(timelineSequences)
        .where(eq(timelineSequences.id, seq.id));
      expect(rowAfterMeta.name).toBe("Launch Cut 24fps");
      expect(rowAfterMeta.fps).toBe(24);
      expect(rowAfterMeta.width).toBe(3840);
      expect(rowAfterMeta.height).toBe(2160);

      // 6. Checkpoint flushes project-folder file synchronously AND inserts a draft version row into timeline_sequence_versions returning versionId!
      syncedHashes.length = 0;
      const ckpt = await backend.checkpoint({
        userId: "owner_a",
        kind: "timeline",
        id: seq.id,
        name: "Rough Cut v1",
        saveType: "checkpoint"
      });
      expect(ckpt.revision).toBe(initialRev + 3);
      expect(ckpt.versionId).toBeTruthy();
      expect(ckpt.fileHash).toBe(`synced-timeline-hash-rev-${initialRev + 3}`);
      expect(syncedHashes).toEqual([`synced-timeline-hash-rev-${initialRev + 3}`]);

      const versions = await TimelineSequenceVersion.listForTimeline(seq.id);
      expect(versions).toHaveLength(1);
      expect(versions[0].id).toBe(ckpt.versionId);
      expect(versions[0].name).toBe("Rough Cut v1");
      expect(versions[0].fps).toBe(24);
      expect(versions[0].width).toBe(3840);
      expect(versions[0].height).toBe(2160);
      expect(versions[0].duration_ms).toBe(3000);

      // 7. ResourceChangeBus delta + timeline_seek ui_hint broadcast.
      await backend.emitUiHint({
        userId: "viewer_c",
        kind: "timeline",
        id: seq.id,
        hintType: "timeline_seek",
        payload: { timeMs: 1250 },
        editingInstance: "mcp-agent"
      });

      const tlSignals = signals as ResourceChange[];
      expect(tlSignals[0]).toMatchObject({
        resource_type: "timelinesequence",
        event: "updated",
        owner_user_id: "owner_a",
        revision: initialRev + 1,
        base_revision: initialRev,
        mutation_id: MUT_1
      });
      expect(tlSignals[tlSignals.length - 1]).toMatchObject({
        resource_type: "timelinesequence",
        event: "ui_hint",
        writer_instance: "mcp-agent",
        ui_hint: { hintType: "timeline_seek", payload: { timeMs: 1250 } }
      });
    });

    it("serializes AssetInUseError reason=undo_history_only and documents on HTTP 409 responses", async () => {
      const err = new AssetInUseError(
        "Asset referenced only in undo history",
        [
          {
            kind: "document_undo_entry",
            sourceId: "tl_1",
            sourceName: "Cut 1",
            documentKind: "timeline",
            assetIds: [ASSET_A]
          }
        ],
        {
          reason: "undo_history_only",
          documents: [
            { kind: "timeline", id: "tl_1", name: "Cut 1", assetIds: [ASSET_A] }
          ]
        }
      );
      const response = assetBackendErrorToHttpResponse(err);
      expect(response?.status).toBe(409);
      const body = (await response?.json()) as Record<string, unknown>;
      expect(body["reason"]).toBe("undo_history_only");
      expect(body["documents"]).toEqual([
        { kind: "timeline", id: "tl_1", name: "Cut 1", assetIds: [ASSET_A] }
      ]);
    });
  });
});
