import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  Asset,
  DocumentMutations,
  ImageDocument,
  LIVE_DOCUMENT_MUTATION_LIMIT,
  Script,
  Storyboard,
  TimelineSequence,
  Workflow,
  Application,
  JsScript,
  closeDb,
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries,
  gameDraftVersionPath,
  games,
  getPortableDb,
  initTestDb,
  newGameDraftVersionId,
  workflows
} from "@nodetool-ai/models";
import {
  DocumentConflictError,
  DocumentUnavailableError,
  DocumentValidationError,
  InMemoryDocumentPersistence,
  WorkspaceDocumentBackend,
  type DocumentCoreEvaluator
} from "@nodetool-ai/document-services/backend";
import { createHash } from "node:crypto";
import {
  DrizzleDocumentPersistence,
  connectServerDocumentBackend,
  createServerWorkspaceDocumentBackend
} from "../src/lib/document-backend.js";
import {
  DAEMON_SUBSCRIBE_KINDS,
  daemonChangeEventToResourceBusSignal,
  daemonKindToResourceType,
  resourceTypeToDaemonKind
} from "../src/lib/local-daemon-mode.js";
import { resourceChangePayloadSchema } from "../src/lib/resource-change-bus.js";

const USER_ID = "r1_user";
const PROJECT_ID = `personal:${USER_ID}`;

function hexId(n: number): string {
  return n.toString(16).padStart(32, "0");
}

