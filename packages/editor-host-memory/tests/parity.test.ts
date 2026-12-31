import { describe, expect, it } from "vitest";
import {
  DocumentUnavailableError,
  DocumentValidationError
} from "@nodetool-ai/document-client";
import {
  DOCUMENT_MAX_INLINE_DELTA_BYTES,
  hashMarkdownBlock,
  sha256Hex,
  shortResourceId
} from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { createMemoryHost } from "../src/index.js";

const id = "0123456789abcdef0123456789abcdef";
const userId = "author";
const mutationId = "a".repeat(32);
const second = "b".repeat(32);
const ref = { kind: "jsscript" as const, id, userId };
const script = { ...ref, document: emptyJsScriptDocument() };
const edit = { ...ref, mutationId, expectedRevision: 0, op: { op: "setCode", code: "return 42" } };
const bytes = new TextEncoder();
const textRef = { kind: "text-document" as const, id, userId };
const initial = { name: "notes.md", text: "One\n", metadata: { tag: "note" } };
const patch = {
  ...textRef, expectedRevision: 0, mutationId, payloadFormat: "patch" as const,
  forwardPayload: "@@ -1,1 +1,1 @@\n-One\n+Two\n",
  inversePayload: "@@ -1,1 +1,1 @@\n-Two\n+One\n"
};

describe("portable document replay and identity", () => {
  it("uses a single mutation identity for detached saves, live edits and prerequisites", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    await host.saveDraft({ ...ref, mutationId, name: "A draft" });
    await expect(host.documents.applyOp({ ...edit, expectedRevision: 1 }))
      .rejects.toMatchObject({ conflictCode: "mutation_id_reused" });
    await expect(host.documents.applyOp({ ...edit, mutationId: second, expectedRevision: 1, requiresMutationId: mutationId }))
      .resolves.toMatchObject({ revision: 2 });
    await expect(host.saveDraft({ ...ref, mutationId: second, name: "Another draft" }))
      .rejects.toMatchObject({ conflictCode: "mutation_id_reused" });
    host.dispose();
  });

  it("replays full and short addresses for the same document", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    await host.documents.applyOp({ ...edit, id: shortResourceId(id) });
    await expect(host.documents.applyOp(edit)).resolves.toMatchObject({ replayed: true, id, revision: 1 });
    host.dispose();
  });

  it("rejects a replay disposed while computing request identity", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    await host.documents.applyOp(edit);
    const replay = host.documents.applyOp(edit);
    await Promise.resolve();
    host.dispose();
    await expect(replay).rejects.toBeInstanceOf(DocumentUnavailableError);
  });

  it("resolves exact IDs on create and preserves their project on retries", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    const input = { id: shortResourceId(id), name: "Named short ID", projectId: host.projectId };
    const created = await host.jsScripts.create(input);
    expect(created.id).toBe(input.id);
    expect(await host.jsScripts.create(input)).toEqual(created);
    expect((await host.jsScripts.get(id)).name).not.toBe(input.name);
    await expect(host.jsScripts.create({ ...input, projectId: "other" })).rejects.toThrow(/project/);
    host.dispose();
  });

  it("retains the group's undo label for subsequent unlabelled live edits", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    const group = { ...edit, editingInstance: "writer", groupId: "typing" };
    await host.documents.applyOp({ ...group, label: "Type" });
    const changed = await host.documents.applyOp({
      ...group, expectedRevision: 1, mutationId: second, op: { op: "setCode", code: "return 43" }
    });
    expect(changed.history).toMatchObject({ undoDepth: 1, undoLabel: "Type" });
    host.dispose();
  });
});

