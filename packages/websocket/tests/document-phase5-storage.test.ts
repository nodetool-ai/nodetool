/**
 * Phase 5 Wave 1B storage, undo-blob store/GC, host `.sketch.ora` materializer,
 * Stage-A DI patch reducer, and Drizzle SQLite + PGlite PostgreSQL persistence
 * verification suite (D1 §3, D5 §1–2, D7 Phase 5, Testing Decisions §6).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  decodeSketchOra,
  materializeSketchOra,
  reconcileDirtySketches,
  type SketchMaterializeRow
} from "@nodetool-ai/daemon-store";
import {
  DocumentConflictError,
  DocumentValidationError
} from "@nodetool-ai/document-services/backend";
import {
  Application,
  Asset,
  ImageDocument,
  ImageDocumentVersion,
  JsScript,
  JsScriptVersion,
  Project,
  TextDocumentVersion,
  assets,
  closeDb,
  documentUndoEntries,
  games,
  getPortableDb,
  imageDocuments,
  initTestDb,
  jsScripts,
  listApplicationVersions,
  readableProjectBlob
} from "@nodetool-ai/models";
import {
  SKETCH_LAYER_BLOB_REF_PATTERN,
  SKETCH_LAYER_BLOB_REF_PREFIX
} from "@nodetool-ai/protocol";
import {
  createWorkspace,
  type Workspace
} from "@nodetool-ai/runtime";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import {
  DrizzleDocumentPersistence,
  createNativeDocumentCoreEvaluator,
  createServerWorkspaceDocumentBackend
} from "../src/lib/document-backend.js";
import {
  createCloudUndoBlobStore,
  createWorkspaceUndoBlobStore,
  externalizeSketchLayerBlobs,
  gcUnreferencedUndoBlobs,
  readUndoBlob,
  sha256HexOfBytes,
  writeUndoBlob,
  type UndoBlobStore
} from "../src/lib/document-undo-blobs.js";

const USER_ID = "phase5_user";
const PROJECT_ID = `personal:${USER_ID}`;

function hexId(n: number): string {
  return n.toString(16).padStart(32, "0");
}

// Valid 1x1 red PNG
const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);
const TINY_PNG_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString("base64")}`;

// Valid 1x1 blue PNG
const TINY_PNG_BYTES_2 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==",
    "base64"
  )
);
const TINY_PNG_DATA_URL_2 = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES_2).toString("base64")}`;

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<{
  dir: string;
  workspace: Workspace;
  blobStore: UndoBlobStore;
}> {
  const dir = await mkdtemp(join(tmpdir(), "nt-phase5-storage-"));
  tempDirs.push(dir);
  const adapter = new FileStorageAdapter(dir);
  const workspace = createWorkspace(adapter, { localDir: dir });
  const blobStore = createWorkspaceUndoBlobStore(workspace);
  return { dir, workspace, blobStore };
}

afterEach(async () => {
  await closeDb();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

interface DialectFixture {
  readonly label: string;
  readonly initDb: () => Promise<void>;
}

const DIALECTS: readonly DialectFixture[] = [
  { label: "SQLite", initDb: () => initTestDb() },
  { label: "PGlite PostgreSQL", initDb: () => initPgliteDb() }
];

async function initDialectWithProject(dialect: DialectFixture): Promise<void> {
  await dialect.initDb();
  await Project.create<Project>({
    id: PROJECT_ID,
    user_id: USER_ID,
    name: "Personal"
  });
}

for (const dialect of DIALECTS) {
  describe(`Phase 5 storage, blobs, materializer & persistence (${dialect.label})`, () => {
    it("externalizes sketch base64 layers, materializes .sketch.ora via host checkpoint, enforces expectedRevision race guard, and reconciles dirty rows", async () => {
      await initDialectWithProject(dialect);
      const { workspace, blobStore } = await makeTempWorkspace();

      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createNativeDocumentCoreEvaluator({
          resolveUndoBlobStore: () => blobStore
        }),
        resolveWorkspace: () => workspace,
        resolveUndoBlobStore: () => blobStore
      });

      const sketchId = hexId(101);
      const createdSketch = await ImageDocument.create<ImageDocument>({
        id: sketchId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Hero Sketch",
        width: 512,
        height: 512,
        background_color: "#ffffff",
        document: JSON.stringify({
          sketch: {
            version: 1,
            canvas: { width: 512, height: 512, backgroundColor: "#ffffff" },
            layers: [],
            activeLayerId: ""
          },
          layerBindings: []
        }),
        revision: 0,
        file_path: null,
        file_hash: null
      });
      const initialRev = createdSketch.revision;

      // 1. Direct helper test: externalizeSketchLayerBlobs replaces inline base64 with ntlayer:<sha256>.
      const extDirect = await externalizeSketchLayerBlobs(
        {
          sketch: {
            layers: [{ id: "l-direct", name: "Raw", type: "raster", data: TINY_PNG_DATA_URL }]
          }
        },
        blobStore
      );
      expect(extDirect.externalizedCount).toBe(1);
      const expectedSha = sha256HexOfBytes(TINY_PNG_BYTES);
      expect(extDirect.hashes).toEqual([expectedSha]);
      const storedDirect = await readUndoBlob(expectedSha, blobStore);
      expect(storedDirect).toEqual(TINY_PNG_BYTES);

      // 2. Native C++20 sketch core strictly rejects inline base64 data URLs,
      //    requiring externalized `ntlayer:<sha256>` refs so neither `image_documents.document`
      //    nor `document_undo_entries` stores inline base64 pixel payloads.
      await expect(
        backend.applyOp({
          userId: USER_ID,
          kind: "image_document",
          id: sketchId,
          expectedRevision: initialRev,
          mutationId: hexId(1000),
          label: "Reject inline base64",
          op: {
            op: "addLayer",
            layer: {
              id: "layer-bad",
              name: "Inline Base64",
              type: "raster",
              data: TINY_PNG_DATA_URL
            }
          }
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentValidationError &&
          (err.details as { code?: string } | undefined)?.code ===
            "inline_base64_rejected"
      );

      const layer1BlobRef = `${SKETCH_LAYER_BLOB_REF_PREFIX}${expectedSha}`;
      const addRes = await backend.applyOp({
        userId: USER_ID,
        kind: "image_document",
        id: sketchId,
        expectedRevision: initialRev,
        mutationId: hexId(1001),
        label: "Add raster layer",
        op: {
          op: "addLayer",
          layer: {
            id: "layer-1",
            name: "Foreground",
            type: "raster",
            visible: true,
            locked: false,
            blobRef: layer1BlobRef,
            data: layer1BlobRef
          }
        }
      });
      expect(addRes.revision).toBe(initialRev + 1);

      const db = getPortableDb();
      const [sketchRow1] = await db
        .select()
        .from(imageDocuments)
        .where(eq(imageDocuments.id, sketchId));
      expect(sketchRow1?.file_hash).toBeNull();
      expect(sketchRow1?.document).not.toContain("data:image/png;base64,");
      expect(sketchRow1?.document).toContain(`${SKETCH_LAYER_BLOB_REF_PREFIX}${expectedSha}`);

      const undoRows = await db
        .select()
        .from(documentUndoEntries)
        .where(eq(documentUndoEntries.document_id, sketchId));
      expect(undoRows).toHaveLength(1);
      expect(undoRows[0]?.forward_payload).not.toContain("data:image/png;base64,");
      expect(undoRows[0]?.inverse_payload).not.toContain("data:image/png;base64,");

      // 3. Host-side OpenRaster materialization packs `Sketches/Hero Sketch.sketch.ora`
      //    resolving `ntlayer:<sha256>` blobs and publishes via checkpoint(expectedRevision).
      const matRow1: SketchMaterializeRow = {
        id: sketchRow1!.id,
        userId: USER_ID,
        name: sketchRow1!.name,
        width: sketchRow1!.width,
        height: sketchRow1!.height,
        backgroundColor: sketchRow1!.background_color,
        workflowId: sketchRow1!.workflow_id,
        revision: sketchRow1!.revision,
        document: sketchRow1!.document,
        filePath: sketchRow1!.file_path
      };

      const materialized = await materializeSketchOra({
        row: matRow1,
        backend,
        readLayerBlob: (sha) => readUndoBlob(sha, blobStore),
        saveType: "manual",
        name: "Milestone 1"
      });
      expect(materialized.filePath).toBe("Sketches/Hero Sketch.sketch.ora");
      expect(materialized.revision).toBe(initialRev + 1);
      expect(materialized.versionId).toMatch(/^[0-9a-f]{32}$/);

      // Verify `.sketch.ora` bytes landed in Workspace and decode round-trips the PNG pixels.
      const oraBytes = await workspace.read("Sketches/Hero Sketch.sketch.ora");
      expect(oraBytes).not.toBeNull();
      const decodedJson = await decodeSketchOra(oraBytes!);
      expect(decodedJson).toContain(TINY_PNG_DATA_URL);

      // Verify `file_hash` and `image_document_versions` were updated.
      const [sketchRowAfterCp] = await db
        .select()
        .from(imageDocuments)
        .where(eq(imageDocuments.id, sketchId));
      expect(sketchRowAfterCp?.file_hash).toBe(materialized.fileHash);

      const versions = await ImageDocumentVersion.listForDocument(sketchId);
      expect(versions).toHaveLength(1);

      // 4. CARBON-WASM-DOC-R2-1 race guard: a newer live edit bumps revision
      //    and resets `file_hash = NULL`. A stale async materializeSketchOra from prior rev
      //    MUST fail with 409 revision_conflict instead of clearing `file_hash = NULL`!
      const sha2 = await writeUndoBlob(TINY_PNG_BYTES_2, blobStore);
      const layer2BlobRef = `${SKETCH_LAYER_BLOB_REF_PREFIX}${sha2}`;
      const edit2 = await backend.applyOp({
        userId: USER_ID,
        kind: "image_document",
        id: sketchId,
        expectedRevision: initialRev + 1,
        mutationId: hexId(1002),
        op: {
          op: "addLayer",
          layer: {
            id: "layer-2",
            name: "Highlight",
            type: "raster",
            blobRef: layer2BlobRef,
            data: layer2BlobRef
          }
        }
      });
      expect(edit2.revision).toBe(initialRev + 2);

      await expect(
        materializeSketchOra({
          row: matRow1, // stale revision!
          backend,
          readLayerBlob: (sha) => readUndoBlob(sha, blobStore)
        })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof DocumentConflictError &&
          err.status === 409 &&
          err.conflictCode === "revision_conflict"
      );

      // Confirm dirty marker stayed `file_hash = NULL` and no stale version row was inserted.
      const [dirtyRow] = await db
        .select()
        .from(imageDocuments)
        .where(eq(imageDocuments.id, sketchId));
      expect(dirtyRow?.file_hash).toBeNull();
      const versionsAfterConflict = await ImageDocumentVersion.listForDocument(sketchId);
      expect(versionsAfterConflict).toHaveLength(1);

      // 5. Startup dirty-row reconciliation (`file_hash IS NULL`) materializes latest rev cleanly.
      const recon = await reconcileDirtySketches({
        listDirtyRows: async () => {
          const rows = await db
            .select()
            .from(imageDocuments)
            .where(eq(imageDocuments.user_id, USER_ID));
          return rows
            .filter((r) => r.file_hash === null)
            .map((r) => ({
              id: r.id,
              userId: r.user_id,
              name: r.name,
              width: r.width,
              height: r.height,
              backgroundColor: r.background_color,
              workflowId: r.workflow_id,
              revision: r.revision,
              document: r.document,
              filePath: r.file_path
            }));
        },
        backend,
        readLayerBlobForRow: () => (sha) => readUndoBlob(sha, blobStore)
      });
      expect(recon.reconciled).toEqual([sketchId]);
      expect(recon.conflicts).toEqual([]);
      expect(recon.failed).toEqual([]);

      const [reconciledRow] = await db
        .select()
        .from(imageDocuments)
        .where(eq(imageDocuments.id, sketchId));
      expect(reconciledRow?.file_hash).not.toBeNull();

      // Undo removes layer-2; verify layer-1 remains with valid ntlayer ref.
      const undoRes = await backend.undo({
        userId: USER_ID,
        kind: "image_document",
        id: sketchId,
        expectedRevision: initialRev + 2,
        mutationId: hexId(1003)
      });
      expect(undoRes.revision).toBe(initialRev + 3);
      const snapAfterUndo = await backend.getSnapshot<{
        sketch: { layers: Array<{ id: string; blobRef?: string }> };
      }>({ userId: USER_ID, kind: "image_document", id: sketchId });
      expect(snapAfterUndo.document.sketch.layers.map((l) => l.id)).toEqual(["layer-1"]);
      expect(
        SKETCH_LAYER_BLOB_REF_PATTERN.test(
          snapAfterUndo.document.sketch.layers[0]?.blobRef ?? ""
        )
      ).toBe(true);
    });

    it("preserves prior model3d .glb bytes in undo-blob store, swaps bytes synchronously on undo/redo, and sweeps unreferenced blobs on undone-branch clear & delete", async () => {
      await initDialectWithProject(dialect);
      const { workspace, blobStore } = await makeTempWorkspace();

      const persistence = new DrizzleDocumentPersistence({
        resolveWorkspace: () => workspace,
        resolveUndoBlobStore: () => blobStore
      });
      const backend = createServerWorkspaceDocumentBackend({
        evaluator: createNativeDocumentCoreEvaluator({
          resolveUndoBlobStore: () => blobStore
        }),
        resolveWorkspace: () => workspace,
        resolveUndoBlobStore: () => blobStore
      });

      const assetId = hexId(201);
      const glbV1 = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x01]);
      const glbV2 = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x02]);
      const glbV3 = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x03]);
      const sha1 = sha256HexOfBytes(glbV1);
      const sha2 = sha256HexOfBytes(glbV2);
      const sha3 = sha256HexOfBytes(glbV3);

      await workspace.write("Models/hero.glb", glbV1, "model/gltf-binary");
      await Asset.create({
        id: assetId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "hero.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/hero.glb",
        content_hash: sha1,
        revision: 0
      });

      // Commit v2 via commitPatch (prior v1 bytes are NOT pre-written to blobStore — persistence preserves them!).
      const patch1 = await backend.commitPatch({
        userId: USER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 0,
        mutationId: hexId(2001),
        payloadFormat: "snapshot_ref",
        fileBytes: glbV2,
        forwardPayload: JSON.stringify({ sha256: sha2 }),
        inversePayload: JSON.stringify({ sha256: sha1 }),
        label: "Update mesh"
      });
      expect(patch1.revision).toBe(1);

      // Synchronous disk write check: live `.glb` is immediately v2, and v1 is preserved in `.nodetool/undo-blobs/<sha1>`.
      expect(await workspace.read("Models/hero.glb")).toEqual(glbV2);
      expect(await readUndoBlob(sha1, blobStore)).toEqual(glbV1);
      expect(await readUndoBlob(sha2, blobStore)).toEqual(glbV2);

      // Undo swaps live `.glb` back to v1 synchronously!
      const undoRes = await backend.undo({
        userId: USER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 1,
        mutationId: hexId(2002)
      });
      expect(undoRes.revision).toBe(2);
      expect(await workspace.read("Models/hero.glb")).toEqual(glbV1);

      // Redo swaps live `.glb` forward to v2 synchronously!
      const redoRes = await backend.redo({
        userId: USER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 2,
        mutationId: hexId(2003)
      });
      expect(redoRes.revision).toBe(3);
      expect(await workspace.read("Models/hero.glb")).toEqual(glbV2);

      // Undo back to v1, then apply a new branch v3 -> clears `'undone'` branch and triggers GC sweeping sha2!
      await backend.undo({
        userId: USER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 3,
        mutationId: hexId(2004)
      });
      await backend.commitPatch({
        userId: USER_ID,
        kind: "model3d",
        id: assetId,
        expectedRevision: 4,
        mutationId: hexId(2005),
        payloadFormat: "snapshot_ref",
        fileBytes: glbV3,
        forwardPayload: JSON.stringify({ sha256: sha3 }),
        inversePayload: JSON.stringify({ sha256: sha1 }),
        label: "Replace mesh branch"
      });

      expect(await workspace.read("Models/hero.glb")).toEqual(glbV3);
      expect(await readUndoBlob(sha2, blobStore)).toBeNull(); // swept by GC!
      expect(await readUndoBlob(sha1, blobStore)).toEqual(glbV1); // still referenced
      expect(await readUndoBlob(sha3, blobStore)).toEqual(glbV3); // still referenced

      // Checkpoint for model3d has no draft version table.
      const cp = await backend.checkpoint({
        userId: USER_ID,
        kind: "model3d",
        id: assetId
      });
      expect(cp.versionId).toBeUndefined();

      // Deleting document live state sweeps remaining unreferenced undo blobs.
      const gcRes = await persistence.deleteDocumentLiveState(
        "model3d",
        assetId,
        USER_ID,
        PROJECT_ID
      );
      expect(gcRes.deleted.sort()).toEqual([sha1, sha3].sort());
      expect(await blobStore.listUndoBlobHashes()).toEqual([]);
    });

    it("writes game draft.json synchronously on every applyOp / undo / redo with no draft version table", async () => {
      await initDialectWithProject(dialect);
      const { workspace } = await makeTempWorkspace();

      const backend = createServerWorkspaceDocumentBackend({
        resolveWorkspace: () => workspace
      });

      const gameId = hexId(301);
      const nowIso = new Date().toISOString();
      await workspace.write(
        "Games/Runner/draft.json",
        JSON.stringify({ scenes: [{ id: "main", name: "Main", entities: [] }] }, null, 2),
        "application/json"
      );

      await getPortableDb().insert(games).values({
        id: gameId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        workspace_id: "ws-game-1",
        name: "Runner",
        source_root: "Games/Runner",
        current_revision: "rev-0",
        draft_updated_at: nowIso,
        draft_base_revision: "rev-0",
        draft_version_id: "",
        revision: 0,
        created_at: nowIso,
        updated_at: nowIso
      });

      const opRes = await backend.applyOp({
        userId: USER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 0,
        mutationId: hexId(3001),
        label: "Add player entity",
        op: {
          op: "add_entity",
          scene_id: "main",
          entity: { id: "player", name: "Hero", transform2d: { x: 10, y: 20 } }
        }
      });
      expect(opRes.revision).toBe(1);

      // Immediate synchronous read-your-writes on `Games/Runner/draft.json`!
      const diskAfterAdd = JSON.parse((await workspace.readText("Games/Runner/draft.json"))!);
      expect(diskAfterAdd.scenes[0].entities).toHaveLength(1);
      expect(diskAfterAdd.scenes[0].entities[0].id).toBe("player");

      // Undo removes entity synchronously on disk.
      await backend.undo({
        userId: USER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 1,
        mutationId: hexId(3002)
      });
      const diskAfterUndo = JSON.parse((await workspace.readText("Games/Runner/draft.json"))!);
      expect(diskAfterUndo.scenes[0].entities).toHaveLength(0);

      // Redo restores entity synchronously on disk.
      await backend.redo({
        userId: USER_ID,
        kind: "game",
        id: gameId,
        expectedRevision: 2,
        mutationId: hexId(3003)
      });
      const diskAfterRedo = JSON.parse((await workspace.readText("Games/Runner/draft.json"))!);
      expect(diskAfterRedo.scenes[0].entities).toHaveLength(1);

      // Checkpoint omits versionId (no draft version table for game).
      const cp = await backend.checkpoint({
        userId: USER_ID,
        kind: "game",
        id: gameId
      });
      expect(cp.versionId).toBeUndefined();
    });

    it("supports text-document unified-diff undo/redo, synchronous disk write, and text_document_versions checkpoint", async () => {
      await initDialectWithProject(dialect);
      const { workspace } = await makeTempWorkspace();

      const backend = createServerWorkspaceDocumentBackend({
        resolveWorkspace: () => workspace
      });

      const docId = hexId(401);
      const initialText = "# Notes\nLine one\nLine two\n";
      await workspace.write("Notes/readme.md", initialText, "text/markdown");
      await Asset.create({
        id: docId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "readme.md",
        content_type: "text/markdown",
        workspace_path: "Notes/readme.md",
        content_hash: sha256HexOfBytes(new TextEncoder().encode(initialText)),
        revision: 0
      });

      // Apply line replacement op.
      const res1 = await backend.applyOp({
        userId: USER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 0,
        mutationId: hexId(4001),
        label: "Edit line two",
        op: {
          op: "replaceLines",
          startLine: 2,
          endLine: 3,
          lines: ["Line two updated", "Line three added"]
        }
      });
      expect(res1.revision).toBe(1);

      const expectedEdited = "# Notes\nLine one\nLine two updated\nLine three added\n";
      expect(await workspace.readText("Notes/readme.md")).toBe(expectedEdited);

      // Verify compact unified-diff stored in document_undo_entries.
      const db = getPortableDb();
      const undoEntries = await db
        .select()
        .from(documentUndoEntries)
        .where(eq(documentUndoEntries.document_id, docId));
      expect(undoEntries).toHaveLength(1);
      expect(undoEntries[0]?.payload_format).toBe("delta");
      expect(undoEntries[0]?.inverse_payload).toContain("unifiedDiff");
      expect(undoEntries[0]?.inverse_payload).toContain("@@");

      // Checkpoint snapshots exact UTF-8 text into `text_document_versions`.
      const cp = await backend.checkpoint({
        userId: USER_ID,
        kind: "text-document",
        id: docId,
        saveType: "manual",
        name: "Draft 1"
      });
      expect(cp.versionId).toMatch(/^[0-9a-f]{32}$/);
      const versions = await TextDocumentVersion.listForAsset(docId);
      expect(versions).toHaveLength(1);
      expect(versions[0]?.content).toBe(expectedEdited);

      // Undo restores initial text losslessly via unified diff.
      await backend.undo({
        userId: USER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 1,
        mutationId: hexId(4002)
      });
      expect(await workspace.readText("Notes/readme.md")).toBe(initialText);

      // Redo re-applies edited text losslessly.
      await backend.redo({
        userId: USER_ID,
        kind: "text-document",
        id: docId,
        expectedRevision: 2,
        mutationId: hexId(4003)
      });
      expect(await workspace.readText("Notes/readme.md")).toBe(expectedEdited);

      // Verify asset content_hash matches disk bytes.
      const [assetRow] = await db
        .select()
        .from(assets)
        .where(eq(assets.id, docId));
      expect(assetRow?.content_hash).toBe(
        sha256HexOfBytes(new TextEncoder().encode(expectedEdited))
      );
    });

    it("supports jsscript live ops, undo/redo, file_hash=NULL dirty mark, and js_script_versions checkpoint", async () => {
      await initDialectWithProject(dialect);
      const backend = createServerWorkspaceDocumentBackend();

      const scriptId = hexId(501);
      await JsScript.create({
        id: scriptId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Formatter",
        document: JSON.stringify({
          schemaVersion: 1,
          description: "",
          code: "output('out', inputs.text);",
          inputs: [{ name: "text", type: "str" }],
          outputs: [{ name: "out", type: "str" }],
          secrets: [],
          timeoutSeconds: 30,
          tests: []
        }),
        revision: 0,
        file_hash: "initial-hash"
      });

      const res = await backend.applyBatch({
        userId: USER_ID,
        kind: "jsscript",
        id: scriptId,
        expectedRevision: 0,
        mutationId: hexId(5001),
        label: "Update script code and add port",
        ops: [
          {
            op: "patchCodeRange",
            startOffset: 0,
            endOffset: 0,
            insertText: "const trimmed = inputs.text.trim();\n"
          },
          {
            op: "upsertInputPort",
            port: { name: "prefix", type: "str" }
          }
        ]
      });
      expect(res.revision).toBe(1);

      const db = getPortableDb();
      const [dirtyRow] = await db
        .select()
        .from(jsScripts)
        .where(eq(jsScripts.id, scriptId));
      expect(dirtyRow?.file_hash).toBeNull();
      expect(JSON.parse(dirtyRow!.document).inputs).toHaveLength(2);

      // Checkpoint inserts into `js_script_versions` and clears dirty `file_hash = NULL`.
      const cp = await backend.checkpoint({
        userId: USER_ID,
        kind: "jsscript",
        id: scriptId,
        saveType: "manual",
        name: "v1"
      });
      expect(cp.versionId).toMatch(/^[0-9a-f]{32}$/);
      const versions = await JsScriptVersion.listForScript(scriptId);
      expect(versions).toHaveLength(1);

      // Undo reverts both batched ops atomically.
      await backend.undo({
        userId: USER_ID,
        kind: "jsscript",
        id: scriptId,
        expectedRevision: 1,
        mutationId: hexId(5002)
      });
      const snap = await backend.getSnapshot<{ code: string; inputs: unknown[] }>({
        userId: USER_ID,
        kind: "jsscript",
        id: scriptId
      });
      expect(snap.document.code).toBe("output('out', inputs.text);");
      expect(snap.document.inputs).toHaveLength(1);
    });

    it("unifies application AppDocMeta + Puck UI undo and strictly excludes application_versions on checkpoint", async () => {
      await initDialectWithProject(dialect);
      const backend = createServerWorkspaceDocumentBackend();

      const appId = hexId(601);
      await Application.create({
        id: appId,
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Invoice Studio",
        description: "Draft app",
        document: JSON.stringify({
          schemaVersion: 1,
          ui: { root: { props: { title: "Draft" } }, content: [] },
          operations: [],
          resources: [],
          variables: []
        }),
        revision: 0,
        file_hash: "initial-app-hash"
      });

      const batchRes = await backend.applyBatch({
        userId: USER_ID,
        kind: "application",
        id: appId,
        expectedRevision: 0,
        mutationId: hexId(6001),
        label: "Add op and UI button",
        ops: [
          {
            op: "addOperation",
            operation: { id: "gen", name: "Generate", workflowId: "wf-1" }
          },
          {
            op: "upsertUiNode",
            node: { type: "Button", props: { id: "btn-gen", label: "Generate" } }
          }
        ]
      });
      expect(batchRes.revision).toBe(1);

      // Checkpoint with all saveTypes MUST NEVER write to `application_versions`!
      for (const saveType of ["autosave", "manual", "checkpoint"] as const) {
        const cp = await backend.checkpoint({
          userId: USER_ID,
          kind: "application",
          id: appId,
          saveType,
          name: `Draft ${saveType}`
        });
        expect(cp.versionId).toBeUndefined();
      }

      const appVers = await listApplicationVersions(appId);
      expect(appVers).toHaveLength(0);

      // Undo reverts both AppDocMeta operation and Puck UI node in one step.
      await backend.undo({
        userId: USER_ID,
        kind: "application",
        id: appId,
        expectedRevision: 1,
        mutationId: hexId(6002)
      });
      const snap = await backend.getSnapshot<{
        operations: unknown[];
        ui: { content: unknown[] };
      }>({ userId: USER_ID, kind: "application", id: appId });
      expect(snap.document.operations).toHaveLength(0);
      expect(snap.document.ui.content).toHaveLength(0);
    });

    it("stores and sweeps Cloud undo blobs in project_blobs + StorageAdapter via gcUnreferencedUndoBlobs", async () => {
      await initDialectWithProject(dialect);
      const { dir } = await makeTempWorkspace();
      const adapter = new FileStorageAdapter(dir);
      const cloudStore = createCloudUndoBlobStore({
        userId: USER_ID,
        projectId: PROJECT_ID,
        adapter
      });

      const keepBytes = new Uint8Array([1, 2, 3, 4]);
      const orphanBytes = new Uint8Array([5, 6, 7, 8]);
      const keepSha = await writeUndoBlob(keepBytes, cloudStore);
      const orphanSha = await writeUndoBlob(orphanBytes, cloudStore);

      expect(await readUndoBlob(keepSha, cloudStore)).toEqual(keepBytes);
      expect(await readUndoBlob(orphanSha, cloudStore)).toEqual(orphanBytes);

      // Reference only `keepSha` in an active `image_documents` row.
      await ImageDocument.create({
        id: hexId(701),
        user_id: USER_ID,
        project_id: PROJECT_ID,
        name: "Cloud Sketch",
        width: 256,
        height: 256,
        background_color: "#ffffff",
        document: JSON.stringify({
          sketch: {
            version: 1,
            canvas: { width: 256, height: 256, backgroundColor: "#ffffff" },
            layers: [
              {
                id: "l1",
                name: "Layer 1",
                type: "raster",
                visible: true,
                locked: false,
                data: `${SKETCH_LAYER_BLOB_REF_PREFIX}${keepSha}`
              }
            ],
            activeLayerId: "l1"
          },
          layerBindings: []
        }),
        revision: 0
      });

      const gc = await gcUnreferencedUndoBlobs(USER_ID, PROJECT_ID, {
        store: cloudStore
      });
      expect(gc.scanned).toBe(2);
      expect(gc.kept).toBe(1);
      expect(gc.deleted).toEqual([orphanSha]);

      expect(await readUndoBlob(keepSha, cloudStore)).toEqual(keepBytes);
      expect(await readUndoBlob(orphanSha, cloudStore)).toBeNull();

      expect(
        await readableProjectBlob({ projectId: PROJECT_ID, hash: keepSha })
      ).not.toBeNull();
      expect(
        await readableProjectBlob({ projectId: PROJECT_ID, hash: orphanSha })
      ).toBeNull();
      expect(await cloudStore.listUndoBlobHashes()).toEqual([keepSha]);
    });
  });
}
