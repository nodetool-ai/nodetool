/**
 * Tests for the Project model and the summary it derives.
 *
 * Covers: ownership on read/update/delete, the document gather across the six
 * tables that carry `project_id`, the per-document status derivations, and the
 * spend rollup — including that an unpriced row is counted rather than summed
 * as zero.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { executeRaw, getPortableDb, initTestDb } from "../src/db.js";
import { assets } from "../src/schema/assets.js";
import {
  PERSONAL_PROJECT_KIND,
  PERSONAL_PROJECT_NAME,
  Project
} from "../src/project.js";
import {
  codePreview,
  listProjectDocuments,
  listProjectEntities,
  scriptPreview,
  scriptStatus,
  spendCategory,
  storyboardPreview,
  storyboardStatus,
  storyboardThumbnails,
  summarizeProject,
  summarizeProjectDocumentPage,
  summarizeProjectList,
  LIST_CARDS_PER_TYPE,
  summarizeSpend,
  timelinePreview,
  timelineStatus,
  workflowPreview,
  type SpendRow
} from "../src/project-summary.js";
import {
  moveDocumentToProject,
  reassignProjectDocuments
} from "../src/project-membership.js";
import { Application } from "../src/application.js";
import { Asset } from "../src/asset.js";
import { ImageDocument } from "../src/image-document.js";
import { JsScript } from "../src/js-script.js";
import { Job } from "../src/job.js";
import { Memory } from "../src/memory.js";
import { Message } from "../src/message.js";
import { LOOSE_PROJECT_ID } from "../src/project.js";
import { Prediction } from "../src/prediction.js";
import { Thread } from "../src/thread.js";
import { Script, type ScriptDocument } from "../src/script.js";
import { Storyboard, type StoryboardDocument } from "../src/storyboard.js";
import { TimelineSequence } from "../src/timeline-sequence.js";
import { Workflow } from "../src/workflow.js";
import { WorkflowCollaborator } from "../src/workflow-collaborator.js";
import { WorkflowShare } from "../src/workflow-share.js";
import { WorkflowVersion } from "../src/workflow-version.js";
import { TriggerRegistration } from "../src/trigger-registration.js";
import { TimelineSequenceVersion } from "../src/timeline-sequence-version.js";
import {
  DocumentCollaborator,
  DocumentShare
} from "../src/document-sharing.js";
import { Workspace } from "../src/workspace.js";
import type { Shot } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

const shot = (id: string, over: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index: 0,
  action: "a shot",
  status: "draft",
  ...over
});

const storyboardDoc = (shots: Shot[]): StoryboardDocument => ({
  screenplay: null,
  shots,
  brief: "",
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  directorModel: null,
  imageModel: null,
  videoModel: null
});

/** A document row in project `p1`, for the tables that all carry the column. */
const doc = (userId: string, projectId = "p1"): Record<string, unknown> => ({
  user_id: userId,
  project_id: projectId,
  name: "Doc"
});

const initProjectFixtures = async (): Promise<void> => {
  initTestDb({ strictProjects: true });
  await Project.create<Project>({ id: "p1", user_id: "u1", name: "One" });
  await Project.create<Project>({ id: "p2", user_id: "u1", name: "Two" });
  await Project.create<Project>({
    id: "u2-p1",
    user_id: "u2",
    name: "Theirs"
  });
};

