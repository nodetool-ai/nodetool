import { expect, it, vi } from "vitest";
import {
  DocumentConflictError,
  DocumentUnavailableError,
  type ApplyDocumentOpRequest
} from "@nodetool-ai/document-client";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  createExtraDocumentLiveSession,
  loadExtraWasmModule,
  WasmExtraOptimisticHandle
} from "../src/extras.js";
import type { DocumentsPort } from "../src/ports.js";

const insert = (offset: number, text: string) => ({
  op: "patchCodeRange", startOffset: offset, endOffset: offset, insertText: text
});

/** Real optimistic queue and WASM cores, with a remote write ahead of the first request. */
async function openScript(remoteCode: string, transientFailure = false) {
  const core = await loadExtraWasmModule();
  const initialDocument = { ...emptyJsScriptDocument(), code: "a\n" };
  const remote = { ...initialDocument, code: remoteCode };
  const server = new WasmExtraOptimisticHandle("jsscript", core, remote);
  const common = {
    kind: "jsscript" as const, id: "shared", updatedAt: "2026-01-01T10:00:00Z",
    history: EMPTY_DOCUMENT_HISTORY_SUMMARY
  };
  let revision = 1;
  const calls: ApplyDocumentOpRequest[] = [];
  const accepted: string[] = [];
  const visible: string[] = [];
  const onConflict = vi.fn();
  const documents: DocumentsPort = {
    subscribe: () => () => {},
    async getSnapshot<TDoc>() {
      // This fixture serves only the JS script type passed to the session below.
      return { ...common, projectId: "test", revision, schemaVersion: 1, document: server.getOptimisticDoc() as TDoc };
    },
    getDeltasSince: async () => ({ ...common, currentRevision: revision, fullReloadRequired: true, deltas: [] }),
    async applyOp(request) {
      calls.push(request);
      if (request.expectedRevision !== revision) {
        throw new DocumentConflictError("revision_conflict", "Another writer changed this script.");
      }
      if (transientFailure) {
        transientFailure = false;
        throw new DocumentUnavailableError("Request timed out.");
      }
      const baseRevision = revision;
      const result = server.applyOptimisticMutation({
        kind: "op", op: request.op, idSeed: request.idSeed ?? request.mutationId
      });
      if (!result.ok) {
        throw new Error(result.message);
      }
      if (result.changed) revision++;
      accepted.push(server.getOptimisticDoc().code);
      return { ...common, baseRevision, revision, replayed: false, delta: result.delta };
    },
    async applyBatch(request) {
      if (request.expectedRevision !== revision) {
        throw new DocumentConflictError("revision_conflict", "Another writer changed this script.");
      }
      if (transientFailure) {
        transientFailure = false;
        throw new DocumentUnavailableError("Request timed out.");
      }
      const baseRevision = revision;
      const result = server.applyOptimisticMutation({
        kind: "batch", ops: request.ops, idSeed: request.idSeed ?? request.mutationId
      });
      if (!result.ok) throw new Error(result.message);
      if (result.changed) revision++;
      accepted.push(server.getOptimisticDoc().code);
      return { ...common, baseRevision, revision, replayed: false, delta: result.delta };
    },
    undo: vi.fn(), redo: vi.fn(), commitPatch: vi.fn(),
    checkpoint: vi.fn(), emitUiHint: vi.fn()
  };
  const session = createExtraDocumentLiveSession({
    kind: common.kind, documentId: common.id, documents, initialDocument,
    loadExtraCore: async () => core,
    onConflict,
    onDelta: (_, doc) => visible.push(doc.code)
  });
  await session.ready;
  return {
    session, server, calls, accepted, visible, onConflict,
    dispose() {
      session.dispose();
      server.dispose();
    }
  };
}

