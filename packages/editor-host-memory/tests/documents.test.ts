import { describe, expect, it, vi } from "vitest";
import {
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentUnavailableError,
  DocumentValidationError,
  type DocumentUiHintEvent
} from "@nodetool-ai/document-client";
import {
  runDocumentBackendConformanceSuite,
  type DocumentBackendConformanceFixture
} from "@nodetool-ai/document-client/testing";
import { assertEditorHostContract } from "@nodetool-ai/editor-kit/testing";
import { shortResourceId } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { createMemoryHost } from "../src/index.js";

const userId = "author";
const projectId = "personal:author";
const collaboratorUserId = "editor";
const id = "0123456789abcdef0123456789abcdef";
const ref = { kind: "jsscript" as const, id, userId };
const script = { ...ref, document: emptyJsScriptDocument() };
const edit = {
  ...ref, op: { op: "setCode", code: "return 42" },
  mutationId: "a".repeat(32), expectedRevision: 0
};

async function createFixture(): Promise<DocumentBackendConformanceFixture> {
  let time = Date.now();
  const host = createMemoryHost({ userId, projectId, now: () => time });
  const backend = host.documents;
  const hints: DocumentUiHintEvent[] = [];
  return {
    backend, userId, projectId, collaboratorUserId,
    advanceClock(ms) { time += ms; },
    async seedWorkflow({ id = crypto.randomUUID().replaceAll("-", ""), name = "Workflow", withCollaborator } = {}) {
      host.seedDocument({
        kind: "workflow", id,
        document: { id, name, graph: { nodes: [], edges: [] } },
        collaboratorUserIds: withCollaborator ? [collaboratorUserId] : []
      });
      backend.subscribe("workflow", id, (event) => {
        if (event?.uiHint) {
          hints.push({ kind: "workflow", id, ...event.uiHint, writerInstance: event.writerInstance });
        }
      });
      const { updatedAt } = await backend.getSnapshot({ kind: "workflow", id, userId });
      return { id, name, updatedAt };
    },
    async saveWorkflowLegacy({ id, name, baseUpdatedAt }) {
      const { document } = await backend.getSnapshot<Record<string, unknown>>({ kind: "workflow", id, userId });
      await host.saveDraft({ kind: "workflow", id, document: { ...document, name }, baseUpdatedAt });
    },
    seedJsScript: () => host.jsScripts.create({ name: "Script", projectId }),
    getEmittedUiHints: () => hints,
    async cleanup() { host.dispose(); }
  };
}

runDocumentBackendConformanceSuite("MemoryHost (WASM)", createFixture, { describe, it, expect });

