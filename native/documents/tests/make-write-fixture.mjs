// A migrated NodeTool database with one project, its folder, an empty
// timeline, an empty workflow and a native game in it, for the local Documents tests.
//   node make-write-fixture.mjs <database> <projectFolder> <userId>
// Prints {database, folder, userId, projectId, timelineId, updatedAt, timelines,
// gameId, workflowId, workflowUpdatedAt, threadId, imageAssetId, entityId}.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asset, Game, Project, Thread, TimelineSequence, Workflow, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";
import { nativeGameDocument } from "@nodetool-ai/protocol/native-game";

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
// A native game at revision 0: a games row plus its source in the project folder.
const gameId = randomUUID().replace(/-/g, "");
const source = JSON.stringify(nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: gameId,
  revision: 0, title: "Write fixture game", initialSceneId: "scene", scenes: [{ id: "scene" }] }));
const digest = createHash("sha256").update(source).digest("hex");
mkdirSync(join(folder, "games", gameId, "native"), { recursive: true });
writeFileSync(join(folder, "games", gameId, "native", `${digest}.json`), source);
await Game.insertNew({ id: gameId, userId, projectId: project.id, workspaceId: workspace.id, name: "Write fixture game", revision: "0", draftVersionId: digest });
const workflow = await Workflow.create({
  user_id: userId,
  project_id: project.id,
  name: "Write fixture workflow",
  access: "private",
  graph: { nodes: [], edges: [] },
});
const thread = await Thread.create({ user_id: userId, project_id: "default", title: "Write fixture" });
// The rows of the entity writes: an image to make an entity of, and an entity
// to change and remove. The workflow above is also the one to delete.
const image = await Asset.create({ user_id: userId, project_id: "default", name: "prop.png", content_type: "image/png" });
const entity = await Asset.create({
  user_id: userId,
  project_id: "default",
  name: "style.png",
  content_type: "image/png",
  metadata: { nodetool_entity: { kind: "style", name: "Write fixture style", descriptor: "flat colours" } },
});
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
    gameId,
    workflowId: workflow.id,
    workflowUpdatedAt: workflow.updated_at,
    threadId: thread.id,
    imageAssetId: image.id,
    entityId: entity.id,
  }),
);
