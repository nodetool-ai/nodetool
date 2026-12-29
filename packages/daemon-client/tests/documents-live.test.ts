import { afterEach, describe, expect, it } from "vitest";
import {
  ClientErrorCode,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  parseChangeEvent
} from "../src/index.js";
import { startFakeDaemon, type FakeDaemon, type FakeRequest } from "./fake-daemon.js";

const IDENTITY = { kind: "trusted", name: "test-documents-live" } as const;

let activeDaemons: FakeDaemon[] = [];

afterEach(async () => {
  const list = activeDaemons;
  activeDaemons = [];
  await Promise.all(list.map((d) => d.close()));
});

describe("daemon-client documents.live.v1 wire decoding", () => {
  it("decodes revision.rev, baseRev, mutationId, deltaJson, history, deltaOmitted, and ui_hint", () => {
    const parsed = parseChangeEvent({
      kind: "workflow",
      id: "wf_1",
      projectId: "proj_1",
      change: "updated",
      revision: {
        updatedAt: "2026-12-26T10:00:00.000Z",
        schemaVersion: 2,
        rev: 7
      },
      writerInstance: "tab-a",
      ownerId: "1",
      baseRev: 6,
      mutationId: "a".repeat(32),
      deltaJson: JSON.stringify({ kind: "workflow", nodes: { removed: [], upserted: [] } }),
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Add node",
        redoLabel: "",
        undoDepth: 3,
        redoDepth: 0
      },
      deltaOmitted: false
    });

    expect(parsed.revision).toEqual({
      updatedAt: "2026-12-26T10:00:00.000Z",
      schemaVersion: 2,
      rev: 7
    });
    expect(parsed.baseRev).toBe(6);
    expect(parsed.mutationId).toBe("a".repeat(32));
    expect(parsed.deltaJson).toBe(
      JSON.stringify({ kind: "workflow", nodes: { removed: [], upserted: [] } })
    );
    expect(parsed.history).toMatchObject({ canUndo: true, undoDepth: 3 });
    expect(parsed.deltaOmitted).toBe(false);

    const uiHintEvent = parseChangeEvent({
      kind: "workflow",
      id: "wf_1",
      projectId: "proj_1",
      change: "ui_hint",
      revision: null,
      writerInstance: "mcp-agent",
      ownerId: "1",
      uiHint: {
        hintType: "focus_nodes",
        payload: { nodeIds: ["n1", "n2"] }
      }
    });
    expect(uiHintEvent.change).toBe("ui_hint");
    expect(uiHintEvent.uiHint).toEqual({
      hintType: "focus_nodes",
      payload: { nodeIds: ["n1", "n2"] }
    });
  });

  it("rejects malformed deltaOmitted, baseRev, and uiHint shapes", () => {
    expect(() =>
      parseChangeEvent({
        kind: "workflow",
        id: "wf_1",
        change: "updated",
        deltaOmitted: "yes"
      })
    ).toThrow(/deltaOmitted/);

    expect(() =>
      parseChangeEvent({
        kind: "workflow",
        id: "wf_1",
        change: "updated",
        baseRev: 1.5
      })
    ).toThrow(/baseRev/);

    expect(() =>
      parseChangeEvent({
        kind: "workflow",
        id: "wf_1",
        change: "ui_hint",
        uiHint: { hintType: "focus_nodes" }
      })
    ).toThrow(/payload: missing/);

    expect(() =>
      parseChangeEvent({
        kind: "workflow",
        id: "wf_1",
        change: "ui_hint",
        uiHint: { hintType: "focus_nodes", payload: "bad" }
      })
    ).toThrow(/event\.uiHint\.payload/);
  });
});

