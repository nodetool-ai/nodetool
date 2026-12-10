/**
 * A save that moves a workflow to another project commits, and the server
 * stops before phase 3 removes the file from the source project. The retry
 * with the same mutation id replays, and the replay removes that file.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ModelObserver,
  Workflow,
  Workspace as WorkspaceRow,
  initTestDb,
  setWorkflowFileSync
} from "@nodetool-ai/models";
import { workspaceFromRow } from "@nodetool-ai/execution/service";
import { documentFileSync } from "@nodetool-ai/project-services/document-file-sync";
import { workflowFileAdapter } from "@nodetool-ai/project-services/workflow-file";
import { saveWorkflow } from "../src/lib/workflow-service.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const USER = "1";
const ID = "a".repeat(32);
const MUTATION = "2".repeat(32);
const graph = { nodes: [], edges: [] };

let folders: ProjectFolderFixture;
/** While set, the file sync after a commit does nothing, as after a crash. */
let crashed = false;

function crashableSync() {
  const sync = documentFileSync(workflowFileAdapter);
  return {
    ...sync,
    saved: async (...args: Parameters<typeof sync.saved>) => {
      if (!crashed) await sync.saved(...args);
    }
  };
}

async function workflowFiles(row: WorkspaceRow): Promise<string[]> {
  const workspace = workspaceFromRow(row);
  if (!workspace) throw new Error("no workspace for row");
  const entries = await workspace.list("Workflows").catch(() => []);
  return entries.map((entry) => entry.path).sort();
}

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER]);
  crashed = false;
  setWorkflowFileSync(crashableSync());
});

afterEach(async () => {
  setWorkflowFileSync(documentFileSync(workflowFileAdapter));
  ModelObserver.clear();
  await folders.cleanup();
});

describe("a replayed project move", () => {
  it("removes the file the move left in the source project", async () => {
    const a = await projectWithFolder(USER, "Film A");
    const b = await projectWithFolder(USER, "Film B");
    await saveWorkflow(USER, ID, { name: "Fox", graph, project_id: a.project.id });
    expect(await workflowFiles(a.folder)).toEqual(["Workflows/Fox.workflow.json"]);

    // The move commits, and phase 3 never runs.
    crashed = true;
    const move = { name: "Fox", graph, project_id: b.project.id, mutation_id: MUTATION };
    expect((await saveWorkflow(USER, ID, move)).replayed).toBe(false);
    crashed = false;
    expect(await workflowFiles(a.folder)).toEqual(["Workflows/Fox.workflow.json"]);

    expect((await saveWorkflow(USER, ID, move)).replayed).toBe(true);

    expect(await workflowFiles(a.folder)).toEqual([]);
    expect(await workflowFiles(b.folder)).toEqual(["Workflows/Fox.workflow.json"]);
    const stored = await Workflow.get<Workflow>(ID);
    expect(stored).toMatchObject({
      project_id: b.project.id,
      file_path: "Workflows/Fox.workflow.json"
    });
  });
});