describe("document ownership", () => {
  it("satisfies the shared editor host contract with real Script changes", async () => {
    const host = createMemoryHost({ userId, projectId });
    await host.scripts.create({
      id: "host-probe", name: "Probe", projectId,
      document: { sections: [{ id: "section", lines: [] }], cast: [] }
    });
    try {
      await assertEditorHostContract({
        host,
        notifications: () => host.notifications.map(({ message }) => message),
        async publish(event) {
          await host.documents.applyOp({
            userId, kind: event.kind, id: event.id, expectedRevision: event.baseRevision,
            mutationId: crypto.randomUUID().replaceAll("-", ""),
            op: { op: "addScriptLine", sectionId: "section" }
          });
        }
      });
    } finally {
      host.dispose();
    }
  });

  it("adopts a detached script and board into live editing and preserves their links", async () => {
    const host = createMemoryHost({ userId, projectId });
    const script = await host.scripts.create({ id, name: "Script", projectId });
    const board = await host.storyboards.create({ id, name: "Board", projectId });
    await host.scripts.update({ id, storyboardId: board.id, timelineId: "timeline", baseUpdatedAt: script.updatedAt });
    await host.storyboards.update({ id, timelineId: "timeline", baseUpdatedAt: board.updatedAt });
    await host.documents.applyOp({ ...edit, kind: "storyboard", op: { op: "addShot" }, expectedRevision: 2 });
    expect(await host.storyboards.get(id)).toMatchObject({
      timelineId: "timeline", name: "Board", document: { shots: [expect.objectContaining({ type: "shot" })] }
    });
    expect(await host.scripts.get(id)).toMatchObject({ name: "Script", storyboardId: id, timelineId: "timeline" });
    await host.scripts.update({ id, storyboardId: null });
    expect((await host.scripts.get(id)).storyboardId).toBeUndefined();
    host.dispose();
  });

  it("serializes concurrent writes, publishes once, and allows a sibling to undo", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    const separate = createMemoryHost({ userId, documents: [script] });
    const left = vi.fn();
    const right = vi.fn();
    const unsubscribe = host.documents.subscribe(ref.kind, id, left);
    host.documents.subscribe(ref.kind, id, right);
    const [first, stale, replay] = await Promise.allSettled([
      host.documents.applyOp({ ...edit, editingInstance: "left" }),
      host.documents.applyOp({ ...edit, mutationId: "b".repeat(32) }),
      host.documents.applyOp(edit)
    ]);
    expect(first).toMatchObject({ status: "fulfilled", value: { revision: 1 } });
    expect(stale).toMatchObject({ status: "rejected", reason: { currentRevision: 1 } });
    expect(replay).toMatchObject({ status: "fulfilled", value: { replayed: true } });
    expect(left).toHaveBeenCalledOnce();
    expect(right).toHaveBeenCalledWith(expect.objectContaining({ writerInstance: "left", revision: 1 }));
    unsubscribe();
    await host.documents.undo({
      ...ref, mutationId: "c".repeat(32), editingInstance: "right", expectedRevision: 1
    });
    expect(left).toHaveBeenCalledOnce();
    expect(right).toHaveBeenCalledTimes(2);
    expect(await host.documents.getSnapshot(ref)).toMatchObject({ revision: 2, document: { code: "" } });
    expect(await separate.documents.getSnapshot(ref)).toMatchObject({ revision: 0, document: { code: "" } });
    host.dispose();
    host.dispose();
    await expect(host.documents.applyOp(edit)).rejects.toBeInstanceOf(DocumentUnavailableError);
    await expect(separate.documents.applyOp(edit)).resolves.toMatchObject({ revision: 1 });
    separate.dispose();
  });

  it("isolates named IDs, scopes, users and short IDs, and refuses ambiguous prefixes", async () => {
    const host = createMemoryHost({ userId, projectId, documents: [script] });
    const short = shortResourceId(id);
    await expect(host.documents.getSnapshot({ ...ref, id: short })).resolves.toMatchObject({ id });
    await expect(host.documents.getSnapshot({ ...ref, userId: "other" })).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(host.documents.getSnapshot({ ...ref, scope: { projects: ["elsewhere"] } })).rejects.toBeInstanceOf(DocumentForbiddenError);
    host.seedDocument({ ...script, id: short + "0".repeat(20) });
    await expect(host.documents.getSnapshot({ ...ref, id: short })).rejects.toThrow(/ambiguous/i);
    host.seedDocument({ ...script, id: "personal:author" });
    await expect(host.documents.getSnapshot({ ...ref, id: "personal:author" })).resolves.toMatchObject({ id: "personal:author" });
    host.dispose();
  });

  it("blocks writes to read-only hosts and rejects writes pending at disposal", async () => {
    const view = createMemoryHost({ userId, readOnly: true, documents: [script] });
    await expect(view.documents.getSnapshot(ref)).resolves.toMatchObject({ revision: 0 });
    await expect(view.documents.applyOp(edit)).rejects.toBeInstanceOf(DocumentForbiddenError);
    await expect(view.jsScripts.create({ name: "New", projectId })).rejects.toBeInstanceOf(DocumentForbiddenError);
    view.dispose();
    const host = createMemoryHost({ userId, documents: [script] });
    const pending = host.documents.applyOp(edit);
    host.dispose();
    await expect(pending).rejects.toBeInstanceOf(DocumentUnavailableError);
  });

  it("validates forward and inverse payloads before committing an omitted-delta patch", async () => {
    const host = createMemoryHost({ userId, documents: [script] });
    const patch = {
      ...ref, expectedRevision: 0, mutationId: "f".repeat(32), payloadFormat: "patch" as const,
      forwardPayload: JSON.stringify([{ op: "replace", path: "/code", value: "return 2" }]),
      inversePayload: JSON.stringify([{ op: "replace", path: "/code", value: "" }])
    };
    await expect(host.documents.commitPatch({ ...patch, inversePayload: "[]" })).rejects.toBeInstanceOf(DocumentValidationError);
    await expect(host.documents.commitPatch(patch)).resolves.toMatchObject({ revision: 1, deltaOmitted: true });
    expect(await host.documents.getDeltasSince({ ...ref, fromRevision: 0 })).toMatchObject({ fullReloadRequired: true, deltas: [] });
    expect(await host.jsScripts.get(id)).toMatchObject({ document: { code: "return 2" } });
    await host.documents.undo({ ...ref, expectedRevision: 1, mutationId: "0".repeat(32) });
    expect(await host.jsScripts.get(id)).toMatchObject({ document: { code: "" } });
    host.dispose();
  });

  it("shares detached save CAS and mutation replay with live reads and checkpoint", async () => {
    const host = createMemoryHost({ userId, projectId });
    const create = { id, projectId, name: "Draft" };
    const initial = await host.jsScripts.create(create);
    expect(await host.jsScripts.create(create)).toEqual(initial);
    const input = {
      id, document: { ...initial.document, code: "return 1" }, baseUpdatedAt: initial.updatedAt,
      mutationId: "b".repeat(32)
    };
    const first = await host.jsScripts.update(input);
    expect(first.updatedAt).not.toBe(initial.updatedAt);
    await host.documents.applyOp({ ...edit, expectedRevision: 1 });
    await expect(host.jsScripts.update(input)).resolves.toEqual({ ...first, replayed: true });
    await expect(host.jsScripts.update({ ...input, mutationId: "d".repeat(32) })).rejects.toBeInstanceOf(DocumentConflictError);
    await expect(host.documents.checkpoint({ ...ref, expectedRevision: 1 })).rejects.toMatchObject({ currentRevision: 2 });
    expect(await host.documents.checkpoint({ ...ref, expectedRevision: 2 })).toMatchObject({ revision: 2, versionId: expect.any(String) });
    expect(await host.jsScripts.get(id)).toMatchObject({ document: { code: "return 42" } });
    host.dispose();
  });
});