describe("Project model", () => {
  beforeEach(() => initTestDb({ strictProjects: true }));

  it("creates with defaults and lists by user", async () => {
    await Project.create<Project>({
      user_id: "u1",
      name: "Aurora",
      kind: "spot"
    });
    await Project.create<Project>({ user_id: "u2", name: "Someone else's" });

    const mine = await Project.listByUser("u1");
    expect(mine).toHaveLength(1);
    expect(mine[0].toResponse()).toMatchObject({
      name: "Aurora",
      kind: "spot",
      archivedAt: null
    });
  });

  it("answers not-found the same for a missing project and another user's", async () => {
    const other = await Project.create<Project>({
      user_id: "u2",
      name: "Theirs"
    });
    expect(await Project.findOwned("u1", other.id)).toBeNull();
    expect(await Project.findOwned("u1", "no-such-id")).toBeNull();
    expect(await Project.deleteOwned("u1", other.id)).toBe(false);
    expect(
      await Project.updateOwned("u1", other.id, { name: "Mine now" })
    ).toBeNull();
    expect((await Project.findById(other.id))?.name).toBe("Theirs");
  });

  it("rejects writes to missing and foreign-owned projects", async () => {
    await expect(
      Script.create<Script>({
        user_id: "u1",
        project_id: "missing",
        name: "Bad"
      })
    ).rejects.toThrow("Project not found");
    const other = await Project.create<Project>({
      user_id: "u2",
      name: "Theirs"
    });
    await expect(
      Script.create<Script>({
        user_id: "u1",
        project_id: other.id,
        name: "Bad"
      })
    ).rejects.toThrow("Project not found");
  });

  it("resolves ownership from every thread row, not only the legacy project pointer", async () => {
    const project = await Project.create<Project>({ user_id: "u1", name: "A" });
    const thread = await Thread.create<Thread>({
      user_id: "u1",
      project_id: project.id,
      title: "Second conversation"
    });

    expect((await Project.findByThread("u1", thread.id))?.id).toBe(project.id);
  });

  it("updates name and kind and moves updated_at forward", async () => {
    const project = await Project.create<Project>({
      user_id: "u1",
      name: "Aurora",
      updated_at: "2020-01-01T00:00:00.000Z"
    });
    const updated = await Project.updateOwned("u1", project.id, {
      name: "Aurora Launch Spot",
      kind: "spot"
    });
    expect(updated?.name).toBe("Aurora Launch Spot");
    expect(updated?.kind).toBe("spot");
    expect(updated!.updated_at > "2020-01-01T00:00:00.000Z").toBe(true);
  });

  it("creates the caller's own Personal project when requireOwned asks for it", async () => {
    expect(await Project.findById("personal:u1")).toBeNull();
    const personal = await Project.requireOwned("u1", "personal:u1");
    expect(personal.id).toBe("personal:u1");
    expect(personal.kind).toBe(PERSONAL_PROJECT_KIND);
  });

  it("does not create or expose another user's Personal project", async () => {
    await expect(Project.requireOwned("u1", "personal:u2")).rejects.toThrow(
      "Project not found"
    );
    expect(await Project.findById("personal:u2")).toBeNull();
  });

  it("keeps Personal permanently personal", async () => {
    const personal = await Project.ensurePersonal("u1");
    expect(
      await Project.updateOwned("u1", personal.id, { kind: "campaign" })
    ).toBeNull();
    expect((await Project.findById(personal.id))?.kind).toBe(
      PERSONAL_PROJECT_KIND
    );

    const named = await Project.create<Project>({
      user_id: "u1",
      name: "Campaign",
      kind: "campaign"
    });
    expect(
      await Project.updateOwned("u1", named.id, {
        kind: PERSONAL_PROJECT_KIND
      })
    ).toBeNull();
    expect((await Project.findById(named.id))?.kind).toBe("campaign");
  });

  it("deletes every owned resource and leaves a write-blocking tombstone", async () => {
    const project = await Project.create<Project>({
      user_id: "u1",
      name: "Aurora"
    });
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: project.id,
      name: "Board"
    });
    const script = await Script.create<Script>({
      user_id: "u1",
      project_id: project.id,
      name: "VO"
    });
    const cut = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: project.id,
      name: "Cut"
    });
    const sketch = await ImageDocument.create<ImageDocument>(
      doc("u1", project.id)
    );
    const app = await Application.create<Application>(doc("u1", project.id));
    const jsScript = await JsScript.create<JsScript>(doc("u1", project.id));
    const asset = await Asset.create<Asset>({
      user_id: "u1",
      project_id: project.id
    });
    const workflow = await Workflow.create<Workflow>({
      user_id: "u1",
      project_id: project.id
    });
    const thread = await Thread.create<Thread>({
      user_id: "u1",
      project_id: project.id
    });
    const message = await Message.create<Message>({
      user_id: "u1",
      thread_id: thread.id,
      role: "user",
      content: "hello"
    });
    const memory = await Memory.create<Memory>({
      user_id: "u1",
      thread_id: thread.id,
      content: "remember"
    });
    const job = await Job.create<Job>({
      user_id: "u1",
      workflow_id: workflow.id,
      project_id: project.id
    });
    const workspace = await Workspace.create<Workspace>({
      user_id: "u1",
      project_id: project.id,
      name: "Project workspace",
      path: "/tmp/project-workspace"
    });
    const prediction = await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: project.id
    });
    // Another user's document in the same (impossible but cheap to assert) id
    // must not be touched by the sweep.
    const theirs = await Script.create<Script>({
      user_id: "u2",
      project_id: "default",
      name: "Theirs"
    });

    expect(await Project.deleteOwned("u1", project.id)).toBe(true);
    expect(await Project.findById(project.id)).toBeNull();
    expect(await Storyboard.findById(board.id)).toBeNull();
    expect(await Script.findById(script.id)).toBeNull();
    expect(await TimelineSequence.findById(cut.id)).toBeNull();
    expect(await ImageDocument.findById(sketch.id)).toBeNull();
    expect(await Application.findById(app.id)).toBeNull();
    expect(await JsScript.findById(jsScript.id)).toBeNull();
    expect(await Asset.find("u1", asset.id)).toBeNull();
    expect(await Workflow.find("u1", workflow.id)).toBeNull();
    expect(await Thread.find("u1", thread.id)).toBeNull();
    expect(await Message.find(message.id)).toBeNull();
    expect(await Memory.find("u1", memory.id)).toBeNull();
    expect(await Job.find("u1", job.id)).toBeNull();
    expect(await Workspace.find("u1", workspace.id)).toBeNull();
    expect(await Prediction.find(prediction.id)).toBeNull();
    expect(await listProjectDocuments("u1", LOOSE_PROJECT_ID)).toEqual([]);
    expect((await Script.findById(theirs.id))?.project_id).toBe("default");
    await expect(
      Script.create<Script>({
        user_id: "u1",
        project_id: project.id,
        name: "Late"
      })
    ).rejects.toThrow("Project has been deleted");
    job.markCompleted();
    await expect(job.save()).rejects.toThrow("Project has been deleted");
    expect(await Project.deleteOwned("u1", project.id)).toBe(true);
  });

  it("runs the per-item cleanup for the project's workflows and documents", async () => {
    const project = await Project.create<Project>({
      user_id: "u1",
      name: "Aurora"
    });
    const keep = await Project.create<Project>({
      user_id: "u1",
      name: "Kept"
    });
    const workflowIn = (projectId: string) =>
      Workflow.create<Workflow>({
        user_id: "u1",
        project_id: projectId,
        name: "wf",
        description: "",
        tags: [],
        access: "private",
        graph: { nodes: [], edges: [] },
        run_mode: "workflow"
      });
    const workflow = await workflowIn(project.id);
    const kept = await workflowIn(keep.id);
    for (const wf of [workflow, kept]) {
      await TriggerRegistration.create<TriggerRegistration>({
        user_id: "u1",
        workflow_id: wf.id,
        node_id: "n1",
        kind: "webhook",
        config_json: {},
        enabled: 1
      });
      await WorkflowVersion.create<WorkflowVersion>({
        workflow_id: wf.id,
        user_id: "u1",
        version: await WorkflowVersion.nextVersion(wf.id)
      });
    }
    await WorkflowCollaborator.upsert({
      workflowId: workflow.id,
      userId: "u2",
      role: "viewer",
      invitedBy: "u1"
    });
    await WorkflowShare.ensure({
      workflowId: workflow.id,
      role: "viewer",
      createdBy: "u1"
    });
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: project.id,
      name: "Board"
    });
    await DocumentCollaborator.upsert({
      documentType: "storyboard",
      documentId: board.id,
      userId: "u2",
      role: "editor",
      invitedBy: "u1"
    });
    await DocumentShare.ensure({
      documentType: "storyboard",
      documentId: board.id,
      role: "viewer",
      createdBy: "u1"
    });
    const cut = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: project.id,
      name: "Cut",
      fps: 30,
      width: 16,
      height: 9,
      duration_ms: 1,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    await TimelineSequenceVersion.snapshot(cut, { saveType: "manual" });

    expect(await Project.deleteOwned("u1", project.id)).toBe(true);

    // A deleted project's webhook must stop answering, and its version rows
    // hold full graph snapshots.
    expect(await TriggerRegistration.findByWorkflow(workflow.id)).toEqual([]);
    expect(await WorkflowVersion.listForWorkflow(workflow.id)).toEqual([]);
    expect(await WorkflowCollaborator.findFor(workflow.id, "u2")).toBeNull();
    expect(await WorkflowShare.listForWorkflow(workflow.id)).toEqual([]);
    expect(
      await DocumentCollaborator.listForDocument("storyboard", board.id)
    ).toEqual([]);
    expect(await DocumentShare.listForDocument("storyboard", board.id)).toEqual(
      []
    );
    expect(await TimelineSequenceVersion.listForTimeline(cut.id)).toEqual([]);

    // Another project's workflow keeps its trigger and history.
    expect(await TriggerRegistration.findByWorkflow(kept.id)).toHaveLength(1);
    expect(await WorkflowVersion.listForWorkflow(kept.id)).toHaveLength(1);
  });

  it("keeps a project's completed output separate from another project's upload", async () => {
    const projectA = await Project.create<Project>({
      user_id: "u1",
      name: "A"
    });
    const projectB = await Project.create<Project>({
      user_id: "u1",
      name: "B"
    });
    const output = await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: projectA.id
    });
    const upload = await Asset.create<Asset>({
      user_id: "u1",
      project_id: projectB.id,
      name: "B upload"
    });

    const [storedOutput, storedUpload] = await Promise.all([
      Prediction.find(output.id),
      Asset.find("u1", upload.id)
    ]);
    expect(storedOutput?.project_id).toBe(projectA.id);
    expect(storedUpload?.project_id).toBe(projectB.id);
    expect(storedOutput?.project_id).not.toBe(storedUpload?.project_id);
  });

  it("insertNew refuses to rewrite an id that already exists", async () => {
    const mine = await Project.create<Project>({
      id: "shared-id",
      user_id: "u1",
      name: "Mine"
    });
    expect(
      await Project.insertNew({
        id: "shared-id",
        user_id: "u2",
        name: "Theirs"
      })
    ).toBeNull();
    const row = await Project.findById("shared-id");
    expect(row?.user_id).toBe("u1");
    expect(row?.name).toBe("Mine");
    expect(row?.id).toBe(mine.id);
  });

  it("migrates loose resources to one Personal project and is restartable", async () => {
    const assigned = await Project.create<Project>({
      id: "assigned",
      user_id: "u1",
      name: "Assigned"
    });
    const loose = await Script.create<Script>({
      user_id: "u1",
      project_id: LOOSE_PROJECT_ID,
      name: "Loose"
    });
    const kept = await Script.create<Script>({
      user_id: "u1",
      project_id: assigned.id,
      name: "Kept"
    });
    const now = new Date().toISOString();
    await executeRaw(
      `INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) ` +
        `VALUES ('dangling', 'u1', 'missing-project', 'Dangling', '{"cast":[],"sections":[]}', '${now}', '${now}') RETURNING id`
    );

    const first = await Project.migrateToPersonal("u1");
    const second = await Project.migrateToPersonal("u1");
    expect(first.project.name).toBe(PERSONAL_PROJECT_NAME);
    expect(first.project.kind).toBe(PERSONAL_PROJECT_KIND);
    expect(second.project.id).toBe(first.project.id);
    expect(first.dangling).toBe(1);
    expect((await Script.findById(loose.id))?.project_id).toBe(
      first.project.id
    );
    expect((await Script.findById(kept.id))?.project_id).toBe(assigned.id);
    expect(await Project.listByUser("empty")).toEqual([]);
  });

  it("preparePersonal claims loose rows only when some exist", async () => {
    const loose = await Script.create<Script>({
      user_id: "u1",
      project_id: LOOSE_PROJECT_ID,
      name: "Loose"
    });
    expect(await Project.hasLooseRows("u1")).toBe(true);
    expect(await Project.hasLooseRows("u2")).toBe(false);

    const [a, b] = await Promise.all([
      Project.preparePersonal("u1"),
      Project.preparePersonal("u1")
    ]);
    expect(a.id).toBe(b.id);
    expect(a.kind).toBe(PERSONAL_PROJECT_KIND);
    expect((await Script.findById(loose.id))?.project_id).toBe(a.id);
    expect(await Project.hasLooseRows("u1")).toBe(false);

    // A user with nothing loose still gets a Personal project.
    const other = await Project.preparePersonal("u2");
    expect(other.kind).toBe(PERSONAL_PROJECT_KIND);
    expect(other.user_id).toBe("u2");
  });

  it("moves the library index items of the rows it claims", async () => {
    const loose = await Asset.create<Asset>({
      user_id: "u1",
      name: "marta.png",
      content_type: "image/png",
      project_id: LOOSE_PROJECT_ID
    });
    const now = new Date().toISOString();
    const item = (id: string, resource: string, user: string): string =>
      `INSERT INTO nodetool_search_items (id, user_id, project_id, resource_type, resource_id, kind, created_at, updated_at) ` +
      `VALUES ('${id}', '${user}', 'default', 'asset', '${resource}', 'image', '${now}', '${now}') RETURNING id`;
    await executeRaw(item("item-mine", loose.id, "u1"));
    await executeRaw(item("item-theirs", loose.id, "u2"));

    const { project } = await Project.migrateToPersonal("u1");

    const rows = (
      await executeRaw(
        `SELECT id, project_id FROM nodetool_search_items ORDER BY id`
      )
    ).rows as Array<{ id: string; project_id: string }>;
    expect(rows).toEqual([
      { id: "item-mine", project_id: project.id },
      { id: "item-theirs", project_id: "default" }
    ]);
  });

  it("leaves an assigned thread where it is, even when a project names it", async () => {
    const owner = await Project.create<Project>({
      id: "owner",
      user_id: "u1",
      name: "Owner"
    });
    const elsewhere = await Project.create<Project>({
      id: "elsewhere",
      user_id: "u1",
      name: "Elsewhere"
    });
    // The user moved this thread to `elsewhere`; `owner` still carries the
    // legacy pointer. The move is the decision, the stale pointer is not.
    const moved = await Thread.create<Thread>({
      user_id: "u1",
      project_id: elsewhere.id,
      title: "Moved"
    });
    const loose = await Thread.create<Thread>({
      user_id: "u1",
      project_id: LOOSE_PROJECT_ID,
      title: "Loose"
    });
    await owner.update({ thread_id: moved.id });
    const second = await Project.create<Project>({
      id: "second-owner",
      user_id: "u1",
      name: "Second owner"
    });
    await second.update({ thread_id: loose.id });

    await Project.migrateToPersonal("u1");

    expect((await Thread.find("u1", moved.id))?.project_id).toBe(elsewhere.id);
    // A loose thread a project names still gets restored to that project.
    expect((await Thread.find("u1", loose.id))?.project_id).toBe(second.id);
  });

  it("does not allow Personal to be deleted", async () => {
    const personal = await Project.ensurePersonal("u1");
    expect(await Project.deleteOwned("u1", personal.id)).toBe(false);
    expect(await Project.findById(personal.id)).not.toBeNull();
  });
});