describe("DaemonClient.documents (documents.live.v1)", () => {
  it("exposes documents.live.v1 capability constant and dispatches all 9 RPC methods", async () => {
    expect(DaemonCapability.documentsLive).toBe("documents.live.v1");

    const seen: FakeRequest[] = [];
    const daemon = await startFakeDaemon({
      capabilities: [
        DaemonCapability.documentsLive,
        DaemonCapability.changes,
        DaemonCapability.rowsRead,
        DaemonCapability.storeGeneric
      ],
      onRequest(request, connection) {
        seen.push(request);
        const history = {
          canUndo: true,
          canRedo: false,
          undoLabel: "Edit",
          redoLabel: "",
          undoDepth: 1,
          redoDepth: 0
        };
        if (request.method === "documents.getSnapshot") {
          connection.respond(request.id, {
            kind: request.params.kind,
            id: request.params.id,
            projectId: "personal:1",
            document: { nodes: [], edges: [] },
            revision: 4,
            updatedAt: "2026-12-26T10:00:00.000Z",
            schemaVersion: 1,
            history
          });
          return;
        }
        if (request.method === "documents.getDeltasSince") {
          const payload = new TextEncoder().encode(
            JSON.stringify({
              kind: request.params.kind,
              id: request.params.id,
              currentRevision: 5,
              updatedAt: "2026-12-26T10:00:01.000Z",
              fullReloadRequired: false,
              deltas: [],
              history
            })
          );
          connection.respond(request.id, null, payload);
          return;
        }
        if (request.method === "documents.checkpoint") {
          connection.respond(request.id, {
            kind: request.params.kind,
            id: request.params.id,
            revision: 5,
            updatedAt: "2026-12-26T10:00:02.000Z",
            fileHash: "abc123",
            versionId: "v".repeat(32)
          });
          return;
        }
        if (request.method === "documents.uiHint") {
          connection.respond(request.id, { ok: true });
          return;
        }
        connection.respond(request.id, {
          kind: request.params.kind,
          id: request.params.id,
          baseRevision: request.params.expectedRevision,
          revision: (request.params.expectedRevision as number) + 1,
          updatedAt: "2026-12-26T10:00:03.000Z",
          history,
          replayed: false
        });
      }
    });
    activeDaemons.push(daemon);

    const client = await DaemonClient.connect({
      dataDir: daemon.dataDir,
      identity: IDENTITY,
      start: false
    });
    try {
      const snap = await client.documents.getSnapshot({ kind: "workflow", id: "wf_1" });
      expect(snap.revision).toBe(4);

      const deltas = await client.documents.getDeltasSince({
        kind: "workflow",
        id: "wf_1",
        fromRevision: 4
      });
      expect(deltas.currentRevision).toBe(5);

      const opOutcome = await client.documents.applyOp({
        kind: "workflow",
        id: "wf_1",
        op: { op: "renameNode", id: "n1", title: "Next" },
        expectedRevision: 5,
        mutationId: "1".repeat(32),
        idSeed: "1".repeat(32),
        editingInstance: "tab-1"
      });
      expect(opOutcome.revision).toBe(6);

      const batchOutcome = await client.documents.applyBatch({
        kind: "workflow",
        id: "wf_1",
        ops: [{ op: "renameNode", id: "n1", title: "Batch" }],
        expectedRevision: 6,
        mutationId: "2".repeat(32)
      });
      expect(batchOutcome.revision).toBe(7);

      const patchBytes = new Uint8Array([1, 2, 3, 4]);
      const patchOutcome = await client.documents.commitPatch({
        kind: "text-document",
        id: "doc_1",
        expectedRevision: 0,
        mutationId: "3".repeat(32),
        payloadFormat: "patch",
        forwardPayload: "+hi",
        inversePayload: "-hi",
        fileBytes: patchBytes
      });
      expect(patchOutcome.revision).toBe(1);
      const patchReq = seen.find((r) => r.method === "documents.commitPatch");
      expect(Array.from(patchReq?.payload ?? [])).toEqual([1, 2, 3, 4]);

      const undoOutcome = await client.documents.undo({
        kind: "workflow",
        id: "wf_1",
        expectedRevision: 7,
        mutationId: "4".repeat(32),
        targetSeq: 2
      });
      expect(undoOutcome.revision).toBe(8);

      const redoOutcome = await client.documents.redo({
        kind: "workflow",
        id: "wf_1",
        expectedRevision: 8,
        mutationId: "5".repeat(32),
        targetSeq: 2
      });
      expect(redoOutcome.revision).toBe(9);

      const oraBytes = new Uint8Array([9, 8, 7]);
      const ckpt = await client.documents.checkpoint({
        kind: "image_document",
        id: "sk_1",
        saveType: "checkpoint",
        materializedFileBytes: oraBytes,
        materializedFileHash: "hash123"
      });
      expect(ckpt.versionId).toBe("v".repeat(32));
      const ckptReq = seen.find((r) => r.method === "documents.checkpoint");
      expect(Array.from(ckptReq?.payload ?? [])).toEqual([9, 8, 7]);

      await client.documents.uiHint({
        kind: "workflow",
        id: "wf_1",
        hintType: "focus_nodes",
        payload: { nodeIds: ["n1"] }
      });

      expect(seen.map((r) => r.method)).toEqual([
        "documents.getSnapshot",
        "documents.getDeltasSince",
        "documents.applyOp",
        "documents.applyBatch",
        "documents.commitPatch",
        "documents.undo",
        "documents.redo",
        "documents.checkpoint",
        "documents.uiHint"
      ]);
    } finally {
      await client.close();
    }
  });

  it("refuses documents.* calls locally with missing_capability when daemon lacks documents.live.v1", async () => {
    const daemon = await startFakeDaemon({
      capabilities: [DaemonCapability.rowsRead, DaemonCapability.changes]
    });
    activeDaemons.push(daemon);

    const client = await DaemonClient.connect({
      dataDir: daemon.dataDir,
      identity: IDENTITY,
      start: false
    });
    try {
      await expect(
        client.documents.getSnapshot({ kind: "workflow", id: "wf_1" })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DaemonError &&
          err.code === ClientErrorCode.missingCapability
      );
      expect(daemon.frames()).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it("ASTRA-DOC-BE-46: rejects >1 MiB document request headers synchronously with too_large", async () => {
    const daemon = await startFakeDaemon({
      capabilities: [DaemonCapability.documentsLive, DaemonCapability.rowsRead, DaemonCapability.changes]
    });
    activeDaemons.push(daemon);

    const client = await DaemonClient.connect({
      dataDir: daemon.dataDir,
      identity: IDENTITY,
      start: false
    });
    try {
      const largeText = "a".repeat(1024 * 1024);
      await expect(
        client.documents.applyOp({
          kind: "text-document",
          id: "doc_large",
          op: { op: "replaceText", text: largeText },
          expectedRevision: 0,
          mutationId: "9".repeat(32)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DaemonError && err.code === ClientErrorCode.tooLarge
      );
      expect(daemon.frames()).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
});
