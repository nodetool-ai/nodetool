import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initTestDb,
  ModelObserver,
  Project,
  restoreDeletedDocument,
  setDocumentRetentionDays,
  TimelineSequence,
  Workflow
} from "@nodetool-ai/models";
import {
  ensureProjectFolder,
  resolveProjectWorkspace
} from "@nodetool-ai/execution/service";
import { createLocalWorkspace, setProjectFolderResolver } from "@nodetool-ai/runtime";
import { deleteProjectForUser } from "../src/project-delete.js";
import { reconcileDocumentFiles } from "../src/document-file-sync.js";
import { timelineFileAdapter } from "../src/timeline-file.js";
import { workflowFileAdapter } from "../src/workflow-file.js";

const USER = "user-soft-delete";

describe("project soft-delete document file cleanup", () => {
  let root: string;

  beforeEach(async () => {
    initTestDb();
    setDocumentRetentionDays(30);
    setProjectFolderResolver((projectId, userId) =>
      resolveProjectWorkspace(projectId, userId, { createMissing: false })
    );
    root = await mkdtemp(join(tmpdir(), "nodetool-project-delete-"));
  });

  afterEach(async () => {
    setDocumentRetentionDays(null);
    ModelObserver.clear();
    await rm(root, { recursive: true, force: true });
  });

  it("removes workflow and timeline files during soft-delete so restore keeps their original names without duplicating", async () => {
    const project = await Project.create<Project>({
      user_id: USER,
      name: "Film",
      kind: "project"
    });
    const folderRow = await ensureProjectFolder(project, { parentDir: root });
    const workspace = createLocalWorkspace(folderRow.path);

    const workflow = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: project.id,
      name: "Opening Scene",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });
    const timeline = await TimelineSequence.create<TimelineSequence>({
      user_id: USER,
      project_id: project.id,
      name: "Main Cut",
      fps: 30,
      width: 1920,
      height: 1080,
      duration_ms: 0,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });

    const wfPath = workflow.file_path!;
    const tlPath = timeline.file_path!;
    expect(wfPath).toBe("Workflows/Opening Scene.workflow.json");
    expect(tlPath).toBe("Timelines/Main Cut.timeline.json");
    expect(await workspace.exists(wfPath)).toBe(true);
    expect(await workspace.exists(tlPath)).toBe(true);

    const deleted = await deleteProjectForUser(USER, project.id);
    expect(deleted.outcome).toBe("deleted");
    if (deleted.outcome !== "deleted") return;
    expect(deleted.restorableUntil).toBeDefined();

    // Document files must be removed while the project is soft-deleted.
    expect(await workspace.exists(wfPath)).toBe(false);
    expect(await workspace.exists(tlPath)).toBe(false);

    const restored = await restoreDeletedDocument(USER, "project", project.id);
    expect(restored.outcome).toBe("restored");

    const restoredWorkflow = await Workflow.get<Workflow>(workflow.id);
    const restoredTimeline = await TimelineSequence.findById(timeline.id);
    expect(restoredWorkflow?.file_path).toBe(wfPath);
    expect(restoredTimeline?.file_path).toBe(tlPath);
    expect(await workspace.exists(wfPath)).toBe(true);
    expect(await workspace.exists(tlPath)).toBe(true);

    const workflowFiles = (await workspace.list("Workflows")).map((entry) => entry.path);
    const timelineFiles = (await workspace.list("Timelines")).map((entry) => entry.path);
    expect(workflowFiles).toEqual([wfPath]);
    expect(timelineFiles).toEqual([tlPath]);

    // Reconciling after restore must not create duplicate rows.
    await reconcileDocumentFiles([workflowFileAdapter, timelineFileAdapter], project.id, USER);
    expect((await Workflow.listForProjects(USER, [project.id])).map((row) => row.id)).toEqual([workflow.id]);
    expect((await TimelineSequence.listForProjects(USER, [project.id])).map((row) => row.id)).toEqual([timeline.id]);
  });

  it("removes remaining document files when retrying a soft-delete after a partial failure", async () => {
    const project = await Project.create<Project>({
      user_id: USER,
      name: "Retry Film",
      kind: "project"
    });
    const folderRow = await ensureProjectFolder(project, { parentDir: root });
    const workspace = createLocalWorkspace(folderRow.path);

    const first = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: project.id,
      name: "First",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });
    const second = await Workflow.create<Workflow>({
      user_id: USER,
      project_id: project.id,
      name: "Second",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });

    const originalDeleteOwned = Workflow.deleteOwned.bind(Workflow);
    let calls = 0;
    const spy = vi.spyOn(Workflow, "deleteOwned").mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error("interrupted");
      return originalDeleteOwned(...args);
    });
    await expect(deleteProjectForUser(USER, project.id)).rejects.toThrow("interrupted");
    spy.mockRestore();

    // Retry finds the project already tombstoned and still removes the second workflow's file.
    const retried = await deleteProjectForUser(USER, project.id);
    expect(retried.outcome).toBe("deleted");
    expect(await workspace.exists(first.file_path!)).toBe(false);
    expect(await workspace.exists(second.file_path!)).toBe(false);
  });
});