describe("reassignProjectDocuments", () => {
  beforeEach(initProjectFixtures);

  it("moves every document kind out of a project, scoped to its owner", async () => {
    const mine = {
      storyboard: await Storyboard.create<Storyboard>(doc("u1")),
      script: await Script.create<Script>(doc("u1")),
      timeline: await TimelineSequence.create<TimelineSequence>(doc("u1")),
      sketch: await ImageDocument.create<ImageDocument>(doc("u1")),
      application: await Application.create<Application>(doc("u1")),
      jsScript: await JsScript.create<JsScript>(doc("u1"))
    };
    const theirs = await Script.create<Script>(doc("u2", "u2-p1"));

    expect(await reassignProjectDocuments("u1", "p1", LOOSE_PROJECT_ID)).toBe(
      6
    );

    expect((await Storyboard.findById(mine.storyboard.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect((await Script.findById(mine.script.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect(
      (await TimelineSequence.findById(mine.timeline.id))?.project_id
    ).toBe(LOOSE_PROJECT_ID);
    expect((await ImageDocument.findById(mine.sketch.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect((await Application.findById(mine.application.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect((await JsScript.findById(mine.jsScript.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect((await Script.findById(theirs.id))?.project_id).toBe("u2-p1");
  });
});

describe("Project.ensureThread", () => {
  beforeEach(() => initTestDb({ strictProjects: true }));

  it("creates the thread once and answers with the same id after", async () => {
    const project = await Project.create<Project>({
      user_id: "u1",
      name: "Aurora"
    });
    const first = await Project.ensureThread("u1", project.id);
    expect(first).toBeTruthy();

    const second = await Project.ensureThread("u1", project.id);
    expect(second).toBe(first);

    const thread = await Thread.find("u1", first!);
    expect(thread?.title).toBe("Aurora");
    const [threads] = await Thread.paginate("u1", { limit: 10 });
    expect(threads).toHaveLength(1);
  });

  it("answers nothing for a project the caller does not own", async () => {
    const project = await Project.create<Project>({
      user_id: "u2",
      name: "Someone else's"
    });
    expect(await Project.ensureThread("u1", project.id)).toBeNull();
  });
});

describe("project documents", () => {
  beforeEach(initProjectFixtures);

  it("gathers every table that carries the project id, newest first", async () => {
    // Saves stamp their own `updated_at`, so the order is creation order —
    // spaced out so the assertion is about the sort, not about clock ties.
    const tick = () => new Promise((resolve) => setTimeout(resolve, 2));
    await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: "p1",
      name: "Board"
    });
    await tick();
    await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: "p1",
      name: "Cut"
    });
    await tick();
    await Script.create<Script>({
      user_id: "u1",
      project_id: "p1",
      name: "VO"
    });
    // Another project and another user must not leak in.
    await Script.create<Script>({
      user_id: "u1",
      project_id: "p2",
      name: "Other"
    });
    await Script.create<Script>({
      user_id: "u2",
      project_id: "u2-p1",
      name: "Theirs"
    });

    const docs = await listProjectDocuments("u1", "p1");
    expect(docs.map((d) => [d.type, d.name])).toEqual([
      ["script", "VO"],
      ["timeline", "Cut"],
      ["storyboard", "Board"]
    ]);
  });
});

describe("document status", () => {
  it("counts a board's shots, stills and clips", () => {
    const status = storyboardStatus(
      storyboardDoc([
        shot("a", {
          keyframe: { type: "image", uri: "asset://1" },
          clip: { type: "video", uri: "asset://2" }
        }),
        shot("b", { keyframe: { type: "image", uri: "asset://3" } }),
        shot("c")
      ])
    );
    expect(status).toEqual({
      kind: "storyboard",
      shots: 3,
      stills: 2,
      clips: 1
    });
  });

  it("separates a voiced line from one whose take drifted", () => {
    const voice = { provider: "p", model: "m", voice: "v" };
    const doc: ScriptDocument = {
      cast: [{ id: "s1", name: "Narrator", voice }],
      sections: [
        {
          id: "sec",
          lines: [
            {
              id: "voiced",
              speakerId: "s1",
              text: "hello",
              currentTakeId: "t1",
              takes: [
                {
                  id: "t1",
                  assetId: "a1",
                  durationMs: 1000,
                  words: [],
                  textSnapshot: "hello",
                  voiceSnapshot: voice,
                  createdAt: "2026-01-01T00:00:00.000Z"
                }
              ]
            },
            {
              id: "stale",
              speakerId: "s1",
              text: "rewritten",
              currentTakeId: "t2",
              takes: [
                {
                  id: "t2",
                  assetId: "a2",
                  durationMs: 1000,
                  words: [],
                  textSnapshot: "the old words",
                  voiceSnapshot: voice,
                  createdAt: "2026-01-01T00:00:00.000Z"
                }
              ]
            },
            { id: "never", speakerId: "s1", text: "unvoiced", takes: [] }
          ]
        }
      ]
    };
    expect(scriptStatus(doc)).toEqual({
      kind: "script",
      lines: 3,
      voiced: 1,
      stale: 1
    });
  });

  it("reports a cut's size", () => {
    expect(timelineStatus(9, 30_000)).toEqual({
      kind: "timeline",
      clips: 9,
      durationMs: 30_000
    });
  });
});

describe("spend rollup", () => {
  const row = (over: Partial<SpendRow> = {}): SpendRow => ({
    cost: 1,
    ...over
  });

  it("routes a row by capability, then by node type, then to pipeline", () => {
    expect(
      spendCategory(row({ metadata: { capability: "text_to_image" } }))
    ).toBe("stills");
    expect(
      spendCategory(row({ metadata: { capability: "image_to_video" } }))
    ).toBe("clips");
    expect(
      spendCategory(row({ metadata: { capability: "reference_to_video" } }))
    ).toBe("clips");
    expect(
      spendCategory(row({ metadata: { capability: "text_to_speech" } }))
    ).toBe("voice");
    // An unpriced generation records its capability as the billing unit.
    expect(spendCategory(row({ billing_unit: "lip_sync" }))).toBe("clips");
    // A node-reported charge naming no capability is read off the node type.
    expect(
      spendCategory(
        row({ node_type: "fal.video.Kling", billing_unit: "seconds" })
      )
    ).toBe("clips");
    expect(
      spendCategory(
        row({ node_type: "fal.image.Flux", billing_unit: "megapixels" })
      )
    ).toBe("stills");
    expect(spendCategory(row({ node_type: "nodetool.agents.Agent" }))).toBe(
      "pipeline"
    );
  });

  it("counts an unpriced row instead of summing it as zero", () => {
    const spend = summarizeSpend([
      row({ cost: 1.28, metadata: { capability: "text_to_image" } }),
      row({ cost: 2.6, metadata: { capability: "image_to_video" } }),
      row({ cost: null, metadata: { capability: "image_to_video" } }),
      row({ cost: 0.19, metadata: { capability: "text_to_speech" } }),
      row({ cost: 0.05, node_type: "nodetool.agents.Agent" })
    ]);
    expect(spend.totalUsd).toBeCloseTo(4.12, 6);
    expect(spend.unpricedCount).toBe(1);
    expect(spend.byCategory).toEqual([
      { category: "stills", usd: 1.28, unpricedCount: 0 },
      { category: "clips", usd: 2.6, unpricedCount: 1 },
      { category: "voice", usd: 0.19, unpricedCount: 0 },
      { category: "pipeline", usd: 0.05, unpricedCount: 0 }
    ]);
  });
});

describe("summarizeProject", () => {
  beforeEach(initProjectFixtures);

  it("attaches each document's status and its share of the ledger", async () => {
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: "p1",
      name: "Board",
      document: JSON.stringify(
        storyboardDoc([
          shot("a", { keyframe: { type: "image", uri: "asset://1" } }),
          shot("b")
        ])
      )
    });
    await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: "p1",
      document_id: board.id,
      cost: 0.5,
      metadata: { capability: "text_to_image" }
    });
    // A charge on the project that names no document still counts in the total.
    await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: "p1",
      cost: 0.25,
      node_type: "nodetool.agents.Agent"
    });
    // Another project's row must not reach this one.
    await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: "p2",
      cost: 99
    });

    const summary = await summarizeProject("u1", "p1");
    expect(summary.documents).toHaveLength(1);
    expect(summary.documents[0]).toMatchObject({
      type: "storyboard",
      ref: board.id,
      spendUsd: 0.5,
      unpricedCount: 0,
      status: { kind: "storyboard", shots: 2, stills: 1, clips: 0 }
    });
    expect(summary.spend.totalUsd).toBeCloseTo(0.75, 6);
  });

  it("lists a workflow saved in the project, but not one elsewhere", async () => {
    const workflow = await Workflow.create<Workflow>({
      user_id: "u1",
      project_id: "p1",
      name: "Shout it"
    });
    await Workflow.create<Workflow>({
      user_id: "u1",
      project_id: "p2",
      name: "Other project"
    });

    const summary = await summarizeProject("u1", "p1");
    expect(summary.documents).toEqual([
      expect.objectContaining({
        type: "workflow",
        ref: workflow.id,
        name: "Shout it",
        status: null
      })
    ]);
  });
});

describe("summarizeProjectDocumentPage", () => {
  beforeEach(initProjectFixtures);

  const seedMixedProject = async (): Promise<void> => {
    for (let i = 0; i < 3; i += 1) {
      const board = await Storyboard.create<Storyboard>({
        user_id: "u1",
        project_id: "p1",
        name: `Board ${i}`,
        document: JSON.stringify(
          storyboardDoc([
            shot("a", { keyframe: { type: "image", uri: `asset://${i}` } }),
            shot("b")
          ])
        )
      });
      await Prediction.create<Prediction>({
        user_id: "u1",
        project_id: "p1",
        document_id: board.id,
        cost: 0.5 + i
      });
      await Prediction.create<Prediction>({
        user_id: "u1",
        project_id: "p1",
        document_id: board.id,
        cost: null
      });
    }
    await Script.create<Script>(doc("u1"));
    await ImageDocument.create<ImageDocument>({
      ...doc("u1"),
      thumbnail_asset_id: "thumb"
    });
    await Application.create<Application>(doc("u1"));
    await Workflow.create<Workflow>({ ...doc("u1"), name: "Flow" });
    await Asset.create<Asset>({
      user_id: "u1",
      project_id: "p1",
      name: "Notes.md",
      content_type: "text/markdown"
    });
    // Neither another project's documents nor another user's reach the page.
    await Storyboard.create<Storyboard>(doc("u1", "p2"));
    await Storyboard.create<Storyboard>(doc("u2", "u2-p1"));
  };

  it("pages the same cards the overview lists, in the same order", async () => {
    await seedMixedProject();
    const overview = await summarizeProject("u1", "p1");

    const pages = [];
    for (let offset = 0; offset < overview.documents.length; offset += 3) {
      const page = await summarizeProjectDocumentPage("u1", "p1", {
        offset,
        limit: 3
      });
      expect(page.total).toBe(overview.documents.length);
      expect(page.partial).toBe(false);
      pages.push(...page.documents);
    }

    expect(overview.documents).toHaveLength(8);
    expect(overview.documents.map((d) => d.type)).toContain("text");
    expect(pages).toEqual(overview.documents);
  });

  it("summarizeProjectList matches the overview for every project", async () => {
    await seedMixedProject();
    await Prediction.create<Prediction>({
      user_id: "u1",
      project_id: "p2",
      cost: 2,
      node_type: "fal.image.Flux"
    });
    const list = await summarizeProjectList("u1", ["p1", "p2", "empty"]);
    for (const projectId of ["p1", "p2"]) {
      const overview = await summarizeProject("u1", projectId);
      const summary = list.get(projectId);
      expect(summary?.documents).toEqual(overview.documents);
      expect(summary?.documentsPartial).toBe(overview.documentsPartial);
      expect(summary?.spend.byCategory).toEqual(overview.spend.byCategory);
      expect(summary?.spend.totalUsd).toBeCloseTo(overview.spend.totalUsd, 6);
      expect(summary?.spend.unpricedCount).toBe(overview.spend.unpricedCount);
      expect(summary?.entities).toEqual([]);
    }
    expect(list.get("empty")?.documents).toEqual([]);
    expect(list.get("empty")?.spend.totalUsd).toBe(0);
  });

  it("summarizeProjectList reads only the newest cards of a kind whole", async () => {
    for (let i = 0; i < LIST_CARDS_PER_TYPE + 2; i += 1) {
      await Storyboard.create<Storyboard>({
        user_id: "u1",
        project_id: "p1",
        name: `Board ${i}`,
        updated_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
        document: JSON.stringify(
          storyboardDoc([shot("a", { keyframe: { type: "image", uri: `asset://${i}` } })])
        )
      });
    }
    const summary = (await summarizeProjectList("u1", ["p1"])).get("p1");
    const boards = summary?.documents ?? [];
    expect(boards).toHaveLength(LIST_CARDS_PER_TYPE + 2);
    expect(boards.slice(0, LIST_CARDS_PER_TYPE).every((d) => d.status !== null)).toBe(true);
    expect(boards.slice(LIST_CARDS_PER_TYPE).every((d) => d.status === null)).toBe(true);
  });

  it("sums each card's spend, counting unpriced calls apart", async () => {
    await seedMixedProject();
    const page = await summarizeProjectDocumentPage("u1", "p1", {
      offset: 0,
      limit: 50
    });
    const boards = page.documents.filter((d) => d.type === "storyboard");
    expect(boards.map((d) => d.spendUsd).sort()).toEqual([0.5, 1.5, 2.5]);
    expect(boards.every((d) => d.unpricedCount === 1)).toBe(true);
  });

  it("adds a workflow's graph and a JS script's code, which the overview leaves out", async () => {
    const flow = await Workflow.create<Workflow>({
      ...doc("u1"),
      graph: { nodes: [{ id: "n1", type: "nodetool.text.Concat" }], edges: [] }
    });
    const script = await JsScript.create<JsScript>({
      ...doc("u1"),
      document: JSON.stringify({
        ...emptyJsScriptDocument(),
        code: "emit('out', 1);"
      })
    });
    const previewOf = (
      documents: Awaited<ReturnType<typeof summarizeProject>>["documents"],
      ref: string
    ) => documents.find((d) => d.ref === ref)?.preview;

    const page = await summarizeProjectDocumentPage("u1", "p1", {
      offset: 0,
      limit: 10
    });
    expect(previewOf(page.documents, flow.id)).toMatchObject({
      kind: "workflow",
      nodes: [{ type: "nodetool.text.Concat" }]
    });
    expect(previewOf(page.documents, script.id)).toEqual({
      kind: "code",
      lines: ["emit('out', 1);"]
    });
    const overview = await summarizeProject("u1", "p1");
    expect(previewOf(overview.documents, flow.id)).toBeNull();
    expect(previewOf(overview.documents, script.id)).toBeNull();
  });

  it("returns an empty page past the end, with the total intact", async () => {
    await seedMixedProject();
    const page = await summarizeProjectDocumentPage("u1", "p1", {
      offset: 40,
      limit: 4
    });
    expect(page.documents).toEqual([]);
    expect(page.total).toBe(8);
  });

  it("marks the listing partial when a table fills its cap", async () => {
    await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        Storyboard.create<Storyboard>({ ...doc("u1"), name: `Board ${i}` })
      )
    );
    const capped = await summarizeProjectDocumentPage(
      "u1",
      "p1",
      { offset: 0, limit: 10 },
      3
    );
    expect(capped).toMatchObject({ total: 3, partial: true });
    const whole = await summarizeProjectDocumentPage(
      "u1",
      "p1",
      { offset: 0, limit: 10 },
      4
    );
    expect(whole).toMatchObject({ total: 4, partial: false });
  });
});

describe("rollup limits", () => {
  beforeEach(initProjectFixtures);

  it(
    "sums ledger rows past the old 1000-row read, and says it is complete",
    // 1100 real inserts run ~7s on a loaded CI runner.
    { timeout: 30_000 },
    async () => {
      const rows = Array.from({ length: 1100 }, () =>
        Prediction.create<Prediction>({
          user_id: "u1",
          project_id: "p1",
          cost: 0.01,
          node_type: "nodetool.agents.Agent"
        })
      );
      await Promise.all(rows);

      const summary = await summarizeProject("u1", "p1");
      expect(summary.spend.totalUsd).toBeCloseTo(11, 6);
      expect(summary.spend.partial).toBe(false);
      expect(summary.documentsPartial).toBe(false);
    }
  );

  it("marks a capped read partial rather than reporting it as the whole total", () => {
    const spend = summarizeSpend([{ cost: 1 }], true);
    expect(spend.totalUsd).toBe(1);
    expect(spend.partial).toBe(true);
  });

  it("sums only up to the ledger cap and says the total is a lower bound", async () => {
    await Promise.all(
      Array.from({ length: 21 }, () =>
        Prediction.create<Prediction>({
          user_id: "u1",
          project_id: "p1",
          cost: 1,
          node_type: "nodetool.agents.Agent"
        })
      )
    );

    const capped = await summarizeProject("u1", "p1", { ledgerCap: 20 });
    expect(capped.spend.partial).toBe(true);
    expect(capped.spend.totalUsd).toBeCloseTo(20, 6);

    // One more row of room and the same ledger reads as complete — the flag
    // tracks the cap, not the row count.
    const whole = await summarizeProject("u1", "p1", { ledgerCap: 21 });
    expect(whole.spend.partial).toBe(false);
    expect(whole.spend.totalUsd).toBeCloseTo(21, 6);
  });

  it("marks the document read partial when a table fills its cap", async () => {
    await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        Storyboard.create<Storyboard>({
          user_id: "u1",
          project_id: "p1",
          name: `Board ${i}`
        })
      )
    );

    const capped = await summarizeProject("u1", "p1", { documentsPerType: 3 });
    expect(capped.documentsPartial).toBe(true);
    expect(capped.documents).toHaveLength(3);

    const whole = await summarizeProject("u1", "p1", { documentsPerType: 4 });
    expect(whole.documentsPartial).toBe(false);
    expect(whole.documents).toHaveLength(4);
  });

  it("keeps documents past the old 50-per-table cap", async () => {
    await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        Storyboard.create<Storyboard>({
          user_id: "u1",
          project_id: "p1",
          name: `Board ${i}`
        })
      )
    );
    const summary = await summarizeProject("u1", "p1");
    expect(summary.documents).toHaveLength(60);
    expect(summary.documentsPartial).toBe(false);
    expect(await listProjectDocuments("u1", "p1")).toHaveLength(60);
  });
});

