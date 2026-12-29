import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  closeDb,
  documentUndoEntries,
  getPortableDb,
  imageDocuments,
  imageDocumentVersions,
  initMigratedDb
} from "@nodetool-ai/models";
import {
  createNativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluator
} from "../src/lib/document-core-evaluator.js";
import {
  applyJsonPatch,
  applyUnifiedDiff,
  composePatchTransitionPayloads,
  createStageAPatchReducers,
  createUnifiedDiff,
  diffJsonPatch,
  isSupportedPatchFormat,
  normalizeSketchPatchPayloads
} from "../src/lib/document-patch-reducers.js";
import {
  createInMemoryUndoBlobStore,
  gcUnreferencedUndoBlobs,
  pinUndoBlobHashes,
  readUndoBlob,
  sha256HexOfBytes,
  withUndoBlobProjectLock,
  writeUndoBlob
} from "../src/lib/document-undo-blobs.js";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const ONE_PIXEL_PNG_DATA_URL = `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`;
const ONE_PIXEL_PNG_BYTES = new Uint8Array(
  Buffer.from(ONE_PIXEL_PNG_BASE64, "base64")
);
const ONE_PIXEL_PNG_SHA = sha256HexOfBytes(ONE_PIXEL_PNG_BYTES);

function hexId(seed: number): string {
  return seed.toString(16).padStart(32, "0");
}

function makeEvaluator(
  extra: Parameters<typeof createNativeDocumentCoreEvaluator>[0] = {}
): NativeDocumentCoreEvaluator {
  return createNativeDocumentCoreEvaluator({ forceWasm: true, ...extra });
}

