import { describe, expect, it, vi } from "vitest";
import {
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentUnavailableError,
  DocumentValidationError
} from "@nodetool-ai/document-client";
import { shortResourceId } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { scriptDocument } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import { storyboardDocument } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { createReadOnlyMemoryHost } from "../src/readOnly.js";

const userId = "viewer";
const projectId = "personal:viewer";
const id = "0123456789abcdef0123456789abcdef";
const ref = { kind: "jsscript" as const, id, userId };
const script = { ...ref, document: emptyJsScriptDocument(), collaboratorUserIds: ["guest"] };

describe("read-only memory host", () => {
  it("keeps scoped reads, snapshots, deltas and write-free UI hints", async () => {
    const host = createReadOnlyMemoryHost({ userId, projectId, documents: [script] });
    const listener = vi.fn();
    const short = shortResourceId(id);
    const release = host.documents.subscribe(ref.kind, short, listener);
    const snapshot = await host.documents.getSnapshot<{ code: string }>({ ...ref, id: short, userId: "guest" });
    expect(snapshot).toMatchObject({ id, projectId, revision: 0 });
    snapshot.document.code = "ignored";
    await expect(host.jsScripts.get(short)).resolves.toMatchObject({ id, document: { code: "" } });
    await expect(host.documents.getSnapshot({ ...ref, userId: "stranger" })).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(host.documents.getSnapshot({ ...ref, scope: { projects: [] } })).rejects.toBeInstanceOf(DocumentForbiddenError);
    await host.documents.emitUiHint({ ...ref, hintType: "switch_tab", payload: {} });
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ id, uiHint: { hintType: "switch_tab", payload: {} } }));
    release();
    await expect(host.documents.getDeltasSince({ ...ref, fromRevision: 0 })).resolves.toMatchObject({
      currentRevision: 0, deltas: [], fullReloadRequired: false
    });
    host.dispose();
    await expect(host.documents.getSnapshot(ref)).rejects.toBeInstanceOf(DocumentUnavailableError);
  });

  it("validates seeds and releases media even with an outstanding URL lease", async () => {
    expect(() => createReadOnlyMemoryHost({ documents: [script, script] })).toThrow(DocumentValidationError);
    const host = createReadOnlyMemoryHost({
      documents: [{ kind: "model3d", id: "scene", document: {}, fileBytes: new Uint8Array([5]) }],
      media: [{ id, name: "Cover", file: new Blob(["seed"]) }]
    });
    const url = await host.media.resolve("asset://" + shortResourceId(id));
    expect(url).toMatch(/^blob:/);
    const row = await host.media.get(id);
    expect(row.get_url).toBe(url);
    expect(await host.media.search("cover")).toEqual([row]);
    expect(new TextDecoder().decode(await host.media.readBytes(id))).toBe("seed");
    expect(new Uint8Array(await host.media.readBytes("asset://scene"))).toEqual(new Uint8Array([5]));
    host.dispose();
    await expect(fetch(String(url))).rejects.toThrow();
    await expect(host.media.get(id)).rejects.toBeInstanceOf(DocumentUnavailableError);
  });

  it("cannot enable document, draft or file writes through a caller-supplied flag", async () => {
    const options = {
      userId, projectId, readOnly: false,
      documents: [
        script,
        { kind: "script" as const, id, document: scriptDocument.parse({}) },
        { kind: "storyboard" as const, id, document: storyboardDocument.parse({
          screenplay: null, shots: [], brief: "", style: "", aspectRatio: "16:9",
          directorModel: null, imageModel: null, videoModel: null
        }) }
      ],
      media: [{ id, name: "Cover", file: new Blob(["seed"]) }]
    };
    const host = createReadOnlyMemoryHost(options);
    expect(host.readOnly).toBe(true);
    const listener = vi.fn();
    host.documents.subscribe(ref.kind, id, listener);
    const edit = { ...ref, mutationId: "a".repeat(32), expectedRevision: 0 };
    const op = { op: "setCode", code: "return 2" };
    const file = new File(["new"], "new.png");
    expect(() => host.seedDocument({ ...script, id: "new" })).toThrow(DocumentForbiddenError);
    await expect(host.documents.applyOp({ ...edit, op })).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.documents.applyBatch({ ...edit, ops: [op] })).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.documents.commitPatch({
      ...edit, payloadFormat: "patch", forwardPayload: "[]", inversePayload: "[]"
    })).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.documents.undo(edit)).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.documents.redo(edit)).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.documents.checkpoint(ref)).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.saveDraft({ ...ref, name: "Changed" })).rejects.toBeInstanceOf(DocumentForbiddenError);
    for (const drafts of [host.jsScripts, host.scripts, host.storyboards]) {
      await expect(drafts.get(id)).resolves.toMatchObject({ id, projectId });
      await expect(drafts.create({ projectId, name: "New" })).rejects.toBeInstanceOf(DocumentForbiddenError);
      await expect(drafts.update({ id, name: "Changed" })).rejects.toBeInstanceOf(DocumentForbiddenError);
    }
    await expect(host.media.upload(file)).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(host.media.replace(id, file, { expectedUpdatedAt: "read-only" })).rejects.toBeInstanceOf(DocumentForbiddenError);
    expect(listener).not.toHaveBeenCalled();
    await expect(host.documents.getSnapshot(ref)).resolves.toMatchObject({ revision: 0, document: { code: "" } });
    host.dispose();
  });
});