describe("storyboardThumbnails", () => {
  it("takes the rendered stills in shot order, skipping the shots without one", () => {
    const thumbs = storyboardThumbnails(
      storyboardDoc([
        shot("a"),
        shot("b", { keyframe: { type: "image", uri: "asset://b" } }),
        shot("c", { keyframe: { type: "image", asset_id: "c" } })
      ])
    );
    expect(thumbs).toEqual([
      { uri: "asset://b", asset_id: null },
      { uri: undefined, asset_id: "c" }
    ]);
  });

  it("stops at the montage limit", () => {
    const shots = ["a", "b", "c", "d", "e"].map((id) =>
      shot(id, { keyframe: { type: "image", uri: `asset://${id}` } })
    );
    expect(storyboardThumbnails(storyboardDoc(shots))).toHaveLength(4);
  });
});

describe("document previews", () => {
  const voice = { provider: "p", model: "m", voice: "v" };
  const take = (id: string, textSnapshot: string) => ({
    id,
    assetId: `a-${id}`,
    durationMs: 1000,
    words: [],
    textSnapshot,
    voiceSnapshot: voice,
    createdAt: "2026-01-01T00:00:00.000Z"
  });

  it("excerpts a script's opening lines with the state its dots read", () => {
    const doc: ScriptDocument = {
      cast: [{ id: "s1", name: "Narrator", voice }],
      sections: [
        {
          id: "sec",
          lines: [
            {
              id: "l1",
              speakerId: "s1",
              text: "hello",
              currentTakeId: "t1",
              takes: [take("t1", "hello")]
            },
            {
              id: "l2",
              speakerId: "s1",
              text: "rewritten",
              currentTakeId: "t2",
              takes: [take("t2", "the old words")]
            },
            { id: "l3", speakerId: "s1", text: "unvoiced", takes: [] }
          ]
        }
      ]
    };
    expect(scriptPreview(doc).lines).toEqual([
      { speaker: "Narrator", text: "hello", state: "voiced" },
      { speaker: "Narrator", text: "rewritten", state: "stale" },
      { speaker: "Narrator", text: "unvoiced", state: "draft" }
    ]);
  });

  it("keeps a preview line's state in step with the status counts", () => {
    const doc: ScriptDocument = {
      cast: [],
      sections: [
        { id: "sec", lines: [{ id: "l1", text: "no voice", takes: [] }] }
      ]
    };
    expect(scriptPreview(doc).lines[0].state).toBe("draft");
    expect(scriptPreview(doc).lines[0].speaker).toBe("");
    expect(scriptStatus(doc).voiced).toBe(0);
  });

  it("lays a cut's clips out per track, in start order", () => {
    const tracks = [
      { id: "t2", name: "A1", type: "audio" as const, index: 1 },
      { id: "t1", name: "V1", type: "video" as const, index: 0 }
    ];
    const clips = [
      { trackId: "t1", startMs: 5_000, durationMs: 3_000 },
      { trackId: "t1", startMs: 0, durationMs: 5_000 },
      { trackId: "t2", startMs: 0, durationMs: 8_000 }
    ];
    expect(timelinePreview(tracks, clips, 8_000)).toEqual({
      kind: "timeline",
      durationMs: 8_000,
      frames: [],
      tracks: [
        {
          type: "video",
          name: "V1",
          clips: [
            { startMs: 0, durationMs: 5_000 },
            { startMs: 5_000, durationMs: 3_000 }
          ]
        },
        {
          type: "audio",
          name: "A1",
          clips: [{ startMs: 0, durationMs: 8_000 }]
        }
      ]
    });
  });

  it("keeps midi tracks and unnamed tracks in a parseable preview", () => {
    expect(
      timelinePreview(
        [
          { id: "midi", type: "midi", index: 0 },
          { id: "video", name: null, type: "video", index: 1 },
          { id: "legacy", name: "FX", type: "effect", index: 2 }
        ],
        [{ trackId: "midi", startMs: 0, durationMs: 1_000 }],
        1_000
      )
    ).toEqual({
      kind: "timeline",
      durationMs: 1_000,
      frames: [],
      tracks: [
        {
          type: "midi",
          name: "",
          clips: [{ startMs: 0, durationMs: 1_000 }]
        },
        { type: "video", name: "", clips: [] }
      ]
    });
  });

  it("spreads a cut's frames over its different pictures and skips the sound", () => {
    const clip = (
      index: number,
      assetId: string,
      mediaType: "video" | "image" | "audio" = "video"
    ) => ({
      trackId: "t1",
      startMs: index * 1_000,
      durationMs: 1_000,
      mediaType,
      status: "generated" as const,
      currentAssetId: assetId
    });
    const frames = timelinePreview(
      [],
      [
        ...Array.from({ length: 8 }, (_, i) => clip(i, `v${i}`)),
        clip(8, "v0"),
        clip(0, "music", "audio"),
        { ...clip(9, "unfinished"), status: "draft" as const }
      ].reverse(),
      10_000
    ).frames;
    expect(frames).toEqual([
      { asset_id: "v0" },
      { asset_id: "v2" },
      { asset_id: "v4" },
      { asset_id: "v6" }
    ]);
  });

  it("shows a board's planned shots only until it has a still", () => {
    const planned = storyboardDoc([shot("a", { action: "A door opens" })]);
    expect(storyboardPreview(planned)).toEqual({
      kind: "storyboard",
      shots: [{ text: "A door opens" }]
    });
    expect(
      storyboardPreview(
        storyboardDoc([
          shot("a"),
          shot("b", { keyframe: { type: "image", uri: "asset://k" } })
        ])
      )
    ).toBeNull();
    expect(storyboardPreview(storyboardDoc([]))).toBeNull();
  });

  it("reduces a graph to boxes and connections, with grouped nodes in place", () => {
    expect(
      workflowPreview({
        nodes: [
          {
            id: "g",
            type: "nodetool.workflows.base_node.Group",
            ui_properties: { position: { x: 100, y: 50 } }
          },
          {
            id: "a",
            type: "x.A",
            parent_id: "g",
            ui_properties: { position: { x: 10, y: 20 }, width: 200, height: 90 }
          },
          { id: "b", type: "x.B" }
        ],
        edges: [
          { source: "a", target: "b" },
          { source: "a", target: "gone" }
        ]
      })
    ).toEqual({
      kind: "workflow",
      nodes: [
        { type: "x.A", x: 110, y: 70, width: 200, height: 90 },
        { type: "x.B", x: 0, y: 0, width: 280, height: 160 }
      ],
      edges: [{ source: 0, target: 1 }]
    });
    expect(workflowPreview({ nodes: [], edges: [] })).toBeNull();
  });

  it("excerpts a script's first lines, and nothing for an empty body", () => {
    const preview = codePreview(`\n${"x".repeat(200)}\n${"y\n".repeat(40)}`);
    expect(preview?.lines).toHaveLength(12);
    expect(preview?.lines[0]).toHaveLength(80);
    expect(codePreview("  \n ")).toBeNull();
  });
});

