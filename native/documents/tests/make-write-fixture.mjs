// A migrated NodeTool database with one project, its folder and an empty
// timeline in it, for the local Documents tests.
//   node make-write-fixture.mjs <database> <projectFolder> <userId>
// Prints {database, folder, userId, projectId, timelineId, updatedAt}.
import { mkdirSync } from "node:fs";
import { Project, TimelineSequence, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";

const [database, folder, userId] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
await migrateSqliteDb(database);
initDb(database);
const workspace = await Workspace.create({ user_id: userId, name: "Write fixture", path: folder });
const project = await Project.insertNew({ user_id: userId, name: "Write fixture", workspace_id: workspace.id });
const timeline = await TimelineSequence.create({ user_id: userId, project_id: project.id, name: "Write fixture" });
await closeDb();
console.log(JSON.stringify({ database, folder, userId, projectId: project.id, timelineId: timeline.id, updatedAt: timeline.updated_at }));
