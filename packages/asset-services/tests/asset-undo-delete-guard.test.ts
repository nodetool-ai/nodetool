/**
 * Asset-delete `document_undo_entries` guard and contiguous prefix/suffix
 * range pruning tests on both SQLite and PostgreSQL (PGlite) (D3 §3, Testing
 * Decisions §6).
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import {
  Asset,
  ImageDocument,
  Project,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  closeDb,
  createTimeOrderedUuid,
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries,
  getPortableDb,
  initTestDb
} from "@nodetool-ai/models";
import {
  createLocalWorkspace,
  getProjectFolderResolver,
  setProjectFolderResolver
} from "@nodetool-ai/runtime";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import {
  AssetReferenceCheckUnavailableError,
  addUndoEntriesRemovedHook,
  findSavedAssetReferences,
  findUndoPayloadAssetReferences,
  pruneDocumentUndoReferences,
  setUndoEntriesRemovedHook
} from "../src/asset-references.js";
import {
  AssetInUseError,
  DAEMON_ASSET_BACKEND_CAPABILITIES,
  DaemonAssetBackend,
  WorkspaceAssetBackend,
  type AssetDaemonClient
} from "../src/backend/index.js";

const USER_ID = "user_undo_guard";
const PROJECT_ID = `personal:${USER_ID}`;

async function insertUndoEntry(args: {
  kind: string;
  documentId: string;
  userId?: string;
  seq: number;
  state: "applied" | "undone";
  payloadFormat?: string;
  forwardPayload: string;
  inversePayload: string;
}): Promise<void> {
  const db = getPortableDb();
  const now = new Date().toISOString();
  await db.insert(documentUndoEntries).values({
    id: createTimeOrderedUuid(),
    kind: args.kind,
    document_id: args.documentId,
    user_id: args.userId ?? USER_ID,
    actor_user_id: args.userId ?? USER_ID,
    seq: args.seq,
    state: args.state,
    group_id: null,
    mutation_id: createTimeOrderedUuid(),
    base_revision: args.seq - 1,
    result_revision: args.seq,
    label: `Step ${args.seq}`,
    actor_instance: "tab-1",
    payload_format: args.payloadFormat ?? "delta",
    forward_payload: args.forwardPayload,
    inverse_payload: args.inversePayload,
    payload_bytes:
      args.forwardPayload.length + args.inversePayload.length,
    created_at: now
  });
}

async function listUndoSeqStates(
  kind: string,
  documentId: string
): Promise<Array<{ seq: number; state: string }>> {
  const db = getPortableDb();
  const rows = await db
    .select({
      seq: documentUndoEntries.seq,
      state: documentUndoEntries.state
    })
    .from(documentUndoEntries)
    .where(
      and(
        eq(documentUndoEntries.kind, kind),
        eq(documentUndoEntries.document_id, documentId)
      )
    )
    .orderBy(asc(documentUndoEntries.seq));
  return rows;
}

describe.each([
  ["SQLite", initTestDb],
  ["PostgreSQL (PGlite)", initPgliteDb]
] as const)("document_undo_entries asset-delete guard (%s)", (_label, setupDb) => {
  let backend: WorkspaceAssetBackend;

  beforeEach(async () => {
    await setupDb();
    await Project.create<Project>({
      id: PROJECT_ID,
      user_id: USER_ID,
      name: "Undo Guard Project"
    });
    backend = new WorkspaceAssetBackend();
  });

  afterEach(async () => {
    await closeDb();
  });

  it("blocks with hard 409 on live document rows and draft version snapshots even when clearUndoReferences is true", async () => {
    const liveAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "live_clip.mp4",
      content_type: "video/mp4"
    });
    const versionAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "snapshot_clip.mp4",
      content_type: "video/mp4"
    });

    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Commercial Cut",
      document: JSON.stringify({
        tracks: [],
        clips: [
          {
            id: "c_live",
            trackId: "t1",
            startMs: 0,
            durationMs: 1000,
            currentAssetId: liveAsset.id
          }
        ],
        markers: []
      })
    });

    // Also add an undo row referencing liveAsset to ensure clearUndoReferences does NOT prune it when a live ref exists.
    await insertUndoEntry({
      kind: "timeline",
      documentId: seq.id,
      seq: 1,
      state: "applied",
      forwardPayload: JSON.stringify({ assetId: liveAsset.id }),
      inversePayload: JSON.stringify({ assetId: liveAsset.id })
    });

    await expect(
      backend.delete({
        userId: USER_ID,
        id: liveAsset.id,
        clearUndoReferences: true
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetInUseError &&
        err.reason === undefined &&
        err.references.some((r) => r.kind === "timeline")
    );
    expect(await listUndoSeqStates("timeline", seq.id)).toEqual([
      { seq: 1, state: "applied" }
    ]);

    // Now test a draft version snapshot reference (not in the live row, only in timeline_sequence_versions).
    const seqWithVersion = await TimelineSequence.create<TimelineSequence>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Snapshot Cut",
      document: JSON.stringify({
        tracks: [],
        clips: [
          {
            id: "c_snap",
            trackId: "t1",
            startMs: 0,
            durationMs: 1000,
            currentAssetId: versionAsset.id
          }
        ],
        markers: []
      })
    });
    await TimelineSequenceVersion.snapshot(seqWithVersion, {
      saveType: "manual",
      name: "v1"
    });
    // Remove reference from live row so ONLY the draft version snapshot holds it.
    seqWithVersion.document = JSON.stringify({ tracks: [], clips: [], markers: [] });
    await seqWithVersion.save();

    await expect(
      backend.delete({
        userId: USER_ID,
        id: versionAsset.id,
        clearUndoReferences: true
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetInUseError &&
        err.reason === undefined &&
        err.references.some((r) => r.kind === "timeline_version")
    );
  });

  it("skips self-owned model3d and text-document undo rows and cascades delete to own undo/delta/mutation rows without deadlock", async () => {
    const modelAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "hero.glb",
      content_type: "model/gltf-binary"
    });
    const textAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "notes.md",
      content_type: "text/markdown"
    });
    const otherAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "texture.png",
      content_type: "image/png"
    });

    const db = getPortableDb();
    const now = new Date().toISOString();

    // Self-owned undo, revision delta, and mutation rows for model3d and text-document referencing their own asset IDs.
    await insertUndoEntry({
      kind: "model3d",
      documentId: modelAsset.id,
      seq: 1,
      state: "applied",
      forwardPayload: JSON.stringify({ asset: `asset://${modelAsset.id}` }),
      inversePayload: JSON.stringify({ asset: `asset://${modelAsset.id}` })
    });
    await db.insert(documentRevisionDeltas).values({
      kind: "model3d",
      document_id: modelAsset.id,
      user_id: USER_ID,
      revision: 1,
      base_revision: 0,
      transition_type: "apply",
      mutation_id: createTimeOrderedUuid(),
      actor_instance: "tab-1",
      delta_json: "{}",
      delta_omitted: 0,
      delta_bytes: 2,
      created_at: now
    });
    await db.insert(documentMutations).values({
      id: createTimeOrderedUuid(),
      kind: "model3d",
      document_id: modelAsset.id,
      mutation_id: createTimeOrderedUuid(),
      result_updated_at: now,
      schema_version: 1,
      stripped_json: "[]",
      left_file_json: null,
      result_revision: 1,
      request_hash: "abc",
      outcome_json: "{}",
      created_at: now
    });

    await insertUndoEntry({
      kind: "text-document",
      documentId: textAsset.id,
      seq: 1,
      state: "applied",
      forwardPayload: `Edited asset://${textAsset.id} and asset://${otherAsset.id}`,
      inversePayload: `Prior asset://${textAsset.id}`
    });
    await db.insert(documentRevisionDeltas).values({
      kind: "text-document",
      document_id: textAsset.id,
      user_id: USER_ID,
      revision: 1,
      base_revision: 0,
      transition_type: "apply",
      mutation_id: createTimeOrderedUuid(),
      actor_instance: "tab-1",
      delta_json: "{}",
      delta_omitted: 0,
      delta_bytes: 2,
      created_at: now
    });

    // Self-owned rows must NOT block findSavedAssetReferences for model3d / text-document.
    expect(await findSavedAssetReferences(USER_ID, [modelAsset.id])).toEqual([]);
    expect(await findSavedAssetReferences(USER_ID, [textAsset.id])).toEqual([]);

    // Non-self undo reference (textAsset's undo row references otherAsset) MUST still block otherAsset!
    await expect(
      backend.delete({ userId: USER_ID, id: otherAsset.id })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AssetInUseError &&
        err.reason === "undo_history_only" &&
        err.documents?.some(
          (doc) => doc.kind === "text-document" && doc.id === textAsset.id
        ) === true
    );

    // Deleting modelAsset and textAsset succeeds directly without clearUndoReferences and cascades history rows.
    const delModel = await backend.delete({ userId: USER_ID, id: modelAsset.id });
    expect(delModel.deleted_asset_ids).toEqual([modelAsset.id]);
    const delText = await backend.delete({ userId: USER_ID, id: textAsset.id });
    expect(delText.deleted_asset_ids).toEqual([textAsset.id]);

    expect(await listUndoSeqStates("model3d", modelAsset.id)).toEqual([]);
    expect(await listUndoSeqStates("text-document", textAsset.id)).toEqual([]);

    const modelDeltas = await db
      .select()
      .from(documentRevisionDeltas)
      .where(eq(documentRevisionDeltas.document_id, modelAsset.id));
    expect(modelDeltas).toEqual([]);
    const modelMuts = await db
      .select()
      .from(documentMutations)
      .where(eq(documentMutations.document_id, modelAsset.id));
    expect(modelMuts).toEqual([]);
    const textDeltas = await db
      .select()
      .from(documentRevisionDeltas)
      .where(eq(documentRevisionDeltas.document_id, textAsset.id));
    expect(textDeltas).toEqual([]);

    // Once textAsset was deleted, otherAsset is now completely unreferenced and deletes cleanly.
    const delOther = await backend.delete({ userId: USER_ID, id: otherAsset.id });
    expect(delOther.deleted_asset_ids).toEqual([otherAsset.id]);
  });

  it("returns structured 409 undo_history_only by default and runs contiguous prefix/suffix range pruning with clearUndoReferences: true", async () => {
    const assetA = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "broll.mp4",
      content_type: "video/mp4"
    });
    const unrelatedAsset = await Asset.create<Asset>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "keep.mp4",
      content_type: "video/mp4"
    });

    const seq = await TimelineSequence.create<TimelineSequence>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Main Timeline",
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const wf = await Workflow.create<Workflow>({
      user_id: USER_ID,
      project_id: PROJECT_ID,
      name: "Promo Graph",
      graph: { nodes: [], edges: [] }
    });

    const cleanPayload = JSON.stringify({ note: "unrelated", assetId: unrelatedAsset.id });
    const refPayload = JSON.stringify({ uri: `asset://${assetA.id}` });

    // Timeline undo stack:
    //   applied: 1 (clean), 2 (refs A in inverse), 3 (clean), 4 (refs A in forward), 5 (clean), 6 (clean)
    //   undone:  7 (clean), 8 (clean), 9 (refs A in forward), 10 (clean), 11 (refs A in inverse)
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 1, state: "applied", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 2, state: "applied", forwardPayload: cleanPayload, inversePayload: refPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 3, state: "applied", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 4, state: "applied", forwardPayload: refPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 5, state: "applied", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 6, state: "applied", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 7, state: "undone", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 8, state: "undone", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 9, state: "undone", forwardPayload: refPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 10, state: "undone", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "timeline", documentId: seq.id, seq: 11, state: "undone", forwardPayload: cleanPayload, inversePayload: refPayload });

    // Workflow undo stack (applied-only ref at seq=1, preserving seq=2 applied and seq=3 undone):
    await insertUndoEntry({ kind: "workflow", documentId: wf.id, seq: 1, state: "applied", forwardPayload: refPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "workflow", documentId: wf.id, seq: 2, state: "applied", forwardPayload: cleanPayload, inversePayload: cleanPayload });
    await insertUndoEntry({ kind: "workflow", documentId: wf.id, seq: 3, state: "undone", forwardPayload: cleanPayload, inversePayload: cleanPayload });

    // 1. Default delete refuses with structured 409 undo_history_only.
    let caught: unknown;
    try {
      await backend.delete({ userId: USER_ID, id: assetA.id });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AssetInUseError);
    const inUse = caught as AssetInUseError;
    expect(inUse.code).toBe("in_use");
    expect(inUse.reason).toBe("undo_history_only");
    expect(inUse.documents).toEqual([
      { kind: "timeline", id: seq.id, name: "Main Timeline", assetIds: [assetA.id] },
      { kind: "workflow", id: wf.id, name: "Promo Graph", assetIds: [assetA.id] }
    ]);
    expect(inUse.details).toMatchObject({
      reason: "undo_history_only",
      documents: inUse.documents
    });
    // Nothing was deleted or pruned on refusal.
    expect(await Asset.find(USER_ID, assetA.id)).not.toBeNull();
    expect(await listUndoSeqStates("timeline", seq.id)).toHaveLength(11);
    expect(await listUndoSeqStates("workflow", wf.id)).toHaveLength(3);

    // 2. Delete with clearUndoReferences: true succeeds and runs contiguous range pruning with zero holes!
    const deleted = await backend.delete({
      userId: USER_ID,
      id: assetA.id,
      clearUndoReferences: true
    });
    expect(deleted.deleted_asset_ids).toEqual([assetA.id]);
    expect(await Asset.find(USER_ID, assetA.id)).toBeNull();

    // Timeline: applied <= 4 pruned, undone >= 9 pruned -> strictly contiguous [5, 6 (applied), 7, 8 (undone)].
    expect(await listUndoSeqStates("timeline", seq.id)).toEqual([
      { seq: 5, state: "applied" },
      { seq: 6, state: "applied" },
      { seq: 7, state: "undone" },
      { seq: 8, state: "undone" }
    ]);

    // Workflow: applied <= 1 pruned, undone untouched -> strictly contiguous [2 (applied), 3 (undone)].
    expect(await listUndoSeqStates("workflow", wf.id)).toEqual([
      { seq: 2, state: "applied" },
      { seq: 3, state: "undone" }
    ]);

    // Zero references to assetA remain anywhere.
    expect(await findSavedAssetReferences(USER_ID, [assetA.id])).toEqual([]);
  });
});

describe("DaemonAssetBackend clearUndoReferences forwarding & error mapping", () => {
  it("forwards clearUndoReferences to assets.delete and maps undo_history_only details onto AssetInUseError", async () => {
    const call = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
      if (params?.["clearUndoReferences"] === true) {
        return { result: { deleted_asset_ids: ["asset_1"] } };
      }
      throw {
        code: "in_use",
        message: "Referenced only in undo history",
        details: {
          reason: "undo_history_only",
          documents: [
            {
              kind: "timeline",
              id: "tl_1",
              name: "Cut 1",
              assetIds: ["asset_1"]
            }
          ]
        }
      };
    });

    const client: AssetDaemonClient = {
      welcome: {
        owner: "1",
        capabilities: [...DAEMON_ASSET_BACKEND_CAPABILITIES]
      },
      capabilities: new Set(DAEMON_ASSET_BACKEND_CAPABILITIES),
      call
    };

    const daemonBackend = new DaemonAssetBackend(client);

    let err: unknown;
    try {
      await daemonBackend.delete({ userId: "1", id: "asset_1" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AssetInUseError);
    expect((err as AssetInUseError).reason).toBe("undo_history_only");
    expect((err as AssetInUseError).documents).toEqual([
      { kind: "timeline", id: "tl_1", name: "Cut 1", assetIds: ["asset_1"] }
    ]);
    expect(call).toHaveBeenCalledWith(
      "assets.delete",
      { id: "asset_1" },
      undefined,
      expect.any(Object)
    );

    const res = await daemonBackend.delete({
      userId: "1",
      id: "asset_1",
      clearUndoReferences: true
    });
    expect(res.deleted_asset_ids).toEqual(["asset_1"]);
    expect(call).toHaveBeenLastCalledWith(
      "assets.delete",
      { id: "asset_1", clearUndoReferences: true },
      undefined,
      expect.any(Object)
    );
  });

  it("ASTRA-DOC-BE-17: extracts bare asset ids from JSON patch paths and asset:// URIs from unified diffs", async () => {
    const patchAssetId = "a".repeat(32);
    const arrayPatchAssetId = "b".repeat(32);
    const diffAddId = "c".repeat(32);
    const diffDelId = "d".repeat(32);
    const mapKeyAssetId = "e".repeat(32);

    const jsonPatch = JSON.stringify([
      { op: "replace", path: "/layers/0/asset_id", value: patchAssetId },
      { op: "add", path: "/layers/0/asset_ids/-", value: arrayPatchAssetId },
      { op: "replace", path: `/by_asset_id/${mapKeyAssetId}/label`, value: "Hero" }
    ]);
    const patchRefs = findUndoPayloadAssetReferences(jsonPatch, {
      documentKind: "image_document",
      payloadFormat: "patch"
    });
    expect(patchRefs.has(patchAssetId)).toBe(true);
    expect(patchRefs.has(arrayPatchAssetId)).toBe(true);
    expect(patchRefs.has(mapKeyAssetId)).toBe(true);

    const unifiedDiff = [
      "@@ -1,2 +1,2 @@",
      `-asset://${diffDelId}.png`,
      `+asset://${diffAddId}.png`
    ].join("\n");
    const diffRefs = findUndoPayloadAssetReferences(unifiedDiff, {
      documentKind: "text-document",
      payloadFormat: "patch"
    });
    expect(diffRefs.has(diffAddId)).toBe(true);
    expect(diffRefs.has(diffDelId)).toBe(true);

    // End-to-end DB guard blocks deleting assets referenced only in patch / diff undo entries.
    await initTestDb();
    try {
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: USER_ID,
        name: "Patch Guard"
      });
      const patchAsset = await Asset.create<Asset>({
        id: patchAssetId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "layer.png",
        content_type: "image/png"
      });
      const diffAsset = await Asset.create<Asset>({
        id: diffAddId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "inline.png",
        content_type: "image/png"
      });
      await insertUndoEntry({
        kind: "image_document",
        documentId: "sk_patch_1",
        seq: 1,
        state: "applied",
        payloadFormat: "patch",
        forwardPayload: jsonPatch,
        inversePayload: "[]"
      });
      await insertUndoEntry({
        kind: "text-document",
        documentId: "txt_diff_1",
        seq: 1,
        state: "applied",
        payloadFormat: "patch",
        forwardPayload: unifiedDiff,
        inversePayload: ""
      });

      const patchHits = await findSavedAssetReferences(USER_ID, [patchAsset.id]);
      expect(patchHits).toHaveLength(1);
      expect(patchHits[0]?.kind).toBe("document_undo_entry");

      const diffHits = await findSavedAssetReferences(USER_ID, [diffAsset.id]);
      expect(diffHits).toHaveLength(1);
      expect(diffHits[0]?.kind).toBe("document_undo_entry");
    } finally {
      await closeDb();
    }
  });

  it("ASTRA-DOC-BE-35: invokes onUndoEntriesRemoved and module hook when pruning undo references", async () => {
    await initTestDb();
    const removedEvents: Array<{
      userId: string;
      removed: ReadonlyArray<{ kind: string; documentId: string }>;
    }> = [];
    const globalEvents: Array<{
      userId: string;
      removed: ReadonlyArray<{ kind: string; documentId: string }>;
    }> = [];
    setUndoEntriesRemovedHook((ev) => {
      globalEvents.push(ev);
    });
    try {
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: USER_ID,
        name: "Prune Hook"
      });
      await insertUndoEntry({
        kind: "timeline",
        documentId: "tl_hook_1",
        seq: 2,
        state: "applied",
        forwardPayload: JSON.stringify({ asset_id: "f".repeat(32) }),
        inversePayload: "{}"
      });

      const hits = [
        {
          kind: "timeline",
          documentId: "tl_hook_1",
          documentName: "Seq",
          assetIds: ["f".repeat(32)],
          maxReferencingAppliedSeq: 2,
          minReferencingUndoneSeq: null
        }
      ];

      await pruneDocumentUndoReferences(USER_ID, hits, {
        onUndoEntriesRemoved: (ev) => {
          removedEvents.push(ev);
        }
      });
      expect(removedEvents).toEqual([
        {
          userId: USER_ID,
          removed: [{ kind: "timeline", documentId: "tl_hook_1" }]
        }
      ]);
      // Per-call override suppresses module hook.
      expect(globalEvents).toEqual([]);

      await insertUndoEntry({
        kind: "workflow",
        documentId: "wf_hook_2",
        seq: 1,
        state: "undone",
        forwardPayload: "{}",
        inversePayload: "{}"
      });
      await pruneDocumentUndoReferences(USER_ID, [
        {
          kind: "workflow",
          documentId: "wf_hook_2",
          documentName: "WF",
          assetIds: ["f".repeat(32)],
          maxReferencingAppliedSeq: null,
          minReferencingUndoneSeq: 1
        }
      ]);
      expect(globalEvents).toEqual([
        {
          userId: USER_ID,
          removed: [{ kind: "workflow", documentId: "wf_hook_2" }]
        }
      ]);
    } finally {
      setUndoEntriesRemovedHook(null);
      await closeDb();
    }
  });

  it("CARBON-CRIT-10: scans snapshot_ref undo blobs for asset refs across all four hash keys and fails closed when missing", async () => {
    await initTestDb();
    const prevResolver = getProjectFolderResolver();
    const tmpRoot = await mkdtemp(join(tmpdir(), "nt-undo-snap-ref-"));
    try {
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: USER_ID,
        name: "Snapshot Ref Project"
      });
      const blobDir = join(tmpRoot, ".nodetool", "undo-blobs");
      await mkdir(blobDir, { recursive: true });
      setProjectFolderResolver(async (projectId) => {
        if (projectId !== PROJECT_ID) {
          return { ok: false, reason: "not_found", message: "missing" };
        }
        return {
          ok: true,
          workspace: createLocalWorkspace(tmpRoot),
          nodetoolDir: createLocalWorkspace(join(tmpRoot, ".nodetool"))
        };
      });

      const refAsset = await Asset.create<Asset>({
        id: "a".repeat(32),
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Referenced.png",
        content_type: "image/png"
      });
      const sketch = await ImageDocument.create<ImageDocument>({
        id: "sk_snap_ref_1",
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Sketch With Snapshot Undo",
        document: JSON.stringify({
          sketch: {
            version: 1,
            canvas: { width: 100, height: 100, backgroundColor: "#ffffff" },
            layers: [],
            activeLayerId: ""
          },
          layerBindings: []
        })
      });

      const keys = ["sha256", "blobSha256", "blobHash", "hash"] as const;
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const blobSha = (i + 1).toString(16).repeat(64);
        await writeFile(
          join(blobDir, blobSha),
          JSON.stringify({
            version: 1,
            layers: [{ id: `l${i}`, asset_id: refAsset.id }]
          }),
          "utf8"
        );
        await insertUndoEntry({
          kind: "image_document",
          documentId: sketch.id,
          seq: i + 1,
          state: "applied",
          payloadFormat: "snapshot_ref",
          forwardPayload: JSON.stringify({ [key]: blobSha }),
          inversePayload: JSON.stringify({ [key]: blobSha })
        });

        const hits = await findSavedAssetReferences(USER_ID, [refAsset.id]);
        expect(hits).toEqual([
          {
            kind: "document_undo_entry",
            sourceId: sketch.id,
            sourceName: "Sketch With Snapshot Undo",
            documentKind: "image_document",
            assetIds: [refAsset.id]
          }
        ]);

        // Clear entry before testing next key so each key is isolated.
        await getPortableDb()
          .delete(documentUndoEntries)
          .where(eq(documentUndoEntries.document_id, sketch.id));
      }

      // Missing blob fails closed with AssetReferenceCheckUnavailableError (CPP-66).
      const missingSha = "d".repeat(64);
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 10,
        state: "applied",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ blobHash: missingSha }),
        inversePayload: JSON.stringify({ blobHash: missingSha })
      });
      await expect(
        findSavedAssetReferences(USER_ID, [refAsset.id])
      ).rejects.toThrow(AssetReferenceCheckUnavailableError);
    } finally {
      setProjectFolderResolver(prevResolver);
      await rm(tmpRoot, { recursive: true, force: true });
      await closeDb();
    }
  });

  it("CARBON-CRIT-12: propagates projectId in UndoEntriesRemovedEvent and supports multiple subscribers without clobbering", async () => {
    await initTestDb();
    const seenA: Array<{
      userId: string;
      removed: ReadonlyArray<{ kind: string; documentId: string; projectId?: string }>;
    }> = [];
    const seenB: Array<{
      userId: string;
      removed: ReadonlyArray<{ kind: string; documentId: string; projectId?: string }>;
    }> = [];
    const unsubA = addUndoEntriesRemovedHook((ev) => {
      seenA.push(ev);
    });
    const unsubB = addUndoEntriesRemovedHook((ev) => {
      seenB.push(ev);
    });
    try {
      const customProjectId = "proj_custom_123";
      await Project.create<Project>({
        id: customProjectId,
        user_id: USER_ID,
        name: "Custom Project"
      });
      const wf = await Workflow.create<Workflow>({
        id: "wf_proj_prop_1",
        user_id: USER_ID,
        project_id: customProjectId,
        name: "WF Project",
        graph: { nodes: [], edges: [] }
      });
      await insertUndoEntry({
        kind: "workflow",
        documentId: wf.id,
        seq: 1,
        state: "applied",
        forwardPayload: JSON.stringify({ asset_id: "e".repeat(32) }),
        inversePayload: "{}"
      });

      const found = await findSavedAssetReferences(USER_ID, ["e".repeat(32)]);
      expect(found.length).toBeGreaterThan(0);

      await pruneDocumentUndoReferences(USER_ID, [
        {
          kind: "workflow",
          documentId: wf.id,
          documentName: "WF Project",
          projectId: customProjectId,
          assetIds: ["e".repeat(32)],
          maxReferencingAppliedSeq: 1,
          minReferencingUndoneSeq: null
        }
      ]);

      expect(seenA).toEqual([
        {
          userId: USER_ID,
          removed: [
            {
              kind: "workflow",
              documentId: wf.id,
              projectId: customProjectId
            }
          ]
        }
      ]);
      expect(seenB).toEqual(seenA);

      unsubA();
      await insertUndoEntry({
        kind: "workflow",
        documentId: wf.id,
        seq: 2,
        state: "applied",
        forwardPayload: JSON.stringify({ asset_id: "e".repeat(32) }),
        inversePayload: "{}"
      });
      await pruneDocumentUndoReferences(USER_ID, [
        {
          kind: "workflow",
          documentId: wf.id,
          documentName: "WF Project",
          projectId: customProjectId,
          assetIds: ["e".repeat(32)],
          maxReferencingAppliedSeq: 2,
          minReferencingUndoneSeq: null
        }
      ]);
      expect(seenA).toHaveLength(1);
      expect(seenB).toHaveLength(2);
    } finally {
      unsubA();
      unsubB();
      await closeDb();
    }
  });

  it("SOL-FINAL-3: returns undo_history_only refusal for snapshot_ref-only refs and prunes cleanly with clearUndoReferences: true", async () => {
    await initTestDb();
    const prevResolver = getProjectFolderResolver();
    const tmpRoot = await mkdtemp(join(tmpdir(), "nt-sol-final-3-"));
    const gcEvents: Array<{
      userId: string;
      removed: ReadonlyArray<{ kind: string; documentId: string; projectId?: string }>;
    }> = [];
    const unsub = addUndoEntriesRemovedHook((ev) => {
      gcEvents.push(ev);
    });
    try {
      await Project.create<Project>({
        id: PROJECT_ID,
        user_id: USER_ID,
        name: "Sol Final 3 Project"
      });
      const blobDir = join(tmpRoot, ".nodetool", "undo-blobs");
      await mkdir(blobDir, { recursive: true });
      setProjectFolderResolver(async (projectId) => {
        if (projectId !== PROJECT_ID) {
          return { ok: false, reason: "not_found", message: "missing" };
        }
        return {
          ok: true,
          workspace: createLocalWorkspace(tmpRoot),
          nodetoolDir: createLocalWorkspace(join(tmpRoot, ".nodetool"))
        };
      });

      const refAsset = await Asset.create<Asset>({
        id: "1".repeat(32),
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "OnlyInSnapshot.png",
        content_type: "image/png"
      });
      const sketch = await ImageDocument.create<ImageDocument>({
        id: "sk_sol_final_3",
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Snapshot Sketch",
        document: JSON.stringify({
          sketch: {
            version: 1,
            canvas: { width: 100, height: 100, backgroundColor: "#ffffff" },
            layers: [],
            activeLayerId: ""
          },
          layerBindings: []
        })
      });

      const cleanBlobSha = "a".repeat(64);
      const refBlobSha = "b".repeat(64);
      await writeFile(
        join(blobDir, cleanBlobSha),
        JSON.stringify({ version: 1, layers: [] }),
        "utf8"
      );
      await writeFile(
        join(blobDir, refBlobSha),
        JSON.stringify({
          version: 1,
          layers: [{ id: "layer_ref", asset_id: refAsset.id }]
        }),
        "utf8"
      );

      // applied: seq 1 (clean), seq 2 (ref blob) -> prune applied <= 2; keep seq 3 (clean)
      // undone:  seq 4 (clean), seq 5 (ref blob) -> prune undone >= 5; keep seq 4 (clean)
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 1,
        state: "applied",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ sha256: cleanBlobSha }),
        inversePayload: JSON.stringify({ sha256: cleanBlobSha })
      });
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 2,
        state: "applied",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ blobHash: refBlobSha }),
        inversePayload: JSON.stringify({ blobHash: cleanBlobSha })
      });
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 3,
        state: "applied",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ sha256: cleanBlobSha }),
        inversePayload: JSON.stringify({ sha256: cleanBlobSha })
      });
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 4,
        state: "undone",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ sha256: cleanBlobSha }),
        inversePayload: JSON.stringify({ sha256: cleanBlobSha })
      });
      await insertUndoEntry({
        kind: "image_document",
        documentId: sketch.id,
        seq: 5,
        state: "undone",
        payloadFormat: "snapshot_ref",
        forwardPayload: JSON.stringify({ blobSha256: refBlobSha }),
        inversePayload: JSON.stringify({ sha256: cleanBlobSha })
      });

      const backend = new WorkspaceAssetBackend();

      // 1. Default delete refuses with structured undo_history_only error.
      let caught: unknown;
      try {
        await backend.delete({ userId: USER_ID, id: refAsset.id });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AssetInUseError);
      const inUse = caught as AssetInUseError;
      expect(inUse.reason).toBe("undo_history_only");
      expect(inUse.documents).toEqual([
        {
          kind: "image_document",
          id: sketch.id,
          name: "Snapshot Sketch",
          assetIds: [refAsset.id]
        }
      ]);
      // Nothing pruned or deleted on refusal.
      expect(await listUndoSeqStates("image_document", sketch.id)).toHaveLength(5);
      expect(await Asset.find(USER_ID, refAsset.id)).not.toBeNull();
      expect(gcEvents).toEqual([]);

      // 2. Delete with clearUndoReferences: true prunes applied <= 2 and undone >= 5, deletes asset, and notifies GC.
      const deleted = await backend.delete({
        userId: USER_ID,
        id: refAsset.id,
        clearUndoReferences: true
      });
      expect(deleted.deleted_asset_ids).toEqual([refAsset.id]);
      expect(await Asset.find(USER_ID, refAsset.id)).toBeNull();
      expect(await listUndoSeqStates("image_document", sketch.id)).toEqual([
        { seq: 3, state: "applied" },
        { seq: 4, state: "undone" }
      ]);
      expect(gcEvents).toEqual([
        {
          userId: USER_ID,
          removed: [
            {
              kind: "image_document",
              documentId: sketch.id,
              projectId: PROJECT_ID
            }
          ]
        }
      ]);
    } finally {
      unsub();
      setProjectFolderResolver(prevResolver);
      await rm(tmpRoot, { recursive: true, force: true });
      await closeDb();
    }
  });
});