function createMemoryWorkspace() {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    workspace: {
      localDir: null,
      async read(path: string): Promise<Uint8Array | null> {
        return files.get(path) ?? null;
      },
      async readText(path: string): Promise<string | null> {
        const bytes = files.get(path);
        return bytes ? new TextDecoder().decode(bytes) : null;
      },
      async write(path: string, data: Uint8Array | string): Promise<void> {
        const bytes =
          typeof data === "string"
            ? new TextEncoder().encode(data)
            : new Uint8Array(data);
        files.set(path, bytes);
      },
      async delete(path: string): Promise<boolean> {
        return files.delete(path);
      }
    }
  };
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("Astra R1 core backend fixes", () => {
  beforeEach(async () => {
    await initTestDb();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await closeDb();
  });

  it("BE-1 & BE-30: legacy workflow rename advances revision, records legacy_save, invalidates undo, and keeps monotonic updated_at", async () => {
    const wfId = hexId(101);
    const fixedTime = "2026-01-01T00:00:00.000Z";
    const wf = await Workflow.create<Workflow>({
      id: wfId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Initial",
      description: "Desc",
      graph: { nodes: [], edges: [] },
      updated_at: fixedTime
    });
    const db = getPortableDb();
    await db.insert(documentUndoEntries).values({
      id: hexId(901),
      kind: "workflow",
      document_id: wfId,
      user_id: USER_ID,
      actor_user_id: USER_ID,
      seq: 1,
      state: "applied",
      base_revision: 0,
      result_revision: 1,
      label: "stale edit",
      actor_instance: "inst",
      payload_format: "delta",
      forward_payload: "{}",
      inverse_payload: "{}",
      payload_bytes: 4,
      created_at: fixedTime
    });

    const renamed = await Workflow.updateFieldsIfUnchanged(wfId, wf.updated_at, {
      name: "Renamed"
    });
    expect(renamed).not.toBeNull();
    expect(renamed!.revision).toBe(1);
    expect(renamed!.updated_at > fixedTime).toBe(true);

    const deltas = await db
      .select()
      .from(documentRevisionDeltas)
      .where(eq(documentRevisionDeltas.document_id, wfId));
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.transition_type).toBe("legacy_save");
    expect(deltas[0]?.revision).toBe(1);

    const remainingUndo = await db
      .select()
      .from(documentUndoEntries)
      .where(eq(documentUndoEntries.document_id, wfId));
    expect(remainingUndo).toHaveLength(0);

    // Live write with fixed clock at previous timestamp still bumps updated_at monotonically (BE-30)
    const persistence = new DrizzleDocumentPersistence({
      now: () => Date.parse(fixedTime)
    });
    const committed = await persistence.commitMutation({
      kind: "workflow",
      id: wfId,
      ownerUserId: USER_ID,
      actorUserId: USER_ID,
      actorInstance: "inst",
      transitionType: "apply",
      baseRevision: 1,
      mutationId: hexId(201),
      requestHash: "hash-201",
      nextDocument: { name: "LiveName", graph: { nodes: [], edges: [] } },
      nextDocumentJson: JSON.stringify({
        name: "LiveName",
        graph: { nodes: [], edges: [] }
      }),
      deltaOmitted: false,
      deltaBytes: 2,
      replayDeltaOmitted: false
    });
    expect(committed.updatedAt > renamed!.updated_at).toBe(true);
    const staleCas = await Workflow.updateFieldsIfUnchanged(wfId, renamed!.updated_at, {
      name: "StaleOverwrite"
    });
    expect(staleCas).toBeNull();
  });

  it("BE-2: stale post-commit handler does not clobber newer revision triggers, refs, or event order", async () => {
    const wfId = hexId(102);
    await Workflow.create<Workflow>({
      id: wfId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "TriggerFlow",
      graph: { nodes: [{ id: "n1", type: "triggers.schedule", data: {} }], edges: [] }
    });

    let releaseRev1!: () => void;
    let rev1Paused!: () => void;
    const rev1Entered = new Promise<void>((resolve) => {
      rev1Paused = resolve;
    });
    const rev1Gate = new Promise<void>((resolve) => {
      releaseRev1 = resolve;
    });
    const publishedRevs: number[] = [];
    const savedTriggerNodes: number[] = [];

    const evaluator: DocumentCoreEvaluator = {
      supportsKind: (k) => k === "workflow",
      applyOp: ({ document, op }) => {
        const doc = structuredClone(document) as Record<string, unknown>;
        const nextName = (op as { name?: string }).name ?? "next";
        doc["name"] = nextName;
        if (nextName === "Clear") {
          doc["graph"] = { nodes: [], edges: [] };
        }
        return {
          ok: true,
          changed: true,
          nextDocument: doc,
          nextDocumentJson: JSON.stringify(doc),
          payloadFormat: "delta",
          forwardPayload: JSON.stringify(doc),
          inversePayload: JSON.stringify(document)
        };
      },
      applyBatch: () => ({ ok: false, errorCode: "validation", message: "unused" }),
      applyUndoPayload: () => ({ ok: false, errorCode: "validation", message: "unused" })
    };

    const backend = createServerWorkspaceDocumentBackend({
      evaluator,
      workflowSaved: async (wf) => {
        savedTriggerNodes.push(wf.graph.nodes.length);
      },
      hooks: {
        publishSave: async ({ row }) => {
          if (row.revision === 1) {
            rev1Paused();
            await rev1Gate;
          }
        },
        publishChangeEvent: async (event) => {
          publishedRevs.push(event.revision);
        }
      }
    });

    const p1 = backend.applyOp({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 0,
      mutationId: hexId(301),
      op: { op: "setWorkflowMeta", name: "Keep" } as never
    });
    await rev1Entered;
    const p2 = backend.applyOp({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 1,
      mutationId: hexId(302),
      op: { op: "setWorkflowMeta", name: "Clear" } as never
    });
    // Release rev 1 after rev 2 has queued (or committed).
    await new Promise((r) => setTimeout(r, 15));
    releaseRev1();
    await Promise.all([p1, p2]);

    // Serialized queue guarantees monotonic order [1, 2] or skipped obsolete [2]
    for (let i = 1; i < publishedRevs.length; i += 1) {
      expect(publishedRevs[i]!).toBeGreaterThan(publishedRevs[i - 1]!);
    }
    expect(savedTriggerNodes.at(-1)).toBe(0);
  });

  it("BE-3, BE-5, BE-37, BE-38: text-document rollback restores bytes, rejects missing storage, preserves content_hash on empty checkpoint, and updates size", async () => {
    const assetId = hexId(103);
    const { workspace, files } = createMemoryWorkspace();
    const initial = new TextEncoder().encode("hello");
    files.set("notes/a.txt", initial);
    const initialHash = sha256(initial);
    await Asset.create<Asset>({
      id: assetId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "a.txt",
      content_type: "text/plain",
      size: initial.byteLength,
      workspace_path: "notes/a.txt",
      content_hash: initialHash
    });

    const persistence = new DrizzleDocumentPersistence({
      resolveWorkspace: async () => workspace as never
    });

    // BE-37: ordinary checkpoint with no bytes preserves actual content_hash
    const cp = await persistence.commitCheckpoint({
      kind: "text-document",
      id: assetId,
      userId: USER_ID,
      expectedRevision: 0
    });
    expect(cp.fileHash).toBe(initialHash);
    const afterCp = await Asset.get<Asset>(assetId);
    expect(afterCp?.content_hash).toBe(initialHash);

    // BE-38: file-backed mutation updates size + content_hash
    const longer = "x".repeat(40);
    await persistence.withTransaction(() =>
      persistence.commitMutation({
        kind: "text-document",
        id: assetId,
        ownerUserId: USER_ID,
        actorUserId: USER_ID,
        actorInstance: "inst",
        transitionType: "apply",
        baseRevision: 0,
        mutationId: hexId(401),
        requestHash: "h401",
        nextDocument: { text: longer, content: longer },
        nextDocumentJson: JSON.stringify({ text: longer, content: longer }),
        deltaOmitted: false,
        deltaBytes: 2,
        replayDeltaOmitted: false
      })
    );
    const afterWrite = await Asset.get<Asset>(assetId);
    expect(afterWrite?.size).toBe(40);
    expect(afterWrite?.content_hash).toBe(sha256(longer));

    // BE-3: duplicate mutation_id forces DB rollback; file must revert to 40 'x' bytes
    await expect(
      persistence.withTransaction(() =>
        persistence.commitMutation({
          kind: "text-document",
          id: assetId,
          ownerUserId: USER_ID,
          actorUserId: USER_ID,
          actorInstance: "inst",
          transitionType: "apply",
          baseRevision: 1,
          mutationId: hexId(401),
          requestHash: "h401",
          nextDocument: { text: "BAD_ROLLBACK", content: "BAD_ROLLBACK" },
          nextDocumentJson: JSON.stringify({ text: "BAD_ROLLBACK", content: "BAD_ROLLBACK" }),
          deltaOmitted: false,
          deltaBytes: 2,
          replayDeltaOmitted: false
        })
      )
    ).rejects.toThrow();
    expect(new TextDecoder().decode(files.get("notes/a.txt"))).toBe(longer);

    // BE-5: asset without workspace_path is rejected instead of returning empty save
    const orphanId = hexId(104);
    await Asset.create<Asset>({
      id: orphanId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "orphan.txt",
      content_type: "text/plain",
      size: 0,
      workspace_path: null
    });
    await expect(persistence.loadRow("text-document", orphanId)).rejects.toThrow(
      DocumentValidationError
    );

    const noWsPersistence = new DrizzleDocumentPersistence({
      resolveWorkspace: async () => null
    });
    await expect(noWsPersistence.loadRow("text-document", assetId)).rejects.toThrow(
      DocumentUnavailableError
    );
  });

  it("BE-4: delayed checkpoint at rev 0 does not overwrite rev 1 file or hash", async () => {
    const assetId = hexId(105);
    const { workspace, files } = createMemoryWorkspace();
    files.set("notes/race.txt", new TextEncoder().encode("v0"));
    await Asset.create<Asset>({
      id: assetId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "race.txt",
      content_type: "text/plain",
      size: 2,
      workspace_path: "notes/race.txt",
      content_hash: sha256("v0")
    });
    const persistence = new DrizzleDocumentPersistence({
      resolveWorkspace: async () => workspace as never
    });

    // Advance document to rev 1
    await persistence.withTransaction(() =>
      persistence.commitMutation({
        kind: "text-document",
        id: assetId,
        ownerUserId: USER_ID,
        actorUserId: USER_ID,
        actorInstance: "inst",
        transitionType: "apply",
        baseRevision: 0,
        mutationId: hexId(501),
        requestHash: "h501",
        nextDocument: { text: "v1-newer", content: "v1-newer" },
        nextDocumentJson: JSON.stringify({ text: "v1-newer", content: "v1-newer" }),
        deltaOmitted: false,
        deltaBytes: 2,
        replayDeltaOmitted: false
      })
    );

    await expect(
      persistence.commitCheckpoint({
        kind: "text-document",
        id: assetId,
        userId: USER_ID,
        expectedRevision: 0,
        materializedFileBytes: new TextEncoder().encode("stale-v0")
      })
    ).rejects.toThrow(DocumentConflictError);
    expect(new TextDecoder().decode(files.get("notes/race.txt"))).toBe("v1-newer");
  });

  it("BE-6: live game edit writes immutable draft version, updates draft_version_id, and refreshes draft.json mirror", async () => {
    const gameId = hexId(106);
    const { workspace, files } = createMemoryWorkspace();
    const sourceRoot = `games/${gameId}`;
    const initialDoc = JSON.stringify({ id: gameId, revision: 0, scenes: [] });
    const initialVersionId = newGameDraftVersionId(
      sha256(initialDoc),
      "2026-01-01T00:00:00.000Z"
    );
    files.set(
      gameDraftVersionPath(sourceRoot, initialVersionId),
      new TextEncoder().encode(initialDoc)
    );
    files.set(`${sourceRoot}/draft.json`, new TextEncoder().encode(initialDoc));

    await getPortableDb().insert(games).values({
      id: gameId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      workspace_id: "ws-1",
      name: "Test Game",
      source_root: sourceRoot,
      current_revision: 0,
      revision: 0,
      draft_version_id: initialVersionId,
      draft_updated_at: "2026-01-01T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z"
    });

    const persistence = new DrizzleDocumentPersistence({
      resolveWorkspace: async () => workspace as never
    });
    const nextDoc = { id: gameId, revision: 0, scenes: [{ id: "s1", entities: [] }] };
    const nextJson = JSON.stringify(nextDoc);

    await persistence.withTransaction(() =>
      persistence.commitMutation({
        kind: "game",
        id: gameId,
        ownerUserId: USER_ID,
        actorUserId: USER_ID,
        actorInstance: "inst",
        transitionType: "apply",
        baseRevision: 0,
        mutationId: hexId(601),
        requestHash: "h601",
        nextDocument: nextDoc,
        nextDocumentJson: nextJson,
        deltaOmitted: false,
        deltaBytes: 2,
        replayDeltaOmitted: false
      })
    );

    const [updated] = await getPortableDb()
      .select()
      .from(games)
      .where(eq(games.id, gameId));
    expect(updated?.draft_version_id).not.toBe(initialVersionId);
    expect(updated?.revision).toBe(1);
    const versionBytes = files.get(
      gameDraftVersionPath(sourceRoot, updated!.draft_version_id)
    );
    expect(versionBytes ? new TextDecoder().decode(versionBytes) : null).toBe(nextJson);
    const mirrorBytes = files.get(`${sourceRoot}/draft.json`);
    expect(mirrorBytes ? new TextDecoder().decode(mirrorBytes) : null).toBe(nextJson);
  });

  it("BE-11 & BE-41: hydrates row-backed metadata on load and preserves fractional timeline fps across reload", async () => {
    const scriptId = hexId(107);
    const boardId = hexId(108);
    const timelineId = hexId(109);
    const appId = hexId(110);
    const jsId = hexId(111);

    await Script.create<Script>({
      id: scriptId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Script Title",
      timeline_id: timelineId,
      storyboard_id: boardId,
      document: JSON.stringify({ cast: [], sections: [] })
    });
    await Storyboard.create<Storyboard>({
      id: boardId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Board Title",
      timeline_id: timelineId,
      document: JSON.stringify({ shots: [] })
    });
    await TimelineSequence.create<TimelineSequence>({
      id: timelineId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Film Cut",
      fps: 24,
      width: 1920,
      height: 1080,
      duration_ms: 0,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    await Application.create<Application>({
      id: appId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "App Name",
      description: "App Desc"
    });
    await JsScript.create<JsScript>({
      id: jsId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Helper Script"
    });

    const persistence = new DrizzleDocumentPersistence();
    const sRow = await persistence.loadRow("script", scriptId);
    expect((sRow?.document as Record<string, unknown>)["name"]).toBe("Script Title");
    expect((sRow?.document as Record<string, unknown>)["timelineId"]).toBe(timelineId);
    expect((sRow?.document as Record<string, unknown>)["storyboardId"]).toBe(boardId);

    const bRow = await persistence.loadRow("storyboard", boardId);
    expect((bRow?.document as Record<string, unknown>)["name"]).toBe("Board Title");
    expect((bRow?.document as Record<string, unknown>)["timelineId"]).toBe(timelineId);

    const aRow = await persistence.loadRow("application", appId);
    expect((aRow?.document as Record<string, unknown>)["name"]).toBe("App Name");
    expect((aRow?.document as Record<string, unknown>)["description"]).toBe("App Desc");

    const jRow = await persistence.loadRow("jsscript", jsId);
    expect((jRow?.document as Record<string, unknown>)["name"]).toBe("Helper Script");

    // BE-41: fractional fps survives commitMutation + loadRow
    await persistence.commitMutation({
      kind: "timeline",
      id: timelineId,
      ownerUserId: USER_ID,
      actorUserId: USER_ID,
      actorInstance: "inst",
      transitionType: "apply",
      baseRevision: 0,
      mutationId: hexId(701),
      requestHash: "h701",
      nextDocument: { tracks: [], clips: [], markers: [], fps: 23.976, name: "Film Cut" },
      nextDocumentJson: JSON.stringify({
        tracks: [],
        clips: [],
        markers: [],
        fps: 23.976,
        name: "Film Cut"
      }),
      deltaOmitted: false,
      deltaBytes: 2,
      replayDeltaOmitted: false
    });
    const tRow = await persistence.loadRow("timeline", timelineId);
    expect((tRow?.document as Record<string, unknown>)["fps"]).toBe(23.976);
  });

  it("BE-25 & BE-42: daemon feed includes game/model3d/text-document and forwards transitionType", () => {
    expect(DAEMON_SUBSCRIBE_KINDS).toContain("game");
    expect(DAEMON_SUBSCRIBE_KINDS).toContain("model3d");
    expect(DAEMON_SUBSCRIBE_KINDS).toContain("text-document");
    expect(daemonKindToResourceType("game")).toBe("game");
    expect(daemonKindToResourceType("model3d")).toBe("model3d");
    expect(daemonKindToResourceType("text-document")).toBe("text-document");
    expect(resourceTypeToDaemonKind("text-document")).toBe("text-document");

    const signal = daemonChangeEventToResourceBusSignal({
      kind: "workflow",
      id: hexId(112),
      projectId: PROJECT_ID,
      change: "updated",
      revision: { rev: 2, updatedAt: "2026-01-01T00:00:01.000Z", schemaVersion: 1 },
      writerInstance: "other",
      ownerId: "1",
      baseRev: 1,
      mutationId: hexId(801),
      transitionType: "undo"
    });
    expect(signal && !("type" in signal) && signal.transition_type).toBe("undo");
    expect(resourceChangePayloadSchema.safeParse(signal).success).toBe(true);
  });

  it("BE-32 & BE-33: legacy replay does not prune 128 live records, detects reuse, and deletes sketch/asset replay rows", async () => {
    const wfId = hexId(113);
    await Workflow.create<Workflow>({
      id: wfId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "ReplayFlow",
      graph: { nodes: [], edges: [] }
    });
    const db = getPortableDb();
    const baseTime = Date.now() - 60_000;
    for (let i = 1; i <= 34; i += 1) {
      await db.insert(documentMutations).values({
        id: hexId(1000 + i),
        kind: "workflow",
        document_id: wfId,
        mutation_id: hexId(2000 + i),
        result_updated_at: new Date(baseTime + i * 10).toISOString(),
        schema_version: 1,
        stripped_json: "[]",
        left_file_json: null,
        result_revision: i,
        request_hash: `hash-${i}`,
        outcome_json: JSON.stringify({ kind: "workflow", id: wfId, revision: i }),
        created_at: new Date(baseTime + i * 10).toISOString()
      });
    }
    const legacyMut = hexId(3001);
    await DocumentMutations.record("workflow", wfId, legacyMut, {
      updatedAt: new Date(baseTime + 5000).toISOString(),
      schemaVersion: 1
    });
    await DocumentMutations.prune("workflow", wfId);
    expect(LIVE_DOCUMENT_MUTATION_LIMIT).toBe(128);
    const remainingLive = await db
      .select()
      .from(documentMutations)
      .where(eq(documentMutations.document_id, wfId));
    expect(remainingLive.length).toBe(35);

    const persistence = new DrizzleDocumentPersistence();
    await expect(
      persistence.findMutation("workflow", wfId, legacyMut)
    ).rejects.toThrow(DocumentConflictError);

    // BE-33: ImageDocument.delete cleans legacy "sketch" mutation records
    const sketchId = hexId(114);
    const sketch = await ImageDocument.create<ImageDocument>({
      id: sketchId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Sketch",
      document: JSON.stringify({
        sketch: { layers: [], activeLayerId: null, maskLayerId: null },
        layerBindings: []
      })
    });
    await DocumentMutations.record("sketch", sketchId, hexId(4001), {
      updatedAt: new Date().toISOString(),
      schemaVersion: 1
    });
    await sketch.delete();
    const afterSketchDel = await db
      .select()
      .from(documentMutations)
      .where(eq(documentMutations.document_id, sketchId));
    expect(afterSketchDel).toHaveLength(0);

    // BE-33: Asset.delete cleans document_mutations for model3d/text-document
    const assetId = hexId(115);
    const asset = await Asset.create<Asset>({
      id: assetId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "doc.txt",
      content_type: "text/plain",
      size: 0,
      workspace_path: "doc.txt"
    });
    await DocumentMutations.record("text-document", assetId, hexId(4002), {
      updatedAt: new Date().toISOString(),
      schemaVersion: 1
    });
    await asset.delete();
    const afterAssetDel = await db
      .select()
      .from(documentMutations)
      .where(eq(documentMutations.document_id, assetId));
    expect(afterAssetDel).toHaveLength(0);
  });

  it("BE-34 & BE-40 & BE-50: GC failure does not drop notifications, no-op preserves redo, and compact 12-char ID resolves", async () => {
    const wfId = "abcdef0123456789abcdef0123456789";
    await Workflow.create<Workflow>({
      id: wfId,
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "NotifFlow",
      graph: { nodes: [], edges: [] }
    });
    const events: number[] = [];
    const evaluator: DocumentCoreEvaluator = {
      supportsKind: (k) => k === "workflow",
      applyOp: ({ document, op }) => {
        const name = (op as { name?: string }).name ?? "Same";
        const cur = document as Record<string, unknown>;
        if (cur["name"] === name) {
          return {
            ok: true,
            changed: false,
            nextDocument: document,
            nextDocumentJson: JSON.stringify(document),
            payloadFormat: "delta",
            forwardPayload: "{}",
            inversePayload: "{}"
          };
        }
        const next = { ...cur, name };
        return {
          ok: true,
          changed: true,
          nextDocument: next,
          nextDocumentJson: JSON.stringify(next),
          payloadFormat: "delta",
          forwardPayload: JSON.stringify(next),
          inversePayload: JSON.stringify(cur)
        };
      },
      applyBatch: () => ({ ok: false, errorCode: "validation", message: "unused" }),
      applyUndoPayload: ({ payload }) => ({
        ok: true,
        nextDocument: JSON.parse(payload),
        nextDocumentJson: payload
      })
    };

    const backend = createServerWorkspaceDocumentBackend({
      evaluator,
      resolveUndoBlobStore: () => ({
        writeUndoBlob: async () => "deadbeef",
        readUndoBlob: async () => null,
        deleteUndoBlob: async () => false,
        listUndoBlobHashes: async () => {
          throw new Error("GC storage failure");
        }
      }),
      hooks: {
        publishChangeEvent: async (e) => {
          events.push(e.revision);
        }
      }
    });

    // BE-50: compact 12-char ID works
    const snap = await backend.getSnapshot({
      userId: USER_ID,
      kind: "workflow",
      id: wfId.slice(0, 12)
    });
    expect(snap.id).toBe(wfId);

    // Rev 1, undo -> rev 2, no-op -> stays rev 2 with redo intact, rev 3 clears redo & GC fails gracefully
    await backend.applyOp({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 0,
      mutationId: hexId(5001),
      op: { op: "setWorkflowMeta", name: "First" } as never
    });
    await backend.undo({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 1,
      mutationId: hexId(5002)
    });
    const noop = await backend.applyOp({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 2,
      mutationId: hexId(5003),
      op: { op: "setWorkflowMeta", name: "NotifFlow" } as never
    });
    expect(noop.revision).toBe(2);
    expect(noop.history.canRedo).toBe(true);

    // Trigger GC failure on redo clearing — save still succeeds and publishes rev 3!
    const r3 = await backend.applyOp({
      userId: USER_ID,
      kind: "workflow",
      id: wfId,
      expectedRevision: 2,
      mutationId: hexId(5004),
      op: { op: "setWorkflowMeta", name: "AfterNoop" } as never
    });
    expect(r3.revision).toBe(3);
    expect(events).toEqual([1, 2, 3]);
  });

  it("BE-47: failed daemon upgrade closes the replacement client without leaking", async () => {
    const close1 = vi.fn(async () => undefined);
    const close2 = vi.fn(async () => undefined);
    let calls = 0;
    const handle = await connectServerDocumentBackend({
      database: "/tmp/nonexistent-r1-test.db",
      retireDaemon: async () => undefined,
      connectClient: async () => {
        calls += 1;
        return {
          capabilities: new Set(),
          call: async () => {
            throw new Error("unsupported");
          },
          close: calls === 1 ? close1 : close2
        } as never;
      }
    });
    expect(handle.mode).toBe("workspace_fallback");
    expect(close1).toHaveBeenCalled();
    expect(close2).toHaveBeenCalled();
  });

  it("BE-10: InMemoryDocumentPersistence requires both composeForward and composeInverse to coalesce", async () => {
    const persistence = new InMemoryDocumentPersistence({
      now: () => 1_000
    });
    persistence.seedDocument({
      kind: "workflow",
      id: hexId(910),
      userId: USER_ID,
      projectId: PROJECT_ID,
      revision: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      document: { name: "A", desc: "D1" }
    });
    await persistence.commitMutation({
      kind: "workflow",
      id: hexId(910),
      ownerUserId: USER_ID,
      actorUserId: USER_ID,
      actorInstance: "inst",
      transitionType: "apply",
      baseRevision: 0,
      mutationId: hexId(911),
      requestHash: "h1",
      nextDocument: { name: "B", desc: "D1" },
      nextDocumentJson: JSON.stringify({ name: "B", desc: "D1" }),
      deltaOmitted: false,
      deltaBytes: 2,
      replayDeltaOmitted: false,
      undoEntry: {
        payloadFormat: "delta",
        forwardPayload: "f1",
        inversePayload: "i1",
        label: "1",
        groupId: "g1"
      }
    });
    // Missing composeInverse refuses coalescing so inverse is never lost
    await persistence.commitMutation({
      kind: "workflow",
      id: hexId(910),
      ownerUserId: USER_ID,
      actorUserId: USER_ID,
      actorInstance: "inst",
      transitionType: "apply",
      baseRevision: 1,
      mutationId: hexId(912),
      requestHash: "h2",
      nextDocument: { name: "B", desc: "D2" },
      nextDocumentJson: JSON.stringify({ name: "B", desc: "D2" }),
      deltaOmitted: false,
      deltaBytes: 2,
      replayDeltaOmitted: false,
      undoEntry: {
        payloadFormat: "delta",
        forwardPayload: "f2",
        inversePayload: "i2",
        label: "2",
        groupId: "g1",
        composeForward: (prev) => `${prev}+f2`
      }
    });
    const summary = await persistence.getHistorySummary("workflow", hexId(910));
    expect(summary.undoDepth).toBe(2);

    // Providing both composeForward and composeInverse coalesces cleanly
    await persistence.commitMutation({
      kind: "workflow",
      id: hexId(910),
      ownerUserId: USER_ID,
      actorUserId: USER_ID,
      actorInstance: "inst",
      transitionType: "apply",
      baseRevision: 2,
      mutationId: hexId(913),
      requestHash: "h3",
      nextDocument: { name: "B", desc: "D3" },
      nextDocumentJson: JSON.stringify({ name: "B", desc: "D3" }),
      deltaOmitted: false,
      deltaBytes: 2,
      replayDeltaOmitted: false,
      undoEntry: {
        payloadFormat: "delta",
        forwardPayload: "f3",
        inversePayload: "i3",
        label: "3",
        groupId: "g1",
        composeForward: (prev) => `${prev}+f3`,
        composeInverse: (prev) => `i3+${prev}`
      }
    });
    const top = await persistence.getTopUndoEntry("workflow", hexId(910));
    expect(top?.forwardPayload).toBe("f2+f3");
    expect(top?.inversePayload).toBe("i3+i2");
  });
});