describe("moveDocumentToProject", () => {
  beforeEach(initProjectFixtures);

  it("moves a document in and back out without touching updated_at", async () => {
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      name: "Board"
    });
    expect(board.project_id).toBe(LOOSE_PROJECT_ID);

    expect(
      await moveDocumentToProject("u1", "storyboard", board.id, "p1")
    ).toBe(true);
    const moved = await Storyboard.findById(board.id);
    expect(moved?.project_id).toBe("p1");
    // A move is not an edit: an open editor's compare-and-swap save must
    // still apply afterwards.
    expect(moved?.updated_at).toBe(board.updated_at);

    expect(
      await moveDocumentToProject(
        "u1",
        "storyboard",
        board.id,
        LOOSE_PROJECT_ID
      )
    ).toBe(true);
    expect((await Storyboard.findById(board.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
  });

  it("refuses another user's document and an id that does not exist", async () => {
    const theirs = await Script.create<Script>({
      user_id: "u2",
      name: "Theirs"
    });
    expect(await moveDocumentToProject("u1", "script", theirs.id, "p1")).toBe(
      false
    );
    expect((await Script.findById(theirs.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
    expect(
      await moveDocumentToProject("u1", "script", "no-such-id", "p1")
    ).toBe(false);
  });
});

describe("project entities", () => {
  beforeEach(initProjectFixtures);

  /** An entity is an image asset carrying the marker under this key. */
  const entityAsset = async (
    userId: string,
    name: string,
    over: Record<string, unknown> = {}
  ): Promise<Asset> => {
    const created = await Asset.create<Asset>({
      user_id: userId,
      name,
      content_type: "image/png",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name,
          descriptor: `${name}, in full`,
          tags: ["cast"]
        }
      },
      ...over
    });
    // Asset.beforeSave() stamps updated_at with now; apply explicit test
    // timestamps directly so ordering assertions are deterministic.
    if (typeof over["updated_at"] === "string") {
      await getPortableDb()
        .update(assets)
        .set({ updated_at: over["updated_at"] })
        .where(eq(assets.id, created.id));
      created.updated_at = over["updated_at"];
    }
    return created;
  };

  it("lists a project's entities and nobody else's", async () => {
    const mine = await entityAsset("u1", "Ada", { project_id: "p1" });
    await entityAsset("u1", "Loose");
    await entityAsset("u1", "Elsewhere", { project_id: "p2" });
    await entityAsset("u2", "Theirs", { project_id: "u2-p1" });
    // An untagged image in the project is not an entity.
    await Asset.create<Asset>({
      user_id: "u1",
      name: "Just a picture",
      content_type: "image/png",
      project_id: "p1"
    });

    const entities = await listProjectEntities("u1", "p1");
    expect(entities.map((entity) => entity.id)).toEqual([mine.id]);
    // The whole marker rides along, so the card and its editor need no second
    // fetch.
    expect(entities[0]).toMatchObject({
      kind: "character",
      name: "Ada",
      descriptor: "Ada, in full",
      tags: ["cast"]
    });
  });

  it("carries the entities into the project summary", async () => {
    await entityAsset("u1", "Ada", { project_id: "p1" });
    const summary = await summarizeProject("u1", "p1");
    expect(summary.entities.map((entity) => entity.name)).toEqual(["Ada"]);
    expect(summary.entitiesPartial).toBe(false);
  });

  it(
    "finds older entities after more than 500 newer ordinary images",
    { timeout: 30_000 },
    async () => {
      const older = await entityAsset("u1", "OlderHero", {
        project_id: "p1",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z"
      });
      // Also seed a plain image whose metadata text mentions the marker key without carrying a valid marker.
      await Asset.create<Asset>({
        user_id: "u1",
        name: "false-positive.png",
        content_type: "image/png",
        project_id: "p1",
        metadata: { prompt: 'mentions "nodetool_entity" in text' }
      });
      await Promise.all(
        Array.from({ length: 505 }, (_, i) =>
          Asset.create<Asset>({
            user_id: "u1",
            name: `ordinary-${i}.png`,
            content_type: "image/png",
            project_id: "p1"
          })
        )
      );

      const entities = await listProjectEntities("u1", "p1");
      expect(entities.map((entity) => entity.id)).toEqual([older.id]);

      const summary = await summarizeProject("u1", "p1");
      expect(summary.entities.map((entity) => entity.id)).toEqual([older.id]);
      expect(summary.entitiesPartial).toBe(false);
    }
  );

  it("marks entitiesPartial when a project has more entities than the cap", async () => {
    const names = ["A", "B", "C", "D"];
    for (let i = 0; i < names.length; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1 + i)).toISOString();
      await entityAsset("u1", names[i]!, {
        project_id: "p1",
        created_at: ts,
        updated_at: ts
      });
    }

    const capped = await summarizeProject("u1", "p1", { entitiesLimit: 3 });
    expect(capped.entitiesPartial).toBe(true);
    expect(capped.entities.map((entity) => entity.name)).toEqual(["D", "C", "B"]);

    const whole = await summarizeProject("u1", "p1", { entitiesLimit: 4 });
    expect(whole.entitiesPartial).toBe(false);
    expect(whole.entities).toHaveLength(4);
  });

  it("moves an entity in and back out of a project", async () => {
    const entity = await entityAsset("u1", "Ada");
    expect(entity.project_id).toBe(LOOSE_PROJECT_ID);

    expect(await moveDocumentToProject("u1", "entity", entity.id, "p1")).toBe(
      true
    );
    expect((await Asset.find("u1", entity.id))?.project_id).toBe("p1");

    expect(
      await moveDocumentToProject("u1", "entity", entity.id, LOOSE_PROJECT_ID)
    ).toBe(true);
    expect((await Asset.find("u1", entity.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
  });

  it("refuses an asset that is not an entity, and another user's", async () => {
    const plain = await Asset.create<Asset>({
      user_id: "u1",
      name: "Just a picture",
      content_type: "image/png"
    });
    expect(await moveDocumentToProject("u1", "entity", plain.id, "p1")).toBe(
      false
    );
    expect((await Asset.find("u1", plain.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );

    const theirs = await entityAsset("u2", "Theirs");
    expect(await moveDocumentToProject("u1", "entity", theirs.id, "p1")).toBe(
      false
    );
    expect((await Asset.find("u2", theirs.id))?.project_id).toBe(
      LOOSE_PROJECT_ID
    );
  });

  it("deletes a deleted project's entities", async () => {
    const project = await Project.create<Project>({
      user_id: "u1",
      name: "Aurora"
    });
    const entity = await entityAsset("u1", "Ada", { project_id: project.id });

    expect(await Project.deleteOwned("u1", project.id)).toBe(true);
    expect(await Asset.find("u1", entity.id)).toBeNull();
  });
});
