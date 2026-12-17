// A migrated NodeTool database for the daemon suites: two users, each with a
// workspace folder, a project and timelines.
//   node make-daemon-fixture.mjs <database> <root> [count]
// Prints {database, users: {"1": {...}, "2": {...}}}, each with
// {folder, workspaceId, projectId, assetId, timelines: [{id, updatedAt}]}.
// With count 0 it only migrates and prints {database, users: {}}.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Asset, Project, TimelineSequence, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";

const [database, root, countArg] = process.argv.slice(2);
const count = Number.parseInt(countArg ?? "2", 10);
mkdirSync(root, { recursive: true });
await migrateSqliteDb(database);
initDb(database);
const users = {};
if (count > 0) {
  for (const userId of ["1", "2"]) {
    const folder = join(root, `project-${userId}`);
    mkdirSync(folder, { recursive: true });
    const workspace = await Workspace.create({ user_id: userId, name: `Fixture ${userId}`, path: folder });
    const project = await Project.insertNew({ user_id: userId, name: `Fixture ${userId}`, workspace_id: workspace.id });
    const timelines = [];
    for (let i = 0; i < count; i += 1) {
      const tl = await TimelineSequence.create({ user_id: userId, project_id: project.id, name: `Timeline ${i + 1}` });
      timelines.push({ id: tl.id, updatedAt: tl.updated_at });
    }
    const assetId = randomUUID().replaceAll("-", "");
    await Asset.insertNew({
      id: assetId, user_id: userId, project_id: project.id, parent_id: null, name: "pixel.png",
      content_type: "image/png", workspace_path: "pixel.png", size: 1, metadata: null, content_hash: null,
    });
    users[userId] = { folder, workspaceId: workspace.id, projectId: project.id, assetId, timelines };
  }
}
await closeDb();
console.log(JSON.stringify({ database, users }));
