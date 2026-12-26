/**
 * Route contract tests for unified `documents.live.*` tRPC procedures and
 * matching `/api/documents/live/:kind/:id/*` REST endpoints (Fastify & http-api).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
  clearDocumentBackendResolver,
  DocumentConflictError,
  DocumentValidationError,
  setDocumentBackendResolver,
  type DocumentBackend
} from "@nodetool-ai/document-services/backend";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY } from "@nodetool-ai/protocol";
import { createCallerFactory } from "../src/trpc/index.js";
import { appRouter } from "../src/trpc/router.js";
import { handleApiRequest } from "../src/http-api.js";
import documentsRoutes from "../src/routes/documents.js";

const createCaller = createCallerFactory(appRouter);
const DOC_ID = "11111111111111111111111111111111";
const MUT_ID = "22222222222222222222222222222222";
const USER_ID = "user-live-1";

function makeMockBackend(): {
  backend: DocumentBackend;
  spies: Record<keyof DocumentBackend, ReturnType<typeof vi.fn>>;
} {
  const outcome = {
    kind: "workflow" as const,
    id: DOC_ID,
    baseRevision: 0,
    revision: 1,
    updatedAt: "2026-12-26T00:00:01.000Z",
    delta: { kind: "workflow" as const },
    history: {
      ...EMPTY_DOCUMENT_HISTORY_SUMMARY,
      canUndo: true,
      undoLabel: "Edit",
      undoDepth: 1,
      topUndoSeq: 1,
      topUndoMutationId: MUT_ID
    },
    replayed: false
  };
  const spies = {
    getSnapshot: vi.fn().mockResolvedValue({
      kind: "workflow",
      id: DOC_ID,
      projectId: "proj-1",
      document: { graph: { nodes: [], edges: [] } },
      revision: 0,
      updatedAt: "2026-12-26T00:00:00.000Z",
      schemaVersion: 1,
      history: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      cursor: { epoch: "ep-1", seq: 1 }
    }),
    getDeltasSince: vi.fn().mockResolvedValue({
      kind: "workflow",
      id: DOC_ID,
      currentRevision: 1,
      updatedAt: "2026-12-26T00:00:01.000Z",
      fullReloadRequired: false,
      deltas: [
        {
          baseRevision: 0,
          revision: 1,
          transitionType: "apply",
          mutationId: MUT_ID,
          actorInstance: "tab-1",
          delta: { kind: "workflow" }
        }
      ],
      history: EMPTY_DOCUMENT_HISTORY_SUMMARY
    }),
    applyOp: vi.fn().mockResolvedValue(outcome),
    applyBatch: vi.fn().mockResolvedValue(outcome),
    commitPatch: vi.fn().mockResolvedValue(outcome),
    undo: vi.fn().mockResolvedValue({ ...outcome, revision: 2, baseRevision: 1 }),
    redo: vi.fn().mockResolvedValue({ ...outcome, revision: 3, baseRevision: 2 }),
    checkpoint: vi.fn().mockResolvedValue({
      kind: "workflow",
      id: DOC_ID,
      revision: 3,
      updatedAt: "2026-12-26T00:00:03.000Z",
      fileHash: "abc123",
      versionId: "ver-1"
    }),
    emitUiHint: vi.fn().mockResolvedValue(undefined),
    saveLegacy: vi.fn()
  };
  return { backend: spies as unknown as DocumentBackend, spies };
}

describe("documents.live.* tRPC and REST routes", () => {
  let app: FastifyInstance;
  let mock: ReturnType<typeof makeMockBackend>;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    app.addHook("onRequest", async (req) => {
      req.userId = USER_ID;
    });
    await app.register(documentsRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mock = makeMockBackend();
    setDocumentBackendResolver(() => mock.backend);
  });

  afterEach(() => {
    clearDocumentBackendResolver();
  });

  it("wires all 9 documents.live.* tRPC procedures and normalizes sketch -> image_document", async () => {
    const caller = createCaller({ userId: USER_ID, authKind: "session" } as Parameters<typeof createCaller>[0]);

    const snap = await caller.documents.live.getSnapshot({ kind: "sketch", id: DOC_ID });
    expect(snap.revision).toBe(0);
    expect(mock.spies.getSnapshot).toHaveBeenCalledWith({
      userId: USER_ID,
      kind: "image_document",
      id: DOC_ID
    });

    const deltas = await caller.documents.live.getDeltasSince({
      kind: "workflow",
      id: DOC_ID,
      fromRevision: 0
    });
    expect(deltas.currentRevision).toBe(1);

    await caller.documents.live.applyOp({
      kind: "workflow",
      id: DOC_ID,
      op: { op: "renameNode", id: "n1", title: "Hello" },
      expectedRevision: 0,
      mutationId: MUT_ID
    });
    expect(mock.spies.applyOp).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        kind: "workflow",
        id: DOC_ID,
        expectedRevision: 0,
        mutationId: MUT_ID
      })
    );

    await caller.documents.live.applyBatch({
      kind: "workflow",
      id: DOC_ID,
      ops: [{ op: "renameNode", id: "n1", title: "Hello" }],
      expectedRevision: 0,
      mutationId: MUT_ID,
      label: "Agent edit"
    });
    expect(mock.spies.applyBatch).toHaveBeenCalledWith(
      expect.objectContaining({ label: "Agent edit" })
    );

    const bytes = new Uint8Array([1, 2, 3]);
    await caller.documents.live.commitPatch({
      kind: "sketch",
      id: DOC_ID,
      expectedRevision: 0,
      mutationId: MUT_ID,
      payloadFormat: "patch",
      forwardPayload: "[]",
      inversePayload: "[]",
      fileBytesBase64: Buffer.from(bytes).toString("base64")
    });
    expect(mock.spies.commitPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "image_document",
        fileBytes: bytes
      })
    );

    await caller.documents.live.undo({
      kind: "workflow",
      id: DOC_ID,
      expectedRevision: 1,
      mutationId: MUT_ID
    });
    await caller.documents.live.redo({
      kind: "workflow",
      id: DOC_ID,
      expectedRevision: 2,
      mutationId: MUT_ID
    });

    await caller.documents.live.checkpoint({
      kind: "sketch",
      id: DOC_ID,
      saveType: "checkpoint",
      materializedFileBytesBase64: Buffer.from(bytes).toString("base64")
    });
    expect(mock.spies.checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "image_document",
        materializedFileBytes: bytes
      })
    );

    const hint = await caller.documents.live.uiHint({
      kind: "workflow",
      id: DOC_ID,
      hintType: "focus_nodes",
      payload: { nodeIds: ["n1"] }
    });
    expect(hint).toEqual({ ok: true });
    expect(mock.spies.emitUiHint).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        hintType: "focus_nodes"
      })
    );
  });

  it("preserves structured conflict and validation metadata in tRPC error data", async () => {
    const caller = createCaller({ userId: USER_ID, authKind: "session" } as Parameters<typeof createCaller>[0]);
    mock.spies.applyOp.mockRejectedValueOnce(
      new DocumentConflictError("revision_conflict", "Stale revision", {
        currentRevision: 7,
        currentUpdatedAt: "2026-12-26T01:00:00.000Z"
      })
    );

    let caught: { data?: Record<string, unknown> } | undefined;
    try {
      await caller.documents.live.applyOp({
        kind: "workflow",
        id: DOC_ID,
        op: { op: "renameNode", id: "n1", title: "X" },
        expectedRevision: 2,
        mutationId: MUT_ID
      });
    } catch (error) {
      caught = error as { data?: Record<string, unknown> };
    }
    expect(caught).toBeDefined();
    expect((caught as { cause?: Record<string, unknown> }).cause).toMatchObject({
      conflictCode: "revision_conflict",
      currentRevision: 7,
      currentUpdatedAt: "2026-12-26T01:00:00.000Z"
    });

    mock.spies.applyBatch.mockRejectedValueOnce(
      new DocumentValidationError("Bad op", { failedIndex: 3 })
    );
    let batchErr: { cause?: Record<string, unknown> } | undefined;
    try {
      await caller.documents.live.applyBatch({
        kind: "workflow",
        id: DOC_ID,
        ops: [{ op: "renameNode", id: "n1", title: "X" }],
        expectedRevision: 0,
        mutationId: MUT_ID
      });
    } catch (error) {
      batchErr = error as { cause?: Record<string, unknown> };
    }
    expect(batchErr?.cause).toMatchObject({ failedIndex: 3 });
  });

  it("serves matching /api/documents/live/:kind/:id/* REST routes via Fastify and http-api", async () => {
    const snapRes = await app.inject({
      method: "GET",
      url: `/api/documents/live/sketch/${DOC_ID}/snapshot`
    });
    expect(snapRes.statusCode).toBe(200);
    expect(snapRes.json().revision).toBe(0);
    expect(mock.spies.getSnapshot).toHaveBeenCalledWith({
      userId: USER_ID,
      kind: "image_document",
      id: DOC_ID
    });

    const deltasRes = await app.inject({
      method: "GET",
      url: `/api/documents/live/workflow/${DOC_ID}/deltas?fromRevision=0`
    });
    expect(deltasRes.statusCode).toBe(200);
    expect(deltasRes.json().deltas).toHaveLength(1);

    mock.spies.applyBatch.mockRejectedValueOnce(
      new DocumentConflictError("undo_target_changed", "Stack moved", {
        currentRevision: 5,
        currentUpdatedAt: "2026-12-26T02:00:00.000Z"
      })
    );
    const conflictRes = await app.inject({
      method: "POST",
      url: `/api/documents/live/workflow/${DOC_ID}/batch`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        ops: [{ op: "renameNode", id: "n1", title: "X" }],
        expectedRevision: 0,
        mutationId: MUT_ID
      })
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json()).toMatchObject({
      conflictCode: "undo_target_changed",
      currentRevision: 5,
      currentUpdatedAt: "2026-12-26T02:00:00.000Z"
    });

    const httpApiRes = await handleApiRequest(
      new Request(`http://localhost/api/documents/live/workflow/${DOC_ID}/ui-hint`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": USER_ID },
        body: JSON.stringify({ hintType: "switch_tab", payload: { tab: "graph" } })
      })
    );
    expect(httpApiRes.status).toBe(200);
    expect(await httpApiRes.json()).toEqual({ ok: true });
    expect(mock.spies.emitUiHint).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, hintType: "switch_tab" })
    );
  });
});
