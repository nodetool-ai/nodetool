/**
 * Cases from a review of the shared document services: create is insert-only,
 * a shared read writes nothing, a save rechecks access in its transaction, a
 * thread of another user reads as missing, and removing an application
 * changes access.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Application,
  Asset,
  ModelObserver,
  Project,
  Thread,
  TimelineSequence,
  Workflow,
  WorkflowCollaborator,
  getFolderLockOps,
  initTestDb,
  setWorkflowFileSync,
  type FolderLockOps
} from "@nodetool-ai/models";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { DOCUMENT_KINDS } from "../src/document-kinds.js";
import { createDocument, removeDocument } from "../src/lifecycle.js";
import { saveDocument } from "../src/save.js";
import { getAsset } from "../src/reads/assets.js";
import { listMessages } from "../src/reads/messages.js";
import { invalidateSharedAssets } from "../src/reads/shared-assets.js";

const ALICE = "alice";
const BOB = "bob";

type Db = ReturnType<typeof initTestDb>;
let db: Db;

beforeEach(() => {
  db = initTestDb();
  invalidateSharedAssets();
});

afterEach(() => {
  db.$client.exec("PRAGMA query_only = OFF");
  vi.restoreAllMocks();
  ModelObserver.clear();
});

const emptyGraph = { nodes: [], edges: [] };

describe("create is insert-only", () => {
  it("refuses a workflow id another user holds and leaves the row as it is", async () => {
    const victim = await Workflow.create<Workflow>({
      user_id: ALICE,
      project_id: "default",
      name: "Alice's",
      graph: emptyGraph
    });
    await expect(
      createDocument({
        kind: "workflow",
        userId: BOB,
        body: { id: victim.id, name: "Taken", graph: emptyGraph }
      })
    ).rejects.toMatchObject({ status: 404 });
    const stored = await Workflow.get<Workflow>(victim.id);
    expect(stored?.user_id).toBe(ALICE);
    expect(stored?.name).toBe("Alice's");
  });

  it("returns the caller's own workflow when a create is retried", async () => {
    const first = await createDocument({
      kind: "workflow",
      userId: ALICE,
      body: { id: "a".repeat(32), name: "First", graph: emptyGraph }
    });
    const again = await createDocument({
      kind: "workflow",
      userId: ALICE,
      body: { id: "a".repeat(32), name: "Second", graph: emptyGraph }
    });
    expect(again.id).toBe(first.id);
    expect((await Workflow.get<Workflow>(first.id))?.name).toBe("First");
  });

  it("does not overwrite a timeline another user created after the lookup", async () => {
    const taken = await TimelineSequence.create<TimelineSequence>({
      user_id: ALICE,
      project_id: "default",
      name: "Alice's cut"
    });
    // The other create committed between this create's lookup and its write.
    vi.spyOn(DOCUMENT_KINDS.timeline, "load").mockResolvedValue(null);
    await expect(
      createDocument({
        kind: "timeline",
        userId: BOB,
        body: { id: taken.id, projectId: "default", name: "Bob's cut", fps: 30, width: 640, height: 360 }
      })
    ).rejects.toMatchObject({ status: 404 });
    const stored = await TimelineSequence.findById(taken.id);
    expect(stored?.user_id).toBe(ALICE);
    expect(stored?.name).toBe("Alice's cut");
  });
});

describe("a shared asset read writes nothing", () => {
  it("answers a collaborator's asset with no stored reference set under query_only", async () => {
    const asset = await Asset.create<Asset>({
      user_id: ALICE,
      project_id: "default",
      name: "clip.png",
      content_type: "image/png",
      parent_id: ALICE
    });
    const workflow = await Workflow.create<Workflow>({
      user_id: ALICE,
      project_id: "default",
      name: "Shared",
      graph: {
        nodes: [{ id: "n", type: "nodetool.constant.Image", data: { value: { type: "image", asset_id: asset.id } } }],
        edges: []
      }
    });
    await WorkflowCollaborator.upsert({
      workflowId: workflow.id,
      userId: BOB,
      role: "editor",
      invitedBy: ALICE
    });
    db.$client.exec("PRAGMA query_only = ON");
    expect((await getAsset(BOB, asset.id))?.id).toBe(asset.id);
  });
});

describe("a save rechecks access in its transaction", () => {
  async function sharedWorkflow(): Promise<Workflow> {
    const workflow = await Workflow.create<Workflow>({
      user_id: ALICE,
      project_id: "default",
      name: "Shared",
      graph: emptyGraph
    });
    await WorkflowCollaborator.upsert({
      workflowId: workflow.id,
      userId: BOB,
      role: "editor",
      invitedBy: ALICE
    });
    return workflow;
  }

  it("refuses an editor whose grant was removed after the access check", async () => {
    const workflow = await sharedWorkflow();
    const prepare = DOCUMENT_KINDS.workflow.prepare;
    vi.spyOn(DOCUMENT_KINDS.workflow, "prepare").mockImplementation(async (row, request) => {
      const plan = await prepare(row, request);
      await WorkflowCollaborator.remove(workflow.id, BOB);
      return plan;
    });
    await expect(
      saveDocument({
        kind: "workflow",
        id: workflow.id,
        userId: BOB,
        body: { name: "After revoke", graph: emptyGraph }
      })
    ).rejects.toMatchObject({ status: 404 });
    expect((await Workflow.get<Workflow>(workflow.id))?.name).toBe("Shared");
  });

  it("refuses a save whose document changed project after the check", async () => {
    const workflow = await sharedWorkflow();
    const prepare = DOCUMENT_KINDS.workflow.prepare;
    vi.spyOn(DOCUMENT_KINDS.workflow, "prepare").mockImplementation(async (row, request) => {
      const plan = await prepare(row, request);
      // A move keeps updated_at.
      db.$client
        .prepare("UPDATE nodetool_workflows SET project_id = ? WHERE id = ?")
        .run(`personal:${ALICE}`, workflow.id);
      return plan;
    });
    await expect(
      saveDocument({
        kind: "workflow",
        id: workflow.id,
        userId: ALICE,
        body: { name: "Over the move", project_id: "default", graph: emptyGraph }
      })
    ).rejects.toMatchObject({ status: 409 });
    expect((await Workflow.get<Workflow>(workflow.id))?.project_id).toBe(`personal:${ALICE}`);
  });
});

describe("messages of another user's thread", () => {
  it("read an empty thread of another user as missing", async () => {
    const thread = await Thread.create<Thread>({
      user_id: ALICE,
      project_id: "default",
      title: "Empty"
    });
    expect(await listMessages(BOB, { thread_id: thread.id, limit: 10 })).toBeNull();
    expect(await listMessages(ALICE, { thread_id: thread.id, limit: 10 })).toEqual({
      messages: [],
      next: null
    });
  });
});

describe("removing an application", () => {
  it("changes access to it", async () => {
    const app = await Application.create<Application>({
      user_id: ALICE,
      document: JSON.stringify(createEmptyDocument())
    });
    await removeDocument({ kind: "application", id: app.id, userId: ALICE });
    const row = db.$client
      .prepare("SELECT epoch FROM access_epochs WHERE id = ?")
      .get(`application:${app.id}`) as { epoch: number } | undefined;
    expect(row?.epoch).toBeGreaterThan(0);
  });
});

describe("saveDocument FolderLockOps scoping", () => {
  afterEach(() => {
    setWorkflowFileSync(null);
  });

  function makeStubLockOps(): FolderLockOps {
    return {
      openExclusive: vi.fn(),
      link: vi.fn(),
      readlink: vi.fn(),
      rmdir: vi.fn()
    };
  }

  it("scopes host.folderLockOps during kind.prepare leaving() checks and retains it for deferred phase-3 file sync", async () => {
    const projectA = await Project.create<Project>({ user_id: ALICE, name: "Project A" });
    const projectB = await Project.create<Project>({ user_id: ALICE, name: "Project B" });
    const workflow = await Workflow.create<Workflow>({
      user_id: ALICE,
      project_id: projectA.id,
      name: "Movable",
      graph: emptyGraph
    });
    db.$client
      .prepare("UPDATE nodetool_workflows SET file_path = ? WHERE id = ?")
      .run("movable.workflow.json", workflow.id);

    const hostOps = makeStubLockOps();
    let opsSeenInLeaving: FolderLockOps | null = null;
    let opsSeenInSaved: FolderLockOps | null = null;
    let refuseLeave = true;

    setWorkflowFileSync({
      async saved() {
        await Promise.resolve();
        opsSeenInSaved = getFolderLockOps();
      },
      async deleted() {},
      async deleting(_row, remove) {
        return remove();
      },
      async leaving() {
        await Promise.resolve();
        opsSeenInLeaving = getFolderLockOps();
        // Simulate QuickJS: without host folderLockOps scoped, locking fails and move would be erroneously allowed
        if (opsSeenInLeaving !== hostOps) return null;
        return refuseLeave ? "Old project file has an invalid edit" : null;
      }
    });

    // 1. Move with invalid edit must be refused because hostOps is scoped inside kind.prepare
    await expect(
      saveDocument({
        kind: "workflow",
        id: workflow.id,
        userId: ALICE,
        host: { folderLockOps: hostOps },
        body: { project_id: projectB.id, graph: emptyGraph }
      })
    ).rejects.toMatchObject({
      name: "DocumentFileMoveError",
      message: "Old project file has an invalid edit"
    });
    expect(opsSeenInLeaving).toBe(hostOps);

    // 2. When move is permitted and phase 3 is deferred via afterReply, hostOps is retained for syncCommittedDocumentFile
    refuseLeave = false;
    let deferredWork: (() => Promise<void>) | null = null;
    const host = { folderLockOps: hostOps };
    await saveDocument({
      kind: "workflow",
      id: workflow.id,
      userId: ALICE,
      host,
      afterReply: (work) => {
        deferredWork = work;
      },
      body: { project_id: projectB.id, graph: emptyGraph }
    });
    // Mutating host after saveDocument returned must not strip the captured ops from phase 3
    (host as { folderLockOps?: FolderLockOps }).folderLockOps = undefined;
    expect(deferredWork).not.toBeNull();
    await deferredWork!();
    expect(opsSeenInSaved).toBe(hostOps);
  });
});
