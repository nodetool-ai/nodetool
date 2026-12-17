// A migrated NodeTool database for tst_daemon_grants: one user with two
// projects, A and B. Each project has a timeline, a workflow, a thread with one
// message, and assets. B has more and newer assets than A, so an unscoped page
// fills with rows of B.
//   node make-grants-fixture.mjs <database> <root>
// Prints {database, userId, a: {...}, b: {...}}, each project with
// {projectId, folder, timeline: {id, updatedAt}, workflow: {id, updatedAt}, jsscript: {id, updatedAt},
// application: {id, updatedAt}, threadId, messageId, assetIds}.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Application, Asset, JsScript, Message, Project, Thread, TimelineSequence, Workflow, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";

const [database, root] = process.argv.slice(2);
const userId = "1";
mkdirSync(root, { recursive: true });
await migrateSqliteDb(database);
initDb(database);
const out = { database, userId };
for (const [key, assetCount] of [["a", 3], ["b", 30]]) {
  const folder = join(root, `project-${key}`);
  mkdirSync(folder, { recursive: true });
  const workspace = await Workspace.create({ user_id: userId, name: `Grants ${key}`, path: folder });
  const project = await Project.insertNew({ user_id: userId, name: `Grants ${key}`, workspace_id: workspace.id });
  const timeline = await TimelineSequence.create({ user_id: userId, project_id: project.id, name: `Timeline ${key}` });
  const workflow = await Workflow.create({ user_id: userId, project_id: project.id, name: `Workflow ${key}`, graph: { nodes: [], edges: [] } });
  const jsscript = await JsScript.create({ user_id: userId, project_id: project.id, name: `Script ${key}` });
  const application = await Application.create({ user_id: userId, project_id: project.id, name: `App ${key}` });
  const thread = await Thread.create({ user_id: userId, project_id: project.id, title: `Thread ${key}` });
  const message = await Message.create({ user_id: userId, thread_id: thread.id, role: "user", content: `hello ${key}` });
  const assetIds = [];
  for (let i = 0; i < assetCount; i += 1) {
    const id = randomUUID().replaceAll("-", "");
    await Asset.insertNew({
      id, user_id: userId, project_id: project.id, parent_id: userId, name: `${key}-${i}.png`,
      content_type: "image/png", workspace_path: `${key}-${i}.png`, size: 1, metadata: null, content_hash: null,
    });
    assetIds.push(id);
  }
  out[key] = {
    projectId: project.id, folder,
    timeline: { id: timeline.id, updatedAt: timeline.updated_at },
    workflow: { id: workflow.id, updatedAt: workflow.updated_at },
    jsscript: { id: jsscript.id, updatedAt: jsscript.updated_at },
    application: { id: application.id, updatedAt: application.updated_at },
    threadId: thread.id, messageId: message.id, assetIds,
  };
}
await closeDb();
console.log(JSON.stringify(out));
