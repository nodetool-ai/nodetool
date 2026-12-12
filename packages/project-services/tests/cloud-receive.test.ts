/**
 * Revision sets and the receive endpoints (technical design, "Receiving:
 * revision set, stage, check, apply", WP2.5), on SQLite and on an
 * in-process PostgreSQL engine with the production migrations.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeDb,
  initTestDb,
  Project,
  recordErasedFile,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowVersion
} from "@nodetool-ai/models";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { refsOf } from "@nodetool-ai/protocol";
import { BLOB_CLEANUP_GRACE_MS, blobKey, cleanupBlobs } from "@nodetool-ai/asset-services/blob-store";
import type { TransferRole } from "../src/cloud-transfer.js";
import {
  captureRevisionSet,
  ERASED,
  receiveDocument,
  receiveFile,
  ReceiveRequestError,
  releaseRevisionSet,
  type ReceiveFileInfo,
  type ReceiveHost
} from "../src/cloud-receive.js";
import { HELD_VERSION_NAME, identityHash, transferPayloadOf } from "../src/transfer-documents.js";
import { initPgliteDb } from "./_helpers/pglite-db.js";

const OWNER = "user-owner";
const READER = "user-reader";

function id(): string {
  return randomBytes(16).toString("hex");
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface TestHost extends ReceiveHost {
  storage: InMemoryStorageAdapter;
  /** Roles of people other than the owner, by `user:kind:id`. */
  grants: Map<string, TransferRole>;
  /** What the server holds of each asset. */
  files: Map<string, { hash: string | null; size: number }>;
  /** Assets that only an editor or the owner may read, as an editor-only reference set gives. */
  editorOnly: Set<string>;
}

function testHost(): TestHost {
  const host: TestHost = {
    storage: new InMemoryStorageAdapter(),
    grants: new Map(),
    files: new Map(),
    editorOnly: new Set(),
    async documentRole(userId, kind, documentId) {
      const row =
        kind === "workflow" ? await Workflow.get<Workflow>(documentId) : await TimelineSequence.findById(documentId);
      if (!row) return null;
      if (row.user_id === userId) return "owner";
      return host.grants.get(`${userId}:${kind}:${documentId}`) ?? null;
    },
    async readableFiles(userId, kind, documentId, content): Promise<ReceiveFileInfo[]> {
      const role = await host.documentRole(userId, kind, documentId);
      return refsOf(kind, content).flatMap((assetId) => {
        const file = host.files.get(assetId);
        if (!file || (host.editorOnly.has(assetId) && role === "viewer")) return [];
        return [{ assetId, hash: file.hash, size: file.size, name: "still.png", contentType: "image/png", path: null }];
      });
    }
  };
  return host;
}

function graphWith(assetId: string | null) {
  const nodes = assetId
    ? [{ id: "n1", type: "nodetool.constant.Image", data: { value: { type: "image", asset_id: assetId } } }]
    : [];
  return { nodes, edges: [] };
}

async function cloudProject(): Promise<string> {
  const projectId = id();
  await Project.create<Project>({ id: projectId, user_id: OWNER, name: "Cloud project", kind: "project" });
  return projectId;
}

async function workflowIn(projectId: string, assetId: string | null): Promise<Workflow> {
  return Workflow.create<Workflow>({
    id: id(),
    user_id: OWNER,
    project_id: projectId,
    name: "Edit",
    access: "private",
    description: "",
    tags: ["cut"],
    graph: graphWith(assetId),
    settings: null,
    run_mode: "workflow"
  });
}

/** Stores `bytes` in the blob store, as a committed transfer leaves them. */
async function storeBlob(host: TestHost, assetId: string, bytes: Uint8Array): Promise<string> {
  const hash = sha(bytes);
  await host.storage.store(blobKey(hash), bytes);
  host.files.set(assetId, { hash, size: bytes.byteLength });
  return hash;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ReceiveRequestError) return error.code;
    throw error;
  }
  throw new Error("Expected a refusal");
}