describe("document-patch-reducers / document-core-evaluator / document-undo-blobs fixes", () => {
  describe("BE-7: model3d missing scene rejection", () => {
    it("rejects applyOp, applyBatch, and delta undo on model3d envelopes without a hydrated scene", async () => {
      const evaluator = makeEvaluator();
      const bareGlbEnvelope = {
        id: hexId(101),
        name: "hero.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/hero.glb",
        content_hash: sha256HexOfBytes(new Uint8Array([1, 2, 3]))
      };

      const opRes = await evaluator.applyOp({
        kind: "model3d",
        document: bareGlbEnvelope,
        op: { op: "add_object", kind: "box", name: "Crate", position: [0, 0, 0] },
        idSeed: hexId(102)
      });
      expect(opRes.ok).toBe(false);
      if (!opRes.ok) {
        expect(opRes.errorCode).toBe("validation");
        expect(opRes.details?.code).toBe("model3d_codec_unavailable");
        expect(opRes.message).toMatch(/hydrated scene|GLB codec/i);
      }

      const batchRes = await evaluator.applyBatch({
        kind: "model3d",
        document: bareGlbEnvelope,
        ops: [{ op: "add_object", kind: "box", name: "Crate", position: [0, 0, 0] }],
        idSeed: hexId(103)
      });
      expect(batchRes.ok).toBe(false);
      if (!batchRes.ok) {
        expect(batchRes.details?.code).toBe("model3d_codec_unavailable");
      }

      const deltaRes = await evaluator.applyUndoPayload({
        kind: "model3d",
        document: bareGlbEnvelope,
        payloadFormat: "delta",
        payload: JSON.stringify({ kind: "model3d", selectedTarget: null })
      });
      expect(deltaRes.ok).toBe(false);
      if (!deltaRes.ok) {
        expect(deltaRes.details?.code).toBe("model3d_codec_unavailable");
      }
    });

    it("still allows model3d ops with a hydrated scene and snapshot_ref swaps without scene", async () => {
      const store = createInMemoryUndoBlobStore();
      const evaluator = makeEvaluator({
        resolveUndoBlobStore: () => store
      });
      const hydrated = {
        id: hexId(104),
        content_type: "model/gltf-binary",
        workspace_path: "Models/hero.glb",
        scene: { version: 1, objects: [], selectedTarget: null }
      };

      const opRes = await evaluator.applyOp({
        kind: "model3d",
        document: hydrated,
        op: { op: "add_object", kind: "box", name: "Crate", position: [1, 2, 3] },
        idSeed: hexId(105)
      });
      expect(opRes.ok).toBe(true);
      if (opRes.ok) {
        expect(opRes.changed).toBe(true);
        const doc = opRes.nextDocument as { scene: { objects: unknown[] } };
        expect(doc.scene.objects).toHaveLength(1);
      }

      const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4]);
      const sha = await writeUndoBlob(glbBytes, store);
      const swapRes = await evaluator.applyUndoPayload({
        kind: "model3d",
        document: {
          content_type: "model/gltf-binary",
          workspace_path: "Models/hero.glb"
        },
        payloadFormat: "snapshot_ref",
        payload: JSON.stringify({ sha256: sha })
      });
      expect(swapRes.ok).toBe(true);
      if (swapRes.ok) {
        expect(swapRes.fileBytes).toEqual(glbBytes);
      }
    });
  });

  describe("BE-8: strict patch format restrictions and forward/inverse verification", () => {
    it("restricts supported patch formats by kind", () => {
      expect(isSupportedPatchFormat("workflow", "patch")).toBe(false);
      expect(isSupportedPatchFormat("script", "patch")).toBe(false);
      expect(isSupportedPatchFormat("storyboard", "patch")).toBe(false);
      expect(isSupportedPatchFormat("timeline", "patch")).toBe(false);
      expect(isSupportedPatchFormat("application", "patch")).toBe(true);
      expect(isSupportedPatchFormat("application", "snapshot_ref")).toBe(false);
      expect(isSupportedPatchFormat("jsscript", "snapshot_ref")).toBe(false);
      expect(isSupportedPatchFormat("text-document", "snapshot_ref")).toBe(false);
      expect(isSupportedPatchFormat("image_document", "snapshot_ref")).toBe(true);
      expect(isSupportedPatchFormat("game", "snapshot_ref")).toBe(true);
      expect(isSupportedPatchFormat("model3d", "snapshot_ref")).toBe(true);
    });

    it("applies forwardPayload without nextDocumentJson and rejects mismatched snapshots or broken inverses", async () => {
      const reducers = createStageAPatchReducers();
      const appReducer = reducers.get("application")!;
      const doc = {
        schemaVersion: 1,
        ui: { root: { props: {} }, content: [], zones: {} },
        operations: [],
        resources: [],
        variables: []
      };

      // Valid patch WITHOUT nextDocumentJson -> applies forwardPayload!
      const valid = await appReducer.validatePatch!({
        document: doc,
        request: {
          userId: hexId(1),
          kind: "application",
          id: hexId(2),
          expectedRevision: 0,
          mutationId: hexId(3),
          payloadFormat: "patch",
          forwardPayload: JSON.stringify([
            { op: "add", path: "/ui/root/props/title", value: "Hello" }
          ]),
          inversePayload: JSON.stringify([
            { op: "remove", path: "/ui/root/props/title" }
          ])
        }
      });
      expect(valid.ok).toBe(true);
      if (valid.ok) {
        const next = valid.nextDocument as {
          ui: { root: { props: { title?: string } } };
        };
        expect(next.ui.root.props.title).toBe("Hello");
      }

      // Mismatched nextDocumentJson -> rejected!
      const mismatch = await appReducer.validatePatch!({
        document: doc,
        request: {
          userId: hexId(1),
          kind: "application",
          id: hexId(2),
          expectedRevision: 0,
          mutationId: hexId(4),
          payloadFormat: "patch",
          forwardPayload: JSON.stringify([
            { op: "add", path: "/ui/root/props/title", value: "Hello" }
          ]),
          inversePayload: JSON.stringify([
            { op: "remove", path: "/ui/root/props/title" }
          ]),
          nextDocumentJson: JSON.stringify(doc)
        }
      });
      expect(mismatch.ok).toBe(false);

      // Broken inverse (removes nonexistent property) -> rejected!
      const badInverse = await appReducer.validatePatch!({
        document: doc,
        request: {
          userId: hexId(1),
          kind: "application",
          id: hexId(2),
          expectedRevision: 0,
          mutationId: hexId(5),
          payloadFormat: "patch",
          forwardPayload: JSON.stringify([
            { op: "add", path: "/ui/root/props/title", value: "Hello" }
          ]),
          inversePayload: JSON.stringify([
            { op: "remove", path: "/ui/root/props/missing" }
          ])
        }
      });
      expect(badInverse.ok).toBe(false);

      // Unsupported snapshot_ref on application -> rejected in evaluator too!
      const evaluator = makeEvaluator();
      const badFmt = await evaluator.applyUndoPayload({
        kind: "application",
        document: doc,
        payloadFormat: "snapshot_ref",
        payload: JSON.stringify({ sha256: ONE_PIXEL_PNG_SHA })
      });
      expect(badFmt.ok).toBe(false);
    });

    it("enforces forward+inverse verification for text-document patches including trailing spaces", async () => {
      const reducers = createStageAPatchReducers();
      const textReducer = reducers.get("text-document")!;
      const doc = { text: "alpha\nbeta  \n", content: "alpha\nbeta  \n" };
      const nextText = "alpha\ngamma  \n";
      const fwd = createUnifiedDiff(doc.text, nextText);
      const inv = createUnifiedDiff(nextText, doc.text);

      const ok = await textReducer.validatePatch!({
        document: doc,
        request: {
          userId: hexId(1),
          kind: "text-document",
          id: hexId(10),
          expectedRevision: 0,
          mutationId: hexId(11),
          payloadFormat: "patch",
          forwardPayload: JSON.stringify({ format: "unified_diff", diff: fwd }),
          inversePayload: JSON.stringify({ format: "unified_diff", diff: inv })
        }
      });
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect((ok.nextDocument as { text: string }).text).toBe(nextText);
      }

      const mismatchBytes = await textReducer.validatePatch!({
        document: doc,
        request: {
          userId: hexId(1),
          kind: "text-document",
          id: hexId(10),
          expectedRevision: 0,
          mutationId: hexId(12),
          payloadFormat: "patch",
          forwardPayload: JSON.stringify({ format: "unified_diff", diff: fwd }),
          inversePayload: JSON.stringify({ format: "unified_diff", diff: inv }),
          fileBytes: utf8Encoder.encode("wrong text\n")
        }
      });
      expect(mismatchBytes.ok).toBe(false);
    });

    it("rejects RFC 6902 remove on nonexistent property", () => {
      expect(() =>
        applyJsonPatch({ a: 1 }, [{ op: "remove", path: "/nonexistent" }])
      ).toThrow();
    });
  });

  describe("BE-9: verified delta or deltaOmitted on patch undo/redo", () => {
    it("emits a complete applicable delta for application patch undo", async () => {
      const evaluator = makeEvaluator();
      const beforeUndo = {
        schemaVersion: 1,
        ui: { root: { props: { title: "Hello" } }, content: [], zones: {} },
        operations: [],
        resources: [],
        variables: []
      };

      const res = await evaluator.applyUndoPayload({
        kind: "application",
        document: beforeUndo,
        payloadFormat: "patch",
        payload: JSON.stringify([
          { op: "remove", path: "/ui/root/props/title" }
        ])
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const afterUndo = res.nextDocument as {
        ui: { root: { props: Record<string, unknown> } };
      };
      expect(afterUndo.ui.root.props["title"]).toBeUndefined();

      if (res.deltaOmitted) {
        expect(res.delta).toBeUndefined();
      } else {
        expect(res.delta).toBeDefined();
        expect(res.delta?.kind).toBe("application");
        // Verify replaying the emitted delta reproduces `afterUndo`!
        const replay = await evaluator.applyUndoPayload({
          kind: "application",
          document: beforeUndo,
          payloadFormat: "delta",
          payload: JSON.stringify(res.delta)
        });
        expect(replay.ok).toBe(true);
        if (replay.ok) {
          expect(replay.nextDocument).toEqual(afterUndo);
        }
      }
    });

    it("sets deltaOmitted: true for image_document and game snapshot_ref restores", async () => {
      const store = createInMemoryUndoBlobStore();
      const sketchSnap = {
        sketch: { version: 1, layers: [{ id: "l1", name: "Layer 1" }] }
      };
      const sha = await writeUndoBlob(
        utf8Encoder.encode(JSON.stringify(sketchSnap)),
        store
      );
      const evaluator = makeEvaluator({
        resolveUndoBlobStore: () => store
      });

      const res = await evaluator.applyUndoPayload({
        kind: "image_document",
        document: { sketch: { version: 1, layers: [] } },
        payloadFormat: "snapshot_ref",
        payload: JSON.stringify({ sha256: sha })
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.deltaOmitted).toBe(true);
        expect(res.delta).toBeUndefined();
        expect(res.nextDocument).toEqual(sketchSnap);
      }

      const gameSnap = { scenes: [{ id: "s1", entities: [] }] };
      const gameSha = await writeUndoBlob(
        utf8Encoder.encode(JSON.stringify(gameSnap)),
        store
      );
      const gameRes = await evaluator.applyUndoPayload({
        kind: "game",
        document: { scenes: [] },
        payloadFormat: "snapshot_ref",
        payload: JSON.stringify({ sha256: gameSha })
      });
      expect(gameRes.ok).toBe(true);
      if (gameRes.ok) {
        expect(gameRes.deltaOmitted).toBe(true);
        expect(gameRes.delta).toBeUndefined();
        expect(gameRes.nextDocument).toEqual(gameSnap);
      }
    });
  });

  describe("BE-10: reversible inverse composition for coalescing", () => {
    it("composes workflow name + description inverses in reverse order so one undo restores both", async () => {
      const evaluator = makeEvaluator();
      const s0 = {
        id: hexId(500),
        name: "Original Name",
        description: "Original Description",
        nodes: [],
        edges: [],
        links: []
      };

      const t1 = await evaluator.applyOp({
        kind: "workflow",
        document: s0,
        op: { op: "setWorkflowMeta", name: "New Name" },
        idSeed: hexId(501)
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;

      const t2 = await evaluator.applyOp({
        kind: "workflow",
        document: t1.nextDocument,
        op: { op: "setWorkflowMeta", description: "New Description" },
        idSeed: hexId(502)
      });
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;

      const composed = evaluator.composeTransitionPayloads({
        kind: "workflow",
        earlierPayloadFormat: t1.payloadFormat,
        nextPayloadFormat: t2.payloadFormat,
        earlierForwardPayload: t1.forwardPayload,
        earlierInversePayload: t1.inversePayload,
        nextForwardPayload: t2.forwardPayload,
        nextInversePayload: t2.inversePayload,
        beforeDocument: s0,
        afterDocument: t2.nextDocument
      });
      expect(composed).not.toBeNull();
      if (!composed) return;

      const undone = await evaluator.applyUndoPayload({
        kind: "workflow",
        document: t2.nextDocument,
        payloadFormat: composed.payloadFormat,
        payload: composed.inversePayload
      });
      expect(undone.ok).toBe(true);
      if (undone.ok) {
        const doc = undone.nextDocument as {
          name?: string;
          description?: string;
        };
        expect(doc.name).toBe("Original Name");
        expect(doc.description).toBe("Original Description");
      }
    });

    it("composes JSON patches reversibly and refuses uncomposable unified diffs without snapshots", () => {
      const s0 = { a: 1, b: 2 };
      const s1 = { a: 10, b: 2 };
      const s2 = { a: 10, b: 20, c: 30 };

      const composed = composePatchTransitionPayloads({
        kind: "application",
        earlierPayloadFormat: "patch",
        nextPayloadFormat: "patch",
        earlierForwardPayload: JSON.stringify(diffJsonPatch(s0, s1)),
        earlierInversePayload: JSON.stringify(diffJsonPatch(s1, s0)),
        nextForwardPayload: JSON.stringify(diffJsonPatch(s1, s2)),
        nextInversePayload: JSON.stringify(diffJsonPatch(s2, s1))
      });
      expect(composed).not.toBeNull();
      if (!composed) return;

      expect(
        applyJsonPatch(s0, JSON.parse(composed.forwardPayload))
      ).toEqual(s2);
      expect(
        applyJsonPatch(s2, JSON.parse(composed.inversePayload))
      ).toEqual(s0);

      // Text-document unified diff without snapshots -> null (refuse coalescing)
      const refusedText = composePatchTransitionPayloads({
        kind: "text-document",
        earlierPayloadFormat: "patch",
        nextPayloadFormat: "patch",
        earlierForwardPayload: JSON.stringify({
          format: "unified_diff",
          diff: createUnifiedDiff("a", "b")
        }),
        earlierInversePayload: JSON.stringify({
          format: "unified_diff",
          diff: createUnifiedDiff("b", "a")
        }),
        nextForwardPayload: JSON.stringify({
          format: "unified_diff",
          diff: createUnifiedDiff("b", "c")
        }),
        nextInversePayload: JSON.stringify({
          format: "unified_diff",
          diff: createUnifiedDiff("c", "b")
        })
      });
      expect(refusedText).toBeNull();

      // Mismatched formats -> null
      const refusedMismatch = composePatchTransitionPayloads({
        kind: "image_document",
        earlierPayloadFormat: "patch",
        nextPayloadFormat: "snapshot_ref",
        earlierForwardPayload: "[]",
        earlierInversePayload: "[]",
        nextForwardPayload: JSON.stringify({ sha256: ONE_PIXEL_PNG_SHA }),
        nextInversePayload: JSON.stringify({ sha256: ONE_PIXEL_PNG_SHA })
      });
      expect(refusedMismatch).toBeNull();
    });

    it("refuses timeline delta composition when both sides insert into the same collection", () => {
      const evaluator = makeEvaluator();
      const refused = evaluator.composeInversePayload({
        kind: "timeline",
        payloadFormat: "delta",
        earlierInversePayload: JSON.stringify({
          kind: "timeline",
          inserted: [{ index: 0, clip: { id: "c1" } }]
        }),
        nextInversePayload: JSON.stringify({
          kind: "timeline",
          inserted: [{ index: 0, clip: { id: "c2" } }]
        })
      });
      expect(refused).toBeNull();
    });
  });

  describe("BE-12: unified diff whitespace and final-newline round-trips", () => {
    it("preserves trailing spaces, empty context lines, and final-newline transitions", () => {
      const cases: Array<[string, string]> = [
        ["hello\n", "hello  \n"],
        ["hello  \n", "hello\n"],
        ["hello  ", "hello"],
        ["a\n\nb\n", "a\n\nc\n"],
        ["a\nb", "a\nb\n"],
        ["a\nb\n", "a\nb"],
        ["a\nb\n", "a"],
        ["a\nb", "a\n"],
        ["a", "a\nb\n"],
        ["a\n", "a\nb"],
        ["", "a"],
        ["a", ""],
        ["", "\n"],
        ["\n", ""],
        ["line1\r\nline2  \r\n", "line1\r\nline2\r\n"],
        ["trail   ", "trail\t  \n"]
      ];
      for (const [prev, next] of cases) {
        const fwd = createUnifiedDiff(prev, next);
        const inv = createUnifiedDiff(next, prev);
        expect(applyUnifiedDiff(prev, fwd)).toBe(next);
        expect(applyUnifiedDiff(next, inv)).toBe(prev);
      }
    });

    it("passes 256 deterministic randomized forward+inverse round-trips", () => {
      const alphabet = [
        "a",
        "b ",
        "c  ",
        "\t",
        "",
        "foo\r",
        "bar   \t"
      ];
      let state = 0x12345678;
      const rand = (max: number): number => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state % max;
      };
      const buildText = (): string => {
        const count = rand(6);
        const lines: string[] = [];
        for (let i = 0; i < count; i += 1) {
          lines.push(alphabet[rand(alphabet.length)]!);
        }
        if (lines.length === 0) return "";
        return rand(2) === 0 ? `${lines.join("\n")}\n` : lines.join("\n");
      };

      for (let i = 0; i < 256; i += 1) {
        const prev = buildText();
        const next = buildText();
        const fwd = createUnifiedDiff(prev, next);
        const inv = createUnifiedDiff(next, prev);
        expect(applyUnifiedDiff(prev, fwd)).toBe(next);
        expect(applyUnifiedDiff(next, inv)).toBe(prev);
      }
    });
  });

  describe("BE-13 & BE-14: GC roots, transitive refs, project lock, pins, and revalidation", () => {
    let tempDir = "";
    const USER_ID = hexId(900);
    const PROJECT_ID = hexId(901);

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), "nt-patch-eval-fixes-"));
      await initMigratedDb(join(tempDir, "test.db"));
    });

    afterEach(async () => {
      await closeDb();
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("keeps blobs referenced by imageDocumentVersions, deletedDocuments, and transitive snapshot blobs", async () => {
      const db = getPortableDb();
      const store = createInMemoryUndoBlobStore();

      const versionBlobSha = await writeUndoBlob(
        utf8Encoder.encode("version-layer"),
        store
      );
      const deletedDirectSha = await writeUndoBlob(
        utf8Encoder.encode("deleted-direct-layer"),
        store
      );
      const transitiveLeafSha = await writeUndoBlob(
        utf8Encoder.encode("transitive-leaf-layer"),
        store
      );
      const deletedSnapshotSha = await writeUndoBlob(
        utf8Encoder.encode(
          JSON.stringify({
            sketch: {
              layers: [{ id: "l1", data: `ntlayer:${transitiveLeafSha}` }]
            }
          })
        ),
        store
      );
      const orphanSha = await writeUndoBlob(
        utf8Encoder.encode("orphan-blob"),
        store
      );

      // Sketch exists with NO layers currently referencing any blob.
      const sketchId = hexId(910);
      await db.insert(imageDocuments).values({
        id: sketchId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Sketch",
        document: JSON.stringify({ sketch: { layers: [] } }),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      });

      // Retained image_document_versions references versionBlobSha.
      await db.insert(imageDocumentVersions).values({
        id: hexId(911),
        image_document_id: sketchId,
        user_id: USER_ID,
        version: 1,
        save_type: "manual",
        document: JSON.stringify({
          sketch: {
            layers: [{ id: "l1", data: `ntlayer:${versionBlobSha}` }]
          }
        }),
        created_at: new Date().toISOString()
      });

      // Restorable deleted document references deletedDirectSha (inside nested JSON string)
      // and deletedSnapshotSha (which transitively references transitiveLeafSha).
      await db.run(sql`
        INSERT INTO nodetool_deleted_documents
          (id, kind, document_id, user_id, project_id, name, payload, deleted_at, purge_at)
        VALUES (
          ${hexId(912)},
          'image_document',
          ${hexId(913)},
          ${USER_ID},
          ${PROJECT_ID},
          'Deleted Sketch',
          ${JSON.stringify({
            row: {
              document: JSON.stringify({
                layers: [{ id: "l2", data: `ntlayer:${deletedDirectSha}` }]
              })
            },
            dependents: {
              snapshotRef: { sha256: deletedSnapshotSha }
            }
          })},
          ${new Date().toISOString()},
          ${new Date(Date.now() + 86_400_000).toISOString()}
        )
      `);

      const gc = await gcUnreferencedUndoBlobs(USER_ID, PROJECT_ID, { store });
      expect(gc.deleted).toEqual([orphanSha]);
      expect(await readUndoBlob(versionBlobSha, store)).not.toBeNull();
      expect(await readUndoBlob(deletedDirectSha, store)).not.toBeNull();
      expect(await readUndoBlob(deletedSnapshotSha, store)).not.toBeNull();
      expect(await readUndoBlob(transitiveLeafSha, store)).not.toBeNull();
      expect(await readUndoBlob(orphanSha, store)).toBeNull();
    });

    it("serializes concurrent work with withUndoBlobProjectLock and supports re-entrancy", async () => {
      const order: string[] = [];
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const task1 = withUndoBlobProjectLock(USER_ID, PROJECT_ID, async () => {
        order.push("t1-start");
        // Re-entrant nested call must not deadlock.
        await withUndoBlobProjectLock(USER_ID, PROJECT_ID, async () => {
          order.push("t1-nested");
        });
        await firstGate;
        order.push("t1-end");
      });

      const task2 = withUndoBlobProjectLock(USER_ID, PROJECT_ID, async () => {
        order.push("t2-start");
        order.push("t2-end");
      });

      await new Promise((r) => setTimeout(r, 15));
      expect(order).toEqual(["t1-start", "t1-nested"]);
      releaseFirst();
      await Promise.all([task1, task2]);
      expect(order).toEqual([
        "t1-start",
        "t1-nested",
        "t1-end",
        "t2-start",
        "t2-end"
      ]);
    });

    it("respects active pins and isBlobPinned revalidation before deleting candidates", async () => {
      const store = createInMemoryUndoBlobStore();
      const pinnedSha = await writeUndoBlob(
        utf8Encoder.encode("in-flight-pinned"),
        store
      );
      const durablyPinnedSha = await writeUndoBlob(
        utf8Encoder.encode("durable-pinned"),
        store
      );
      const orphanSha = await writeUndoBlob(
        utf8Encoder.encode("sweep-me"),
        store
      );

      const unpin = pinUndoBlobHashes(USER_ID, PROJECT_ID, [pinnedSha]);
      try {
        const gc = await gcUnreferencedUndoBlobs(USER_ID, PROJECT_ID, {
          store,
          isBlobPinned: (sha) => sha === durablyPinnedSha
        });
        expect(gc.deleted).toEqual([orphanSha]);
        expect(await readUndoBlob(pinnedSha, store)).not.toBeNull();
        expect(await readUndoBlob(durablyPinnedSha, store)).not.toBeNull();
      } finally {
        unpin();
      }

      // Once unpinned and no longer durably pinned, GC sweeps them.
      const gc2 = await gcUnreferencedUndoBlobs(USER_ID, PROJECT_ID, { store });
      expect([...gc2.deleted].sort()).toEqual(
        [pinnedSha, durablyPinnedSha].sort()
      );
    });

    it("keeps a blob if a DB reference lands before revalidation sweep", async () => {
      const db = getPortableDb();
      const store = createInMemoryUndoBlobStore();
      const racingSha = await writeUndoBlob(
        utf8Encoder.encode("racing-blob"),
        store
      );

      let inserted = false;
      const baseList = store.listUndoBlobHashes.bind(store);
      const wrappedStore = {
        ...store,
        async listUndoBlobHashes() {
          return baseList();
        },
        async deleteUndoBlob(sha: string) {
          return store.deleteUndoBlob(sha);
        },
        async readUndoBlob(sha: string) {
          return store.readUndoBlob(sha);
        },
        async writeUndoBlob(bytes: Uint8Array) {
          return store.writeUndoBlob(bytes);
        }
      };

      const gc = await gcUnreferencedUndoBlobs(USER_ID, PROJECT_ID, {
        store: wrappedStore,
        isBlobPinned: async (sha) => {
          if (!inserted && sha === racingSha) {
            inserted = true;
            await db.insert(documentUndoEntries).values({
              id: hexId(920),
              kind: "image_document",
              document_id: hexId(921),
              user_id: USER_ID,
              actor_user_id: USER_ID,
              seq: 1,
              state: "applied",
              mutation_id: hexId(922),
              base_revision: 0,
              result_revision: 1,
              payload_format: "snapshot_ref",
              forward_payload: JSON.stringify({ sha256: racingSha }),
              inverse_payload: JSON.stringify({ sha256: racingSha }),
              payload_bytes: 128,
              created_at: new Date().toISOString()
            });
            return true;
          }
          return false;
        }
      });

      expect(gc.deleted).toEqual([]);
      expect(await readUndoBlob(racingSha, store)).not.toBeNull();
    });
  });

  describe("BE-15: applyUndoPayload uses explicit owner/project context and injected resolver", () => {
    it("restores snapshot_ref even when document JSON lacks user_id and project_id", async () => {
      const store = createInMemoryUndoBlobStore();
      const targetDoc = { sketch: { version: 1, layers: [{ id: "restored" }] } };
      const sha = await writeUndoBlob(
        utf8Encoder.encode(JSON.stringify(targetDoc)),
        store
      );
      const seenContexts: Array<{ userId?: string; projectId?: string }> = [];

      const evaluator = makeEvaluator({
        resolveUndoBlobStore: (ctx) => {
          seenContexts.push(ctx);
          return ctx.userId === "owner-1" && ctx.projectId === "proj-1"
            ? store
            : null;
        }
      });

      const res = await evaluator.applyUndoPayload({
        kind: "image_document",
        // Deliberately NO user_id / project_id inside document JSON!
        document: { sketch: { version: 1, layers: [] } },
        payloadFormat: "snapshot_ref",
        payload: JSON.stringify({ sha256: sha }),
        ownerUserId: "owner-1",
        projectId: "proj-1"
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.nextDocument).toEqual(targetDoc);
      }
      expect(seenContexts).toEqual([{ userId: "owner-1", projectId: "proj-1" }]);
    });
  });

  describe("BE-39: normalizeSketchPatchPayloads", () => {
    it("externalizes inline raster data URLs in both forward and inverse payloads", async () => {
      const store = createInMemoryUndoBlobStore();
      const fwd = JSON.stringify([
        {
          op: "add",
          path: "/sketch/layers/0",
          value: { id: "l1", type: "image", data: ONE_PIXEL_PNG_DATA_URL }
        }
      ]);
      const inv = JSON.stringify([
        {
          op: "replace",
          path: "/sketch/layers/0/data",
          value: ONE_PIXEL_PNG_DATA_URL
        }
      ]);

      const res = await normalizeSketchPatchPayloads({
        payloadFormat: "patch",
        forwardPayload: fwd,
        inversePayload: inv,
        store
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.externalizedCount).toBe(2);
        expect(res.forwardPayload).not.toContain("data:image/png;base64,");
        expect(res.inversePayload).not.toContain("data:image/png;base64,");
        expect(res.forwardPayload).toContain(`ntlayer:${ONE_PIXEL_PNG_SHA}`);
        expect(res.inversePayload).toContain(`ntlayer:${ONE_PIXEL_PNG_SHA}`);
        expect(await readUndoBlob(ONE_PIXEL_PNG_SHA, store)).toEqual(
          ONE_PIXEL_PNG_BYTES
        );
      }
    });

    it("rejects inline raster data URLs when no UndoBlobStore is provided or format is un-externalizable", async () => {
      const payload = JSON.stringify([
        { op: "add", path: "/sketch/layers/0/data", value: ONE_PIXEL_PNG_DATA_URL }
      ]);
      const noStore = await normalizeSketchPatchPayloads({
        payloadFormat: "patch",
        forwardPayload: payload,
        inversePayload: "[]",
        store: null
      });
      expect(noStore.ok).toBe(false);

      const store = createInMemoryUndoBlobStore();
      const svgPayload = JSON.stringify([
        {
          op: "add",
          path: "/sketch/layers/0/data",
          value: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
        }
      ]);
      const svgRes = await normalizeSketchPatchPayloads({
        payloadFormat: "patch",
        forwardPayload: svgPayload,
        inversePayload: "[]",
        store
      });
      expect(svgRes.ok).toBe(false);
    });
  });

  describe("BE-40: consistent changed: false on no-op transitions", () => {
    it("returns changed: false for no-op workflow op and A->B->A batch", async () => {
      const evaluator = makeEvaluator();
      const workflow = {
        id: hexId(700),
        name: "Same",
        description: "Desc",
        nodes: [],
        edges: [],
        links: []
      };
      const noop = await evaluator.applyOp({
        kind: "workflow",
        document: workflow,
        op: { op: "setWorkflowMeta", name: "Same" },
        idSeed: hexId(701)
      });
      expect(noop.ok).toBe(true);
      if (noop.ok) {
        expect(noop.changed).toBe(false);
      }

      const reducers = createStageAPatchReducers();
      const textReducer = reducers.get("text-document")!;
      const batchNoop = await textReducer.applyBatch!({
        document: { text: "hello\n", content: "hello\n" },
        ops: [
          { op: "replaceText", text: "world\n" },
          { op: "replaceText", text: "hello\n" }
        ],
        idSeed: hexId(702)
      });
      expect(batchNoop.ok).toBe(true);
      if (batchNoop.ok) {
        expect(batchNoop.changed).toBe(false);
      }
    });
  });

  describe("BE-55: transient core load failures clear cached promises", () => {
    it("clears rejected cached loader promise on retry while preserving single-flight concurrency", async () => {
      vi.resetModules();
      let attempts = 0;
      let releaseSecond!: (mod: { backend: "wasm" }) => void;

      vi.doMock("@nodetool-ai/document-cores", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("@nodetool-ai/document-cores")>();
        return {
          ...actual,
          tryLoadNapiWorkflowCore: () => null,
          loadWorkflowCore: async () => {
            attempts += 1;
            if (attempts === 1) {
              throw new Error(`transient load failure ${randomUUID()}`);
            }
            return new Promise((resolve) => {
              releaseSecond = (mod) => resolve(mod as never);
            });
          }
        };
      });

      try {
        const { createNativeDocumentCoreEvaluator: createMockedEvaluator } =
          await import("../src/lib/document-core-evaluator.js");
        const evaluator = createMockedEvaluator({ forceWasm: true });

        // First call rejects transiently.
        await expect(evaluator.getBackendKind()).rejects.toThrow(
          /transient load failure/
        );
        expect(attempts).toBe(1);

        // Concurrent retries share one single-flight load attempt and succeed.
        const p1 = evaluator.getBackendKind();
        const p2 = evaluator.getBackendKind();
        expect(attempts).toBe(2);
        releaseSecond({ backend: "wasm" });
        await expect(Promise.all([p1, p2])).resolves.toEqual(["wasm", "wasm"]);

        // Subsequent call hits the resolved cache.
        await expect(evaluator.getBackendKind()).resolves.toBe("wasm");
        expect(attempts).toBe(2);
      } finally {
        vi.doUnmock("@nodetool-ai/document-cores");
        vi.resetModules();
      }
    });
  });
});
