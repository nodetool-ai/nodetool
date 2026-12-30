import { describe, expect, it } from "vitest";
import { type DocumentOperation, type LiveDocumentKind } from "@nodetool-ai/document-client";
import { deriveDeterministicDocumentId, isDraftVersionedKind, sha256Hex } from "@nodetool-ai/protocol";
import { createMemoryHost } from "../src/index.js";

const id = "1".repeat(32);
const mutationId = "2".repeat(32);
const timeline = {
  tracks: [{ id: "v1", type: "video", name: "V1", index: 0, visible: true, locked: false }],
  clips: [], markers: []
};
const clip = {
  op: "addClip", clip: {
    trackId: "v1", name: "Shot", mediaType: "video",
    startMs: 0, durationMs: 3000, inPointMs: 0, outPointMs: 3000
  }
};

interface CoreCase {
  readonly kind: LiveDocumentKind;
  readonly document: unknown;
  readonly op: DocumentOperation;
}

const cases: CoreCase[] = [
  {
    kind: "script",
    document: { id, name: "Script", document: { cast: [], sections: [{ id: "s", title: "Act I", lines: [] }] } },
    op: { op: "addScriptLine", sectionId: "s" }
  },
  {
    kind: "storyboard",
    document: { id, name: "Board", document: { shots: [], brief: "", style: "", entityIds: [], aspectRatio: "16:9" } },
    op: { op: "addShot" }
  },
  { kind: "timeline", document: timeline, op: clip },
  {
    kind: "application", document: { operations: [], variables: [], resources: [] },
    op: { op: "addOperation", operation: { name: "Gen", workflowId: "wf_1" } }
  },
  {
    kind: "game", document: { scenes: [{ id: "main", entities: [] }] },
    op: { op: "add_entity", scene_id: "main", entity: { name: "Hero" } }
  },
  { kind: "model3d", document: { objects: [] }, op: { op: "add_object", kind: "box", name: "Cube" } },
  { kind: "image_document", document: { layers: [] }, op: { op: "setCanvas", width: 800 } },
  { kind: "text-document", document: { text: "one\ntwo\n" }, op: { op: "replaceLines", startLine: 1, endLine: 2, lines: ["edited"] } }
];

describe("authoritative WASM handles", () => {
  it.each(cases)("$kind applies, undoes, redoes and checkpoints independently", async ({ kind, document, op }) => {
    const host = createMemoryHost({ documents: [{ id, kind, document }] });
    const ref = { kind, id, userId: host.userId };
    const backend = host.documents;
    const initial = await backend.getSnapshot(ref);
    expect(initial.document).toMatchObject(document);
    await expect(backend.applyOp({ ...ref, op, mutationId, expectedRevision: 0 })).resolves.toMatchObject({
      revision: 1, history: { canUndo: true }, delta: { kind }
    });
    const after = await backend.getSnapshot(ref);
    expect(after.document).not.toEqual(initial.document);
    await backend.undo({ ...ref, mutationId: "3".repeat(32), expectedRevision: 1 });
    expect((await backend.getSnapshot(ref)).document).toEqual(initial.document);
    await backend.redo({ ...ref, mutationId: "4".repeat(32), expectedRevision: 2 });
    expect((await backend.getSnapshot(ref)).document).toEqual(after.document);
    const changes = await backend.getDeltasSince({ ...ref, fromRevision: 0 });
    expect(changes.deltas.map((entry) => entry.delta?.kind)).toEqual([kind, kind, kind]);
    const checkpoint = await backend.checkpoint({ ...ref, expectedRevision: 3 });
    expect(Boolean(checkpoint.versionId)).toBe(isDraftVersionedKind(kind));
    host.dispose();
  });

  it("rebases disjoint timeline operations and refuses missing or overlapping dependencies", async () => {
    const kind = "timeline";
    const host = createMemoryHost({ documents: [{ kind, id, document: timeline }] });
    const ref = { kind, id, userId: host.userId, expectedRevision: 0 } as const;
    const first = await host.documents.applyOp({ ...ref, op: clip, mutationId });
    expect(first.idMap?.clip).toBe(deriveDeterministicDocumentId(mutationId, 0, 0));
    const marker = {
      ...ref, mutationId: "5".repeat(32), allowIndependent: true,
      requiresMutationId: mutationId,
      op: { op: "markers.add", id: "m", timeMs: 500, label: "Marker" }
    };
    await expect(host.documents.applyOp({ ...marker, requiresMutationId: "0".repeat(32) }))
      .rejects.toMatchObject({ conflictCode: "dependency_failed" });
    await expect(host.documents.applyOp(marker)).resolves.toMatchObject({ rebasedFrom: 0, baseRevision: 1, revision: 2 });
    await expect(host.documents.applyOp({ ...marker, mutationId: "6".repeat(32), expectedRevision: 1 }))
      .rejects.toMatchObject({ conflictCode: "revision_conflict", currentRevision: 2 });
    host.dispose();
  });

  it("checks text diffs against file bytes and retains their checkpoint hash through undo", async () => {
    const before = "before\n";
    const after = "after\n";
    const kind = "text-document";
    const bytes = new TextEncoder();
    const host = createMemoryHost({ documents: [{ kind, id, document: { text: before }, fileBytes: bytes.encode(before) }] });
    const ref = { id, kind, userId: host.userId } as const;
    const patch = {
      ...ref, expectedRevision: 0, mutationId, payloadFormat: "patch" as const,
      forwardPayload: "@@ -1,1 +1,1 @@\n-before\n+after\n",
      inversePayload: "@@ -1,1 +1,1 @@\n-after\n+before\n"
    };
    await expect(host.documents.commitPatch({ ...patch, fileBytes: bytes.encode(before) })).rejects.toThrow(/fileBytes/);
    await host.documents.commitPatch({ ...patch, fileBytes: bytes.encode(after) });
    expect(await host.documents.checkpoint(ref)).toMatchObject({ fileHash: sha256Hex(after) });
    await host.documents.undo({ ...ref, expectedRevision: 1, mutationId: "3".repeat(32) });
    expect(await host.documents.checkpoint(ref)).toMatchObject({ fileHash: sha256Hex(before) });
    host.dispose();
  });

  it("rejects mismatched snapshot references without changing the model", async () => {
    const kind = "model3d";
    const host = createMemoryHost({ documents: [{
      kind, id, document: { content_hash: sha256Hex("old") }, fileBytes: new TextEncoder().encode("old")
    }] });
    const bytes = async () => new TextDecoder().decode(await host.media.readBytes(`asset://${id}`));
    expect(await bytes()).toBe("old");
    const patch = {
      kind, id, userId: host.userId, expectedRevision: 0, mutationId,
      payloadFormat: "snapshot_ref", fileBytes: new TextEncoder().encode("next"),
      forwardPayload: sha256Hex("next"), inversePayload: sha256Hex("old")
    } as const;
    await expect(host.documents.commitPatch({ ...patch, forwardPayload: sha256Hex("wrong") })).rejects.toThrow(/reference/);
    await expect(host.documents.commitPatch(patch)).resolves.toMatchObject({ revision: 1 });
    expect(await host.documents.getSnapshot(patch)).toMatchObject({ document: { content_hash: patch.forwardPayload } });
    expect(await bytes()).toBe("next");
    await host.documents.undo({ kind, id, userId: host.userId, expectedRevision: 1, mutationId: "3".repeat(32) });
    expect(await bytes()).toBe("old");
    host.dispose();
  });
});
