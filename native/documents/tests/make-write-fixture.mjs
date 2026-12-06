// A migrated NodeTool database with one project, its folder, an empty
// timeline and an empty workflow in it, for the local Documents tests.
//   node make-write-fixture.mjs <database> <projectFolder> <userId>
// Prints {database, folder, userId, projectId, timelineId, updatedAt,
// workflowId, workflowUpdatedAt, threadId}.
import { mkdirSync } from "node:fs";
import { Project, Thread, TimelineSequence, Workflow, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";

const [database, folder, userId, countArg] = process.argv.slice(2);
const count = Math.max(1, Number.parseInt(countArg ?? "1", 10) || 1);
mkdirSync(folder, { recursive: true });
await migrateSqliteDb(database);
initDb(database);
const workspace = await Workspace.create({ user_id: userId, name: "Write fixture", path: folder });
const project = await Project.insertNew({ user_id: userId, name: "Write fixture", workspace_id: workspace.id });
const timelines = [];
for (let i = 0; i < count; i += 1) {
  const name = i === 0 ? "Write fixture" : `Write fixture ${i + 1}`;
  const tl = await TimelineSequence.create({ user_id: userId, project_id: project.id, name });
  timelines.push({ id: tl.id, updatedAt: tl.updated_at });
}
const workflow = await Workflow.create({
  user_id: userId,
  project_id: project.id,
  name: "Write fixture workflow",
  access: "private",
  graph: { nodes: [], edges: [] },
});
const thread = await Thread.create({ user_id: userId, project_id: "default", title: "Write fixture" });
await closeDb();
console.log(
  JSON.stringify({
    database,
    folder,
    userId,
    projectId: project.id,
    timelineId: timelines[0].id,
    updatedAt: timelines[0].updatedAt,
    timelines,
    workflowId: workflow.id,
    workflowUpdatedAt: workflow.updated_at,
    threadId: thread.id,
  }),
);