it("converges on an identical insertion without replaying it into the next edit", async () => {
  const { session, server, visible, onConflict, dispose } = await openScript("a\nb\n");
  try {
    expect(session.applyOp(insert(2, "b\n"))?.ok).toBe(true);
    expect(session.applyOp(insert(4, "c\n"))?.ok).toBe(true);
    await session.flush();
    expect(server.getOptimisticDoc().code).toBe("a\nb\nc\n");
    expect(session.getConfirmedDoc()?.code).toBe("a\nb\nc\n");
    expect(session.getOptimisticDoc()?.code).toBe("a\nb\nc\n");
    expect(session.getConfirmedRevision()).toBe(2);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible).not.toContain("a\nb\nc\nb\n");
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("keeps both edits when one splice object is reused inside an explicit batch", async () => {
  const { session, server, accepted, onConflict, dispose } = await openScript("a\nb\n");
  try {
    const op = insert(2, "b\n");
    session.applyBatch([op, op]);
    await session.flush();
    expect(accepted).toEqual(["a\nb\nb\n"]);
    expect(server.getOptimisticDoc().code).toBe("a\nb\nb\n");
    expect(session.getOptimisticDoc()?.code).toBe("a\nb\nb\n");
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("retries an explicit batch after a transient failure without duplicating the rebased splices", async () => {
  const { session, server, accepted, onConflict, dispose } = await openScript("prefix\na\n", true);
  try {
    session.applyBatch([insert(2, "b\n"), insert(4, "c\n")]);
    await session.flush();
    expect(accepted).toEqual(["prefix\na\nb\nc\n"]);
    expect(server.getOptimisticDoc().code).toBe("prefix\na\nb\nc\n");
    expect(session.getConfirmedDoc()?.code).toBe("prefix\na\nb\nc\n");
    expect(session.getOptimisticDoc()?.code).toBe("prefix\na\nb\nc\n");
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("keeps the same intent when the caller uses one splice object twice", async () => {
  const { session, server, dispose } = await openScript("a\nb\n");
  try {
    const op = insert(2, "b\n");
    session.applyOp(op);
    session.applyOp(op);
    await session.flush();
    expect(server.getOptimisticDoc().code).toBe("a\nb\nb\n");
    expect(session.getOptimisticDoc()?.code).toBe("a\nb\nb\n");
  } finally {
    dispose();
  }
});

it("keeps the following typing burst together when the queue combines its operations", async () => {
  const { session, server, accepted, dispose } = await openScript("prefix\na\n");
  try {
    const options = { groupId: "typing" };
    session.applyOp(insert(2, "b\n"), options);
    session.applyOp(insert(4, "c\n"), options);
    expect(session.applyOp(insert(6, "d\n"), options)).toMatchObject({ ok: true, coalesced: true });
    await session.flush();
    expect(accepted).toEqual(["prefix\na\nb\n", "prefix\na\nb\nc\nd\n"]);
    expect(server.getOptimisticDoc().code).toBe(accepted[1]);
    expect(session.getOptimisticDoc()?.code).toBe(accepted[1]);
  } finally {
    dispose();
  }
});

it("keeps the following splice in an explicit batch after the first edit converges", async () => {
  const { session, server, accepted, dispose } = await openScript("a\nb\n");
  try {
    session.applyBatch([insert(2, "b\n"), insert(4, "c\n")]);
    await session.flush();
    expect(accepted).toEqual(["a\nb\nc\n"]);
    expect(server.getOptimisticDoc().code).toBe(accepted[0]);
    expect(session.getOptimisticDoc()?.code).toBe(accepted[0]);
  } finally {
    dispose();
  }
});

it("retries the same rebased splice without taking the next queued edit's base", async () => {
  const { session, server, calls, accepted, onConflict, dispose } = await openScript("prefix\na\n", true);
  try {
    expect(session.applyOp(insert(2, "b\n"))?.ok).toBe(true);
    expect(session.applyOp(insert(4, "c\n"))?.ok).toBe(true);
    await session.flush();
    expect(calls).toHaveLength(4);
    expect(calls[1].idSeed).toBe(calls[0].idSeed);
    expect(calls[1].mutationId).not.toBe(calls[0].mutationId);
    expect(calls[2]).toEqual(calls[1]);
    expect(calls[3].idSeed).not.toBe(calls[1].idSeed);
    expect(accepted).toEqual(["prefix\na\nb\n", "prefix\na\nb\nc\n"]);
    expect(server.getOptimisticDoc().code).toBe(accepted[1]);
    expect(session.getConfirmedDoc()?.code).toBe(accepted[1]);
    expect(session.getOptimisticDoc()?.code).toBe(accepted[1]);
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("keeps both edits when one splice object is reused inside an explicit batch", async () => {
  const { session, server, accepted, onConflict, dispose } = await openScript("a\nb\n");
  try {
    const op = insert(2, "b\n");
    session.applyBatch([op, op]);
    await session.flush();
    expect(accepted).toEqual(["a\nb\nb\n"]);
    expect(server.getOptimisticDoc().code).toBe("a\nb\nb\n");
    expect(session.getOptimisticDoc()?.code).toBe("a\nb\nb\n");
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("retries an explicit batch after a transient failure without duplicating the rebased splices", async () => {
  const { session, server, accepted, onConflict, dispose } = await openScript("prefix\na\n", true);
  try {
    session.applyBatch([insert(2, "b\n"), insert(4, "c\n")]);
    await session.flush();
    expect(accepted).toEqual(["prefix\na\nb\nc\n"]);
    expect(server.getOptimisticDoc().code).toBe("prefix\na\nb\nc\n");
    expect(session.getConfirmedDoc()?.code).toBe("prefix\na\nb\nc\n");
    expect(session.getOptimisticDoc()?.code).toBe("prefix\na\nb\nc\n");
    expect(onConflict).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});