describe("file-backed parity", () => {
  it("matches the text field, derives metadata and hash, and checks inverse and bytes", async () => {
    const host = createMemoryHost({ userId, documents: [{ ...textRef, document: initial }] });
    await expect(host.documents.commitPatch({ ...patch, nextDocumentJson: JSON.stringify({ text: "Wrong" }) }))
      .rejects.toBeInstanceOf(DocumentValidationError);
    await expect(host.documents.commitPatch({ ...patch, payloadFormat: "snapshot_ref" }))
      .rejects.toThrow(/snapshot/i);
    await host.documents.commitPatch({ ...patch, nextDocumentJson: JSON.stringify({ content: "Two\n" }) });
    expect(await host.documents.getSnapshot(textRef)).toMatchObject({
      document: {
        text: "Two\n", content: "Two\n", content_hash: sha256Hex("Two\n"),
        metadata: { tag: "note", document_blocks: { blocks: [{ hash: hashMarkdownBlock("Two") }] } }
      }
    });
    expect(await host.documents.checkpoint(textRef)).toMatchObject({ fileHash: sha256Hex("Two\n") });
    host.dispose();
  });

  it("keeps block identity and file bytes current through undo, redo and detached save", async () => {
    const host = createMemoryHost({ userId, documents: [{ ...textRef, document: initial }] });
    const read = async () => (await host.documents.getSnapshot<{
      text: string; content: string; content_hash: string;
      metadata: { document_blocks: { blocks: { id: string; hash: string }[] } }
    }>(textRef)).document;
    const block = (await read()).metadata.document_blocks.blocks[0];
    const verify = async (text: string): Promise<void> => {
      expect(await read()).toMatchObject({
        text, content: text, content_hash: sha256Hex(text),
        metadata: { tag: "note", document_blocks: { blocks: [{ id: block.id, hash: hashMarkdownBlock(text.trimEnd()) }] } }
      });
      expect(await host.documents.checkpoint(textRef)).toMatchObject({ fileHash: sha256Hex(text) });
    };
    await host.documents.commitPatch(patch);
    await host.documents.undo({ ...textRef, mutationId: second, expectedRevision: 1 });
    await verify("One\n");
    await host.documents.redo({ ...textRef, mutationId: "c".repeat(32), expectedRevision: 2 });
    await verify("Two\n");
    await host.saveDraft({ ...textRef, document: { text: "Three\n" } });
    await verify("Three\n");
    host.dispose();
  });

  it.each(["game", "image_document"] as const)("replaces %s snapshots without retaining deleted fields", async (kind) => {
    const before = { name: "Original", removed: true };
    const after = { name: "New" };
    const ref = { userId, kind, id };
    const host = createMemoryHost({ userId, documents: [{ ...ref, document: before, fileBytes: bytes.encode(JSON.stringify(before)) }] });
    const change = {
      ...ref, expectedRevision: 0, mutationId, payloadFormat: "snapshot_ref" as const,
      forwardPayload: sha256Hex(JSON.stringify(after)), inversePayload: sha256Hex(JSON.stringify(before)),
      fileBytes: bytes.encode(JSON.stringify(after)), nextDocumentJson: JSON.stringify(after)
    };
    await expect(host.documents.commitPatch({ ...change, nextDocumentJson: JSON.stringify(before) })).rejects.toBeInstanceOf(DocumentValidationError);
    await host.documents.commitPatch(change);
    expect((await host.documents.getSnapshot(ref)).document).toEqual(after);
    await host.documents.undo({ ...ref, mutationId: second, expectedRevision: 1 });
    expect((await host.documents.getSnapshot(ref)).document).toEqual(before);
    host.dispose();
  });

  it("retains a model's materialized checkpoint for the same revision and falls back to the asset hash", async () => {
    const ref = { userId, kind: "model3d" as const, id };
    const host = createMemoryHost({ userId, documents: [{ ...ref, document: { content_hash: sha256Hex("base") } }] });
    expect(await host.documents.checkpoint(ref)).toMatchObject({ fileHash: sha256Hex("base") });
    const materializedFileBytes = bytes.encode("rendered");
    await host.documents.checkpoint({ ...ref, materializedFileBytes });
    expect(await host.documents.checkpoint(ref)).toMatchObject({ fileHash: sha256Hex("rendered") });
    await host.saveDraft({ ...ref, document: { content_hash: sha256Hex("new") } });
    expect(await host.documents.checkpoint(ref)).toMatchObject({ fileHash: sha256Hex("new") });
    host.dispose();
  });
});

it("rebases a disjoint timeline marker when the known prior operation produced an oversized delta", async () => {
  const ref = { userId, kind: "timeline" as const, id };
  const host = createMemoryHost({ userId, documents: [{ ...ref, document: {
    tracks: [{ id: "v1", type: "video", name: "V1", index: 0, visible: true, locked: false }],
    clips: [], markers: []
  } }] });
  const result = await host.documents.applyOp({ ...ref, mutationId, expectedRevision: 0, op: {
    op: "addClip", clip: {
      trackId: "v1", name: "x".repeat(DOCUMENT_MAX_INLINE_DELTA_BYTES), mediaType: "video",
      startMs: 0, durationMs: 3000, inPointMs: 0, outPointMs: 3000
    }
  } });
  expect(result.deltaOmitted).toBe(true);
  expect(await host.documents.getDeltasSince({ ...ref, fromRevision: 0 })).toMatchObject({ fullReloadRequired: true });
  await expect(host.documents.applyOp({
    ...ref, expectedRevision: 0, mutationId: second, allowIndependent: true,
    op: { op: "markers.add", id: "m", timeMs: 500, label: "Marker" }
  })).resolves.toMatchObject({ rebasedFrom: 0, revision: 2 });
  host.dispose();
});