function receiveSuite(name: string, init: () => Promise<void>): void {
  describe(`receiving on ${name}`, { timeout: 30_000 }, () => {
    let host: TestHost;

    beforeEach(async () => {
      await init();
      host = testHost();
    });

    afterEach(async () => {
      await closeDb();
    });

    it("serves the captured revision and its files after later saves remove them (TC27)", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const bytes = new Uint8Array(randomBytes(64));
      const hash = await storeBlob(host, assetId, bytes);
      const workflow = await workflowIn(projectId, assetId);
      const captured = await transferPayloadOf("workflow", workflow.id);

      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });

      expect(set.project_id).toBe(projectId);
      expect(set.documents).toEqual([
        {
          kind: "workflow",
          document_id: workflow.id,
          name: "Edit",
          revision_id: expect.stringMatching(/^[0-9a-f]{32}$/),
          content_hash: identityHash(captured),
          files: [{ asset_id: assetId, hash, size: bytes.byteLength, name: "still.png", content_type: "image/png", path: null }],
          missing_files: [],
          erased_files: []
        }
      ]);

      // Two saves, the second of which no longer names the file.
      const stored = await Workflow.get<Workflow>(workflow.id);
      stored!.name = "Renamed";
      stored!.tags = ["other"];
      await stored!.save();
      stored!.graph = graphWith(null);
      await stored!.save();

      const document = await receiveDocument(host, OWNER, {
        set_id: set.set_id,
        kind: "workflow",
        document_id: workflow.id
      });
      expect(document.document).toEqual(captured);
      expect(document.content_hash).toBe(identityHash(captured));
      expect(await receiveFile(host, OWNER, { set_id: set.set_id, hash })).toEqual(bytes);
    });

    it("asks the host about the one file it serves, not every file of the document", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const hash = await storeBlob(host, assetId, new Uint8Array(randomBytes(32)));
      await workflowIn(projectId, assetId);
      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });
      const asked: Array<string | undefined> = [];
      const inner = host.readableFiles;
      host.readableFiles = async (userId, kind, documentId, content, onlyAssetId) => {
        asked.push(onlyAssetId);
        return inner(userId, kind, documentId, content, onlyAssetId);
      };
      await receiveFile(host, OWNER, { set_id: set.set_id, hash });
      expect(asked).toEqual([assetId]);
    });

    it("holds the file as a retention root until the set is released", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      // No blob row names this hash: only the set holds it.
      const hash = await storeBlob(host, assetId, new Uint8Array(randomBytes(32)));
      await workflowIn(projectId, assetId);
      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });
      const later = new Date(Date.now() + BLOB_CLEANUP_GRACE_MS + 60_000);
      const key = host.storage.uriForKey(blobKey(hash));

      await cleanupBlobs(host.storage, later);
      expect(await host.storage.exists(key)).toBe(true);

      await releaseRevisionSet(OWNER, set.set_id);
      await releaseRevisionSet(OWNER, set.set_id);
      await cleanupBlobs(host.storage, later);
      expect(await host.storage.exists(key)).toBe(false);
      expect(await refusal(receiveFile(host, OWNER, { set_id: set.set_id, hash }))).toBe("SET_EXPIRED");
    });

    it("reuses the newest version that holds the content and writes one otherwise", async () => {
      const projectId = await cloudProject();
      const workflow = await workflowIn(projectId, null);

      const first = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      const second = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });

      expect(second.documents[0]?.revision_id).toBe(first.documents[0]?.revision_id);
      const versions = await WorkflowVersion.listForWorkflow(workflow.id);
      expect(versions.map((version) => [version.name, version.save_type])).toEqual([[HELD_VERSION_NAME, "manual"]]);

      // A rename keeps the content, so no version is written.
      const stored = await Workflow.get<Workflow>(workflow.id);
      stored!.name = "Renamed";
      await stored!.save();
      const third = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      expect(third.documents[0]?.revision_id).toBe(first.documents[0]?.revision_id);
      expect(third.documents[0]?.name).toBe("Renamed");
      expect(await WorkflowVersion.listForWorkflow(workflow.id)).toHaveLength(1);
    });

    it("never holds a revision in an autosave the autosave limit prunes (review F30)", async () => {
      const projectId = await cloudProject();
      const workflow = await workflowIn(projectId, null);
      const autosave = await WorkflowVersion.create<WorkflowVersion>({
        workflow_id: workflow.id,
        user_id: OWNER,
        name: null,
        description: null,
        graph: workflow.graph,
        save_type: "autosave",
        version: await WorkflowVersion.nextVersion(workflow.id)
      });
      const captured = await transferPayloadOf("workflow", workflow.id);

      const set = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      expect(set.documents[0]?.revision_id).not.toBe(autosave.id);

      await WorkflowVersion.pruneOldAutosaves(workflow.id, 0);
      const document = await receiveDocument(host, OWNER, { set_id: set.set_id, kind: "workflow", document_id: workflow.id });
      expect(document.document).toEqual(captured);
    });

    it("captures a timeline at its stored revision", async () => {
      const projectId = await cloudProject();
      const timeline = await TimelineSequence.create<TimelineSequence>({
        id: id(),
        user_id: OWNER,
        project_id: projectId,
        name: "Cut",
        fps: 30,
        width: 1920,
        height: 1080,
        document: JSON.stringify({ tracks: [], clips: [], markers: [] })
      });
      const captured = await transferPayloadOf("timeline", timeline.id);

      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });
      await TimelineSequence.update(timeline.id, {
        name: "Recut",
        document: JSON.stringify({ tracks: [{ id: "t1" }], clips: [], markers: [] })
      });

      const document = await receiveDocument(host, OWNER, {
        set_id: set.set_id,
        kind: "timeline",
        document_id: timeline.id
      });
      expect(document.document).toEqual(captured);
      const versions = await TimelineSequenceVersion.listForTimeline(timeline.id);
      expect(versions.map((version) => version.name)).toEqual([HELD_VERSION_NAME]);
    });

    it("refuses every download after the reader's access is removed (TC94)", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const hash = await storeBlob(host, assetId, new Uint8Array(randomBytes(16)));
      const workflow = await workflowIn(projectId, assetId);
      const hidden = await workflowIn(projectId, null);
      host.grants.set(`${READER}:workflow:${workflow.id}`, "viewer");

      const set = await captureRevisionSet(host, READER, { project_id: projectId });
      expect(set.documents.map((document) => document.document_id)).toEqual([workflow.id]);
      expect(set.documents.map((document) => document.document_id)).not.toContain(hidden.id);

      host.grants.delete(`${READER}:workflow:${workflow.id}`);
      const input = { set_id: set.set_id, kind: "workflow" as const, document_id: workflow.id };
      expect(await refusal(receiveDocument(host, READER, input))).toBe("NOT_FOUND");
      expect(await refusal(receiveFile(host, READER, { set_id: set.set_id, hash }))).toBe("NOT_FOUND");
    });

    it("refuses a file an editor-only reference gave once the reader is a viewer (review F23)", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const hash = await storeBlob(host, assetId, new Uint8Array(randomBytes(16)));
      host.editorOnly.add(assetId);
      const workflow = await workflowIn(projectId, assetId);
      host.grants.set(`${READER}:workflow:${workflow.id}`, "editor");

      const set = await captureRevisionSet(host, READER, { project_id: projectId });
      expect(set.documents[0]?.files.map((file) => file.hash)).toEqual([hash]);

      host.grants.set(`${READER}:workflow:${workflow.id}`, "viewer");
      expect(await refusal(receiveFile(host, READER, { set_id: set.set_id, hash }))).toBe("NOT_FOUND");
      host.grants.set(`${READER}:workflow:${workflow.id}`, "editor");
      expect(await receiveFile(host, READER, { set_id: set.set_id, hash })).toBeInstanceOf(Uint8Array);
    });

    it("refuses a project the caller may open nothing of, and another reader's set", async () => {
      const projectId = await cloudProject();
      const workflow = await workflowIn(projectId, null);

      expect(await refusal(captureRevisionSet(host, READER, { project_id: projectId }))).toBe("NOT_FOUND");
      expect(
        await refusal(captureRevisionSet(host, READER, { kind: "workflow", document_id: workflow.id }))
      ).toBe("NOT_FOUND");
      expect(await refusal(captureRevisionSet(host, OWNER, { project_id: id() }))).toBe("NOT_FOUND");

      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });
      const input = { set_id: set.set_id, kind: "workflow" as const, document_id: workflow.id };
      expect(await refusal(receiveDocument(host, READER, input))).toBe("SET_EXPIRED");
      // Releasing another reader's set changes nothing.
      await releaseRevisionSet(READER, set.set_id);
      expect((await receiveDocument(host, OWNER, input)).document_id).toBe(workflow.id);
    });

    it("answers ERASED for a file whose bytes were freed, and lists files without bytes", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const missingId = id();
      host.files.set(missingId, { hash: null, size: 0 });
      const hash = await storeBlob(host, assetId, new Uint8Array(randomBytes(16)));
      const workflow = await Workflow.create<Workflow>({
        id: id(),
        user_id: OWNER,
        project_id: projectId,
        name: "Two files",
        access: "private",
        graph: {
          nodes: [
            { id: "a", type: "nodetool.constant.Image", data: { value: { type: "image", asset_id: assetId } } },
            { id: "b", type: "nodetool.constant.Image", data: { value: { type: "image", asset_id: missingId } } }
          ],
          edges: []
        }
      });

      const set = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      expect(set.documents[0]?.missing_files).toEqual([missingId]);

      await host.storage.delete(host.storage.uriForKey(blobKey(hash)));
      expect(await receiveFile(host, OWNER, { set_id: set.set_id, hash })).toBe(ERASED);
    });

    it("answers ERASED for a file on the erased list while its object lives on, and names it erased in a new capture", async () => {
      const projectId = await cloudProject();
      const assetId = id();
      const bytes = new Uint8Array(randomBytes(16));
      const hash = await storeBlob(host, assetId, bytes);
      const workflow = await workflowIn(projectId, assetId);
      const set = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      expect(await receiveFile(host, OWNER, { set_id: set.set_id, hash })).toEqual(bytes);

      // The owner erased it. Another project or set may keep the object.
      await recordErasedFile({ projectId, userId: OWNER, hash, size: bytes.byteLength, assetIds: [assetId] });
      expect(await host.storage.exists(host.storage.uriForKey(blobKey(hash)))).toBe(true);
      expect(await receiveFile(host, OWNER, { set_id: set.set_id, hash })).toBe(ERASED);

      const again = await captureRevisionSet(host, OWNER, { kind: "workflow", document_id: workflow.id });
      expect(again.documents[0]).toMatchObject({ files: [], missing_files: [], erased_files: [assetId] });
    });

    it("treats a set past its lifetime as expired", async () => {
      const projectId = await cloudProject();
      const workflow = await workflowIn(projectId, null);
      const set = await captureRevisionSet(host, OWNER, { project_id: projectId });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
      try {
        const input = { set_id: set.set_id, kind: "workflow" as const, document_id: workflow.id };
        expect(await refusal(receiveDocument(host, OWNER, input))).toBe("SET_EXPIRED");
      } finally {
        vi.useRealTimers();
      }
    });
  });
}

receiveSuite("SQLite", async () => {
  initTestDb();
});
receiveSuite("PostgreSQL", initPgliteDb);
