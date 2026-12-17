// The golden cases of the row writes of the daemon (daemon.md 7.6, guest
// removal step A3): threads.*, messages.create, workflows.create and remove,
// entities.*, projects.update and projects.remove. The expected values come
// from document-services, the models and project-services, never from the daemon.
//   node make-row-writes-fixtures.mjs --seed <database> <root>
//     A migrated database with the stored rows of every case. Prints {marks, home}.
//   node make-row-writes-fixtures.mjs --write
//     Runs each step through TypeScript and writes fixtures/native-store/row-writes.json.
//   node make-row-writes-fixtures.mjs --check
//     Fails when that file differs from what TypeScript answers now.
//   node make-row-writes-fixtures.mjs --interop <database> '<{userId, threadId, workflowId, entityId, projectId, removedProjectId}>'
//     document-services on a folder the daemon wrote: reads each row.
// A step that the design lets differ carries `nativeDiffers` and the `native` expectation.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const FILE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "native-store", "row-writes.json");
export const USER = "1";
const OTHER = "2";
const hex = (char) => char.repeat(32);
const emptyGraph = { nodes: [], edges: [] };
const graph = { nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "a" }, extra: 1 }], edges: [] };
const scoped = (...projects) => ({ scope: { projects } });

// Each step: {method, input, user?, save?}. `save` names the reply, so a later
// input reaches a field of it as "@{name.field}". "@a" and the other marks name seeded rows.
export const SCENARIOS = [
  { name: "thread-create", steps: [
    { method: "threads.create", input: { title: "Chat" }, save: "t" },
    { method: "threads.create", input: {} },
    { method: "threads.create", input: { project_id: "personal:1", kind: "create", title: "Takes" } },
    { method: "threads.create", input: { project_id: "@a", workflow_id: "wf-1", title: "In a" } },
    { method: "threads.create", input: { project_id: "@a", workflow_id: null } },
    { method: "threads.create", input: { project_id: hex("0") } },
    { method: "threads.create", input: { project_id: "@otherProject" } },
    { method: "threads.create", input: { project_id: "@deleted" } },
    { method: "threads.create", input: { kind: "voice" } },
    { method: "threads.create", input: { title: 5 } },
    { method: "threads.create", input: { title: "x", ...scoped("@a") } },
    { method: "threads.create", input: { title: "x", project_id: "@a", ...scoped("@a") } },
    { method: "threads.create", input: { title: "x", ...scoped("personal:1") } },
    { method: "threads.create", input: { title: "x", scope: { projects: 5 } } }] },
  { name: "thread-update", steps: [
    { method: "threads.create", input: { title: "Before" }, save: "t" },
    { method: "threads.update", input: { id: "@{t.id}", title: "After" } },
    { method: "threads.update", input: { id: "@{t.id:12}", title: "By prefix" } },
    { method: "threads.update", input: { id: "@{t.id}", title: "" } },
    { method: "threads.update", input: { id: "@{t.id}" } },
    { method: "threads.update", input: { id: hex("0"), title: "x" } },
    { method: "threads.update", input: { id: "@otherThread", title: "x" } },
    { method: "threads.update", input: { id: "@{t.id}", title: "x", ...scoped("@a") } },
    { method: "threads.update", input: { id: "@threadA", title: "Scoped", ...scoped("@a") } },
    { method: "threads.update", input: { id: "@threadDeleted", title: "x" } }] },
  { name: "message-create", steps: [
    { method: "threads.create", input: { title: "Talk", project_id: "@a" }, save: "t" },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "hello", id: hex("7") } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "again", id: hex("7") } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "short id", id: "abc" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "taken", id: "@otherMessage" } },
    { method: "messages.create", input: {
      thread_id: "@{t.id:12}", role: "assistant", name: "bot", content: [{ type: "text", text: "hi" }], provider: "fake", model: "m",
      tool_calls: [{ id: "c1", name: "f", args: { b: 1, a: 2 } }], workflow_id: "wf-1" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "tool", content: { z: 1, a: [1, 2] }, tool_call_id: "c1" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: null, name: null, provider: null, tool_calls: null } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "é\n\"quoted\" 😀" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "", content: "x" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", content: "x" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: 5 } },
    { method: "messages.create", input: { thread_id: hex("0"), role: "user", content: "x" } },
    { method: "messages.create", input: { thread_id: "@otherThread", role: "user", content: "x" } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "x", ...scoped("@b") } },
    { method: "messages.create", input: { thread_id: "@{t.id}", role: "user", content: "in scope", ...scoped("@a") } }] },
  { name: "message-auto-thread", steps: [
    { method: "messages.create", input: { role: "user", content: "first", workflow_id: "wf-2" } },
    { method: "messages.create", input: { thread_id: "", role: "user", content: "empty thread id" } },
    { method: "messages.create", input: { role: "user", content: "x", ...scoped("@a") } },
    { method: "messages.create", input: { role: "user", content: "x", ...scoped("personal:1") } }] },
  { name: "message-ensure-thread", steps: [
    { method: "messages.create", input: { thread_id: hex("8"), ensure_thread: true, role: "user", content: "new", workflow_id: "wf-3" } },
    { method: "messages.create", input: { thread_id: hex("8"), ensure_thread: true, role: "assistant", content: "same thread" } },
    { method: "messages.create", input: { thread_id: "not-an-id", ensure_thread: true, role: "user", content: "x" } },
    { method: "messages.create", input: { thread_id: "@otherThread", ensure_thread: true, role: "user", content: "x" } },
    { method: "messages.create", input: { thread_id: hex("9"), ensure_thread: true, role: "user", content: "x", ...scoped("@a") } },
    { method: "messages.create", input: { thread_id: hex("9"), ensure_thread: false, role: "user", content: "x" } },
    { method: "messages.create", input: { thread_id: "@threadA", ensure_thread: true, role: "user", content: "x", ...scoped("@b") } }] },
  { name: "thread-remove", steps: [
    { method: "threads.remove", input: { id: "@otherThread" } },
    { method: "threads.remove", input: { id: "@threadFull", ...scoped("@b") } },
    { method: "threads.remove", input: { id: "@threadFull" } },
    { method: "threads.remove", input: { id: "@threadFull" } },
    { method: "threads.remove", input: { id: "" } },
    { method: "threads.create", input: { title: "Gone" }, save: "t" },
    { method: "threads.remove", input: { id: "@{t.id:12}" } }] },
  { name: "workflow-create", steps: [
    { method: "workflows.create", input: { name: "Minimal", graph: emptyGraph }, save: "w" },
    { method: "workflows.create", input: {
      name: "Full", graph, project_id: "@a", tool_name: "tool", package_name: "pkg", path: "p/x", tags: ["a", "b"], description: "d",
      thumbnail: "t", thumbnail_url: "u", access: "public", settings: { z: 1, a: 2 }, run_mode: "chat", html_app: "<p/>",
      app_doc: { v: 1 }, from_example_name: "ignored" } },
    { method: "workflows.create", input: { name: "Odd access", graph: emptyGraph, access: "team", tags: null, description: null, run_mode: null } },
    { method: "workflows.create", input: { name: "Personal", graph: emptyGraph, project_id: "personal:1" } },
    { method: "workflows.create", input: { name: "No graph" } },
    { method: "workflows.create", input: { name: "Null graph", graph: null } },
    { method: "workflows.create", input: { name: "No edges", graph: { nodes: [] } } },
    { method: "workflows.create", input: { name: "Bad node", graph: { nodes: [{ id: 5 }], edges: [] } } },
    { method: "workflows.create", input: { graph: emptyGraph } },
    { method: "workflows.create", input: { name: "", graph: emptyGraph } },
    { method: "workflows.create", input: { name: "Missing project", graph: emptyGraph, project_id: hex("0") } },
    { method: "workflows.create", input: { name: "Outside", graph: emptyGraph, project_id: "@b", ...scoped("@a") } },
    { method: "workflows.create", input: { name: "Loose outside", graph: emptyGraph, ...scoped("@a") } },
    { method: "workflows.create", input: { name: "Inside", graph: emptyGraph, project_id: "@a", ...scoped("@a") } }] },
  { name: "workflow-remove", steps: [
    { method: "workflows.remove", input: { id: "@otherWorkflow" } },
    { method: "workflows.remove", input: { id: "@workflowA", ...scoped("@b") } },
    { method: "workflows.remove", input: { id: "@workflowA", ...scoped("@a") } },
    { method: "workflows.remove", input: { id: "@workflowA" } },
    { method: "workflows.remove", input: { id: "" } },
    { method: "workflows.create", input: { name: "Short lived", graph: emptyGraph }, save: "w" },
    { method: "workflows.remove", input: { id: "@{w.id:12}" } }] },
  { name: "entity-upsert", steps: [
    { method: "entities.upsert", input: { kind: "prop", name: "Cube", descriptor: "a red cube", imageAssetId: "@img1" } },
    // The same name again lands on the first row, and the new picture is a swap.
    { method: "entities.upsert", input: {
      kind: "prop", name: "  cube ", descriptor: "a blue cube", imageAssetId: "@img2", description: "long", tags: ["x", "y"], voiceId: "v1",
      source: { workflow_id: "wf", key: " sku-9 " } } },
    { method: "entities.upsert", input: { kind: "prop", name: "Cube", descriptor: "voice gone", imageAssetId: "@img1", voiceId: null } },
    // A key finds the row of an earlier run, whatever its name.
    { method: "entities.upsert", input: { kind: "location", name: "Renamed hero", descriptor: "by key", imageAssetId: "@img3", source: { key: "sku-1" } } },
    // A caller with a key never lands on a row with another key.
    { method: "entities.upsert", input: { kind: "character", name: "Hero B", descriptor: "second sku", imageAssetId: "@img2", source: { key: "sku-2" } } },
    // A keyless row with the same name becomes the keyed run's.
    { method: "entities.upsert", input: { kind: "style", name: "Plain", descriptor: "claimed", imageAssetId: "@img3", source: { key: "sku-3" } } },
    { method: "entities.upsert", input: { kind: "prop", name: "Scoped search", descriptor: "d", imageAssetId: "@imgB", projectId: "@b" } },
    { method: "entities.upsert", input: { kind: "prop", name: "Moved", descriptor: "d", imageAssetId: "@imgLoose", projectId: "@b" } },
    { method: "entities.upsert", input: { kind: "prop", name: "File stays", descriptor: "d", imageAssetId: "@imgFile", projectId: "@a" } },
    { method: "entities.upsert", input: { kind: "prop", name: "File moves", descriptor: "d", imageAssetId: "@imgFile", projectId: "@b" } },
    { method: "entities.upsert", input: { kind: "prop", name: "Missing project", descriptor: "d", imageAssetId: "@img4", projectId: hex("0") } },
    { method: "entities.upsert", input: { kind: "prop", name: "Text", descriptor: "d", imageAssetId: "@text" } },
    { method: "entities.upsert", input: { kind: "prop", name: "Missing", descriptor: "d", imageAssetId: hex("0") } },
    { method: "entities.upsert", input: { kind: "prop", name: "Theirs", descriptor: "d", imageAssetId: "@otherAsset" } },
    { method: "entities.upsert", input: { kind: "style", name: "Preset", descriptor: "d", imageAssetId: "@preset" } },
    { method: "entities.upsert", input: { kind: "vehicle", name: "Car", descriptor: "d", imageAssetId: "@img1" } },
    { method: "entities.upsert", input: { kind: "prop", name: "", descriptor: "d", imageAssetId: "@img1" } },
    { method: "entities.upsert", input: { kind: "prop", name: "No descriptor", imageAssetId: "@img1" } },
    { method: "entities.upsert", input: { kind: "prop", name: "Bad tags", descriptor: "d", imageAssetId: "@img1", tags: [1] } },
    { method: "entities.upsert", input: { kind: "prop", name: "Limited", descriptor: "d", imageAssetId: "@img4", ...scoped("@a") } },
    { method: "entities.upsert", input: { kind: "prop", name: "Outside", descriptor: "d", imageAssetId: "@imgB", projectId: "@b", ...scoped("@a") } },
    { method: "entities.upsert", input: { kind: "prop", name: "Target outside", descriptor: "d", imageAssetId: "@img4", projectId: "@b", ...scoped("@a") } },
    { method: "entities.upsert", input: { kind: "prop", name: "Inside", descriptor: "d", imageAssetId: "@img4", projectId: "@a", ...scoped("@a") } },
    { method: "entities.upsert", input: { kind: "prop", name: "By prefix", descriptor: "d", imageAssetId: "@img5:12" } }] },
  { name: "entity-update", steps: [
    { method: "entities.update", input: { id: "@entity", descriptor: "changed" } },
    { method: "entities.update", input: { id: "@entity:12", name: "Hero II", kind: "location", description: "desc", tags: [], voiceId: "v2", source: { key: "sku-1b" } } },
    { method: "entities.update", input: { id: "@entity", voiceId: null } },
    { method: "entities.update", input: { id: "@entity", imageAssetId: "@img2" } },
    { method: "entities.update", input: { id: "@entity", name: "Kept swap" } },
    { method: "entities.update", input: { id: "@entity", imageAssetId: "@entity" } },
    { method: "entities.update", input: { id: "@entity", imageAssetId: hex("0") } },
    { method: "entities.update", input: { id: "@entity", imageAssetId: "@text" } },
    { method: "entities.update", input: { id: "@entity", projectId: "@b" } },
    { method: "entities.update", input: { id: "@entityFile", projectId: "@b" } },
    { method: "entities.update", input: { id: "@oddEntity", descriptor: "odd marker kept" } },
    { method: "entities.update", input: { id: "@img6", name: "Not an entity" } },
    { method: "entities.update", input: { id: hex("0"), name: "x" } },
    { method: "entities.update", input: { id: "@otherAsset", name: "x" } },
    { method: "entities.update", input: { id: "@preset", name: "x" } },
    { method: "entities.update", input: { id: "@entity", kind: "vehicle" } },
    { method: "entities.update", input: { name: "no id" } },
    { method: "entities.update", input: { id: "@entityB", name: "x", ...scoped("@a") } },
    { method: "entities.update", input: { id: "@entityB", name: "x", projectId: "@a", ...scoped("@b") } },
    { method: "entities.update", input: { id: "@entityB", imageAssetId: "@img2", ...scoped("@b") } },
    { method: "entities.update", input: { id: "@entityB", name: "In scope", ...scoped("@b") } }] },
  { name: "entity-remove", steps: [
    { method: "entities.remove", input: { id: "@entityGone", ...scoped("@b") } },
    { method: "entities.remove", input: { id: "@entityGone:12" } },
    { method: "entities.remove", input: { id: "@entityGone" } },
    { method: "entities.remove", input: { id: "@img6" } },
    { method: "entities.remove", input: { id: "@preset" } },
    { method: "entities.remove", input: { id: "@otherAsset" } },
    { method: "entities.remove", input: { id: "" } }] },
  { name: "project-update", steps: [
    { method: "projects.update", input: { id: "@a", patch: { name: "Renamed a" } } },
    { method: "projects.update", input: { id: "@a:12", patch: { kind: "trailer" } } },
    { method: "projects.update", input: { id: "@a", patch: { name: "Both", kind: "spot" } } },
    { method: "projects.update", input: { id: "@a", patch: {} } },
    { method: "projects.update", input: { id: "@a" } },
    { method: "projects.update", input: { id: "@a", patch: { name: "" } } },
    { method: "projects.update", input: { id: "@a", patch: { name: "n".repeat(201) } } },
    { method: "projects.update", input: { id: "@a", patch: { kind: "k".repeat(65) } } },
    { method: "projects.update", input: { id: "@a", patch: { name: 5 } } },
    { method: "projects.update", input: { id: hex("0"), patch: { name: "x" } } },
    { method: "projects.update", input: { id: "@otherProject", patch: { name: "x" } } },
    { method: "projects.update", input: { id: "@deleted", patch: { name: "x" } } },
    { method: "projects.update", input: { id: "@a", patch: { kind: "personal" } } },
    { method: "projects.update", input: { id: "personal:1", patch: { kind: "spot" } } },
    { method: "projects.update", input: { id: "personal:1", patch: { name: "Mine", kind: "personal" } } }] },
  { name: "project-remove", steps: [
    { method: "projects.remove", input: { id: "personal:1" } },
    { method: "projects.remove", input: { id: hex("0") } },
    { method: "projects.remove", input: { id: "@otherProject" } },
    { method: "projects.remove", input: { id: "@created" } },
    // A tombstoned project is still found, so a delete that failed can run again.
    { method: "projects.remove", input: { id: "@created" } },
    { method: "projects.remove", input: { id: "@adopted:12" } },
    { method: "projects.remove", input: { id: "@bare" } },
    { method: "projects.remove", input: { id: "@unmarked" } },
    { method: "projects.remove", input: { id: "@gone" } }] }
];

// The differences the design decides. The key is `<scenario>#<step index>`.
const NATIVE = {};

async function modules() {
  const models = await import("@nodetool-ai/models");
  const { createNodeClient } = await import("@nodetool-ai/service-module");
  const { chat } = await import("@nodetool-ai/document-services/chat-module");
  const { rowsWrite } = await import("@nodetool-ai/document-services/rows-write-module");
  const { documents } = await import("@nodetool-ai/document-services/module");
  const { createNodeSaveHost } = await import("@nodetool-ai/document-services/node-host");
  const { deleteProjectForUser } = await import("@nodetool-ai/project-services/project-delete");
  return { models, createNodeClient, chat, rowsWrite, documents, createNodeSaveHost, deleteProjectForUser };
}

/** The home folder of the run: the trash of a deleted project folder is under it. */
function useHome(root) {
  const home = join(root, "home");
  mkdirSync(join(home, ".Trash"), { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.XDG_DATA_HOME;
  process.env.PROJECTS_DIR = join(root, "projects");
  mkdirSync(process.env.PROJECTS_DIR, { recursive: true });
  return home;
}

export async function seed(database, rootArg) {
  mkdirSync(rootArg, { recursive: true });
  const root = realpathSync(rootArg);
  const home = useHome(root);
  const { models } = await modules();
  const { Asset, Memory, Message, Project, Thread, TimelineSequence, Workflow, Workspace } = models;
  await models.migrateSqliteDb(database);
  models.initDb(database);
  const marks = {};
  const folders = {};
  const project = async (key, name, { folder = true, origin = "created", marked = false, user = USER } = {}) => {
    let workspace = null;
    if (folder) {
      folders[key] = join(root, `project-${key}`);
      mkdirSync(join(folders[key], ".nodetool"), { recursive: true });
      writeFileSync(join(folders[key], "notes.txt"), "kept\n");
      workspace = await Workspace.create({ user_id: user, name, path: folders[key], origin });
    }
    const row = await Project.insertNew({ user_id: user, name, ...(workspace ? { workspace_id: workspace.id } : {}) });
    if (workspace) {
      workspace.project_id = row.id;
      await workspace.save();
      writeFileSync(join(folders[key], ".nodetool", "project.json"), JSON.stringify({ format: "nodetool.project", version: 1, id: row.id, name }, null, 2) + "\n");
      if (marked) {
        writeFileSync(join(folders[key], ".nodetool", "created.json"),
          JSON.stringify({ format: "nodetool.folder-created", version: 1, project_id: row.id }, null, 2) + "\n");
      }
    }
    marks[`@${key}`] = row.id;
    return row;
  };
  await Project.ensurePersonal(USER);
  await project("a", "Rows a");
  await project("b", "Rows b");
  await project("created", "Made here", { marked: true });
  await project("adopted", "Brought", { origin: "adopted" });
  await project("bare", "No folder", { folder: false });
  // A `created` row with no record in its folder is a folder the user brought.
  await project("unmarked", "Unmarked");
  await project("gone", "Folder gone", { marked: true });
  rmSync(folders.gone, { recursive: true, force: true });
  await project("deleted", "Tombstone", { folder: false });
  await project("otherProject", "Other", { folder: false, user: OTHER });

  let assetNumber = 0;
  const asset = async (key, projectId, { user = USER, type = "image/png", path = null, metadata = null } = {}) => {
    assetNumber += 1;
    // Fixed ids and times: the upsert search reads the newest image first.
    const id = assetNumber.toString(16).padStart(2, "0").repeat(16);
    const at = new Date(Date.UTC(2024, 0, 1, 0, 0, assetNumber)).toISOString();
    await Asset.insertNew({
      id, user_id: user, project_id: projectId, parent_id: null, name: `${key}.png`, content_type: type, workspace_path: path, size: 1,
      metadata, content_hash: null, created_at: at, updated_at: at
    });
    marks[`@${key}`] = id;
    return id;
  };
  const marker = (fields) => ({ nodetool_entity: fields });
  for (const key of ["img1", "img2", "img3", "img4", "img5", "img6"]) await asset(key, marks["@a"]);
  await asset("imgB", marks["@b"]);
  await asset("imgLoose", "default");
  await asset("imgFile", marks["@a"], { path: "imgFile.png" });
  await asset("text", marks["@a"], { type: "text/plain" });
  await asset("otherAsset", marks["@otherProject"], { user: OTHER, metadata: marker({ kind: "prop", name: "Cube", descriptor: "theirs" }) });
  await asset("preset", marks["@a"], {
    metadata: marker({ kind: "style", name: "Preset", descriptor: "shipped", system: true, preset_id: "p1", thumbnail: "package://x/y.png" })
  });
  await asset("entity", marks["@a"], {
    metadata: { before: 1, ...marker({ kind: "character", name: "Hero", descriptor: "first sku", source: { key: "sku-1" }, custom: "kept" }), after: 2 }
  });
  await asset("plain", marks["@a"], { metadata: marker({ kind: "style", name: "Plain", descriptor: "by hand" }) });
  await asset("entityFile", marks["@a"], { path: "entityFile.png", metadata: marker({ kind: "prop", name: "On disk", descriptor: "d" }) });
  // Each field of a marker falls back alone. Only `kind` has no fallback.
  await asset("oddEntity", marks["@a"], {
    metadata: marker({
      kind: "prop", name: 5, descriptor: null, description: 7, voice_id: 3, tags: ["ok", 4, null], lora: { url: "u", scale: "big" },
      palette: [{ name: "red", hex: "#f00", extra: 1 }], reference_asset_id: "  ", source: "none", system: false, thumbnail: "package://x/y.png"
    })
  });
  await asset("entityB", marks["@b"], { metadata: marker({ kind: "prop", name: "In b", descriptor: "d", lora: { url: "u", asset_id: null, scale: 0.5, more: 1 } }) });
  await asset("entityGone", marks["@a"], { metadata: { keep: true, ...marker({ kind: "prop", name: "Going", descriptor: "d" }) } });
  await asset("createdAsset", marks["@created"]);

  const thread = async (key, fields) => {
    const row = await Thread.create({ user_id: USER, title: key, ...fields });
    marks[`@${key}`] = row.id;
    return row;
  };
  await thread("threadA", { project_id: marks["@a"] });
  await thread("threadFull", { project_id: marks["@a"] });
  await thread("threadCreated", { project_id: marks["@created"] });
  await thread("otherThread", { user_id: OTHER, project_id: marks["@otherProject"] });
  await thread("threadDeleted", { project_id: marks["@deleted"] });
  for (const threadKey of ["@threadFull", "@threadCreated"]) {
    for (const content of ["one", "two"]) await Message.create({ user_id: USER, thread_id: marks[threadKey], role: "user", content });
    await Memory.create({ user_id: USER, thread_id: marks[threadKey], title: "note", content: "remember" });
  }
  // A memory of another thread stays.
  await Memory.create({ user_id: USER, thread_id: marks["@threadA"], title: "note", content: "stays" });
  marks["@otherMessage"] = (await Message.create({ user_id: OTHER, thread_id: marks["@otherThread"], role: "user", content: "theirs" })).id;

  marks["@workflowA"] = (await Workflow.create({ user_id: USER, project_id: marks["@a"], name: "Stored", graph: emptyGraph })).id;
  marks["@otherWorkflow"] = (await Workflow.create({ user_id: OTHER, project_id: marks["@otherProject"], name: "Theirs", graph: emptyGraph })).id;
  marks["@createdWorkflow"] = (await Workflow.create({ user_id: USER, project_id: marks["@created"], name: "Goes", graph: emptyGraph })).id;
  marks["@createdTimeline"] = (await TimelineSequence.create({ user_id: USER, project_id: marks["@created"], name: "Goes" })).id;
  await models.closeDb();
  const db = new DatabaseSync(database);
  db.prepare("UPDATE projects SET deleted_at = ?, updated_at = ? WHERE id = ?").run("2024-01-01T00:00:00.000Z", "2024-01-01T00:00:00.000Z", marks["@deleted"]);
  // Rows that only a foreign key ties to a row of a project: the versions of a text asset and the
  // attempts of a generation. One of each is in the project that a case removes, and one stays.
  const at = "2024-01-01T00:00:00.000Z";
  for (const [key, asset] of [["goes", marks["@createdAsset"]], ["stays", marks["@img6"]]]) {
    db.prepare("INSERT INTO text_document_versions (id, asset_id, user_id, version, content, content_hash, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)")
      .run(`version-${key}`, asset, USER, key, "hash", at);
  }
  for (const [key, project] of [["goes", marks["@created"]], ["stays", marks["@a"]]]) {
    db.prepare("INSERT INTO nodetool_predictions (id, user_id, project_id, created_at) VALUES (?, ?, ?, ?)").run(`generation-${key}`, USER, project, at);
    db.prepare("INSERT INTO nodetool_generation_attempts (id, generation_id, provider, created_at, updated_at) VALUES (?, ?, 'fake', ?, ?)")
      .run(`attempt-${key}`, `generation-${key}`, at, at);
  }
  db.close();
  return { marks, home, root, folders };
}

/** A value with the marks, the saved replies and the `:12` prefixes resolved. */
export function resolve(value, marks, saved) {
  if (typeof value === "string") {
    let out = value.replace(/@\{(\w+)\.(\w+)(?::(\d+))?\}/g, (_, name, field, cut) => {
      const text = String(saved[name]?.[field] ?? "");
      return cut ? text.slice(0, Number(cut)) : text;
    });
    out = out.replace(/(@\w+)(?::(\d+))?/g, (whole, mark, cut) => {
      if (!(mark in marks)) return whole;
      return cut ? marks[mark].slice(0, Number(cut)) : marks[mark];
    });
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => resolve(item, marks, saved));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, marks, saved)]));
  return value;
}

/**
 * A value as the file shows it: the ids of this run as their marks, every
 * other generated id as "@hex", every time as "@time", every path under the
 * run's folder as "@root" and the trash as "@trash". The C++ suite applies the same rules to its answers.
 */
export function masked(value, seeded) {
  let text = JSON.stringify(value ?? null);
  text = text.replaceAll(JSON.stringify(seeded.root).slice(1, -1), "@root");
  const byLength = Object.entries(seeded.marks).sort((x, y) => y[1].length - x[1].length);
  for (const [mark, id] of byLength) text = text.replaceAll(id, mark);
  text = text.replace(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g, "@hex");
  text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "@time");
  // A trashed folder gets the first free name, and the fallback trash adds the local time.
  text = text.replace(/-\d{8}-\d{6}(?=[/"\\])/g, "-@stamp");
  // The trash of the system, or the folder beside the projects where the system has none: one spelling on every platform.
  text = text.replaceAll("@root/home/.Trash/", "@trash/").replaceAll("@root/home/.local/share/Trash/files/", "@trash/");
  text = text.replace(/@root\/projects\/\.trash\/([^"/]+)-@stamp/g, "@trash/$1");
  text = text.replaceAll('"action":"moved_aside"', '"action":"trashed"');
  return JSON.parse(text);
}

const TABLES = {
  nodetool_threads: ["id", "user_id", "project_id", "workflow_id", "title", "kind"],
  nodetool_messages: ["id", "user_id", "thread_id", "role", "name", "content", "tool_calls", "tool_call_id", "provider", "model", "workflow_id",
    "cost", "agent_mode", "branch_id"],
  nodetool_memories: ["user_id", "thread_id", "content"],
  nodetool_workflows: ["id", "user_id", "project_id", "name", "tool_name", "package_name", "path", "tags", "description", "thumbnail",
    "thumbnail_url", "access", "graph", "settings", "run_mode", "workspace_id", "html_app", "app_doc"],
  nodetool_assets: ["id", "user_id", "project_id", "name", "content_type", "workspace_path", "metadata"],
  projects: ["id", "user_id", "name", "kind", "workspace_id", "archived_at"],
  nodetool_workspaces: ["user_id", "project_id", "name", "origin"],
  timeline_sequences: ["id", "user_id", "project_id", "name"],
  nodetool_jobs: ["id", "user_id", "project_id", "status"],
  text_document_versions: ["id", "asset_id"],
  nodetool_predictions: ["id", "project_id"],
  nodetool_generation_attempts: ["id", "generation_id"]
};

/** The stored rows the cases write, in an order that does not depend on generated ids. */
export function tablesOf(database, seeded) {
  const db = new DatabaseSync(database, { readOnly: true });
  const out = {};
  for (const [table, columns] of Object.entries(TABLES)) {
    const rows = db.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all().map((row) => masked(row, seeded));
    out[table] = rows.map((row) => JSON.stringify(row)).sort().map((text) => JSON.parse(text));
  }
  out.deletedProjects = db.prepare("SELECT id FROM projects WHERE deleted_at IS NOT NULL").all().map((row) => masked(row.id, seeded)).sort();
  db.close();
  return out;
}

const WRITES = {
  "threads.create": ["chat", "threads.create"], "threads.update": ["chat", "threads.update"], "threads.remove": ["chat", "threads.delete"],
  "messages.create": ["chat", "messages.create"], "workflows.create": ["rowsWrite", "workflows.create"],
  "workflows.remove": ["rowsWrite", "workflows.delete"], "entities.upsert": ["rowsWrite", "entities.upsert"],
  "entities.update": ["rowsWrite", "entities.update"], "entities.remove": ["rowsWrite", "entities.delete"]
};

/** A refusal with a code and a message, as the tRPC projects router answers it. */
class Refused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** `projects.update` and `projects.delete` of packages/websocket/src/trpc/routers/projects.ts, without the tRPC context. */
async function projectWrite(services, method, userId, input) {
  const { Project } = services.models;
  if (method === "projects.update") {
    const { patchProjectInput } = await import("@nodetool-ai/protocol/api-schemas/projects.js");
    const { z } = await import("zod");
    const parsed = z.object({ id: z.string(), patch: patchProjectInput }).parse(input);
    if (!(await Project.findOwned(userId, parsed.id))) throw new Refused("NotFound", "Project not found");
    const updated = await Project.updateOwned(userId, parsed.id, parsed.patch);
    if (!updated) throw new Refused("NotFound", "Project not found");
    return { id: updated.id, user_id: updated.user_id, name: updated.name, kind: updated.kind, updated_at: updated.updated_at };
  }
  const result = await services.deleteProjectForUser(userId, input.id);
  if (result.outcome === "personal") throw new Refused("Invalid", "Personal cannot be deleted");
  if (result.outcome !== "deleted") throw new Refused("NotFound", "Project not found");
  return { ok: true, folder: result.folder };
}

async function runStep(services, clients, step, input) {
  const caller = { userId: step.user ?? USER };
  if (step.method.startsWith("projects.")) return projectWrite(services, step.method, caller.userId, input);
  const [module, procedure] = WRITES[step.method];
  return clients[module][procedure](input, caller);
}

/** The refusal as its module answers it to a host. A plain error is `Internal`, with its message. */
function refusalOf(services, step, error) {
  if (error instanceof Refused) return { code: error.code, message: error.message };
  if (error?.name === "ZodError" || error?.name === "$ZodError") return { code: "Invalid" };
  const module = step.method.startsWith("projects.") ? null : services[WRITES[step.method][0]];
  const mapped = module?.errorOf?.(error) ?? services.documents.errorOf?.(error);
  if (mapped) return { code: mapped.code, message: mapped.message ?? error.message };
  if (error?.code === "Invalid" || error?.status === 400) return { code: "Invalid", message: error.message };
  if (error?.name === "ServiceModuleError" && typeof error.code === "string") {
    return error.code === "Invalid" ? { code: "Invalid" } : { code: error.code, message: error.message };
  }
  return { code: "Internal", message: error.message };
}

export async function derive() {
  const work = mkdtempSync(join(tmpdir(), "row-writes-"));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, XDG: process.env.XDG_DATA_HOME, DIR: process.env.PROJECTS_DIR };
  try {
    const database = join(work, "nodetool.sqlite3");
    const seeded = await seed(database, join(work, "folders"));
    const services = await modules();
    const { models, createNodeClient, chat, rowsWrite, createNodeSaveHost } = services;
    models.initDb(database);
    const clients = { chat: createNodeClient(chat, {}), rowsWrite: createNodeClient(rowsWrite, createNodeSaveHost()) };
    const scenarios = [];
    for (const scenario of SCENARIOS) {
      const replies = {};
      const steps = [];
      for (const [index, step] of scenario.steps.entries()) {
        const input = resolve(step.input, seeded.marks, replies);
        let expect;
        try {
          const reply = JSON.parse(JSON.stringify(await runStep(services, clients, step, input)));
          if (step.save) replies[step.save] = reply;
          expect = { reply: masked(reply, seeded) };
        } catch (error) {
          expect = { error: masked(refusalOf(services, step, error), seeded) };
        }
        const native = NATIVE[`${scenario.name}#${index}`];
        steps.push({ ...step, expect, ...(native ?? {}) });
      }
      scenarios.push({ name: scenario.name, steps });
    }
    await models.closeDb();
    return {
      note: "Generated by native/daemon/tests/make-row-writes-fixtures.mjs --write. Do not edit by hand.",
      nativeDiffers: {
        D1: "the daemon deletes the reference sets of a removed workflow and of every document of a removed project",
        "workflows.create": "the daemon answers the row after the project file is written, so the case leaves file_path, file_hash and file_error out",
        "projects.update": "the daemon answers the project row as rows.get answers it, so the case compares id, name, kind and the stored row",
        "projects.remove": "the daemon deletes no object of the asset store, which holds only rows from before project folders"
      },
      scenarios,
      tables: tablesOf(database, seeded)
    };
  } finally {
    for (const [name, key] of [["HOME", "HOME"], ["USERPROFILE", "USERPROFILE"], ["XDG_DATA_HOME", "XDG"], ["PROJECTS_DIR", "DIR"]]) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
    rmSync(work, { recursive: true, force: true });
  }
}

/** The reads of document-services on a folder where the daemon wrote the rows. */
async function interop(database, request) {
  const models = await import("@nodetool-ai/models");
  const { scopedReads } = await import("@nodetool-ai/document-services/reads");
  const { entityModelInterfaces } = await import("@nodetool-ai/document-services");
  models.initDb(database);
  const out = {};
  try {
    const user = request.userId;
    out.thread = await scopedReads.threads.get(user, request.threadId);
    out.messages = (await scopedReads.messages.list(user, { thread_id: request.threadId, limit: 100 })).messages
      .map((message) => ({ id: message.id, role: message.role, content: message.content }));
    out.workflow = (await scopedReads.workflows.get(user, request.workflowId))?.workflow?.name ?? null;
    out.entity = await entityModelInterfaces().getEntity({ userId: user, id: request.entityId });
    out.listed = (await entityModelInterfaces().listEntities({ userId: user })).some((entity) => entity.id === request.entityId);
    out.project = (await models.Project.findOwned(user, request.projectId))?.name ?? null;
    out.removedProject = (await models.Project.findOwned(user, request.removedProjectId)) !== null;
    out.removedThreads = (await models.Thread.listByProject(user, request.removedProjectId)).length;
    out.ok = true;
  } catch (error) {
    out.ok = false;
    out.error = `${error.name}: ${error.message}`;
  }
  await models.closeDb();
  return out;
}

const [mode, database, argument] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (mode === "--seed") {
    console.log(JSON.stringify(await seed(database, argument)));
  } else if (mode === "--write") {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(await derive(), null, 2) + "\n");
  } else if (mode === "--check") {
    const now = JSON.stringify(await derive(), null, 2) + "\n";
    if (now !== readFileSync(FILE, "utf8")) {
      console.error("fixtures/native-store/row-writes.json differs from TypeScript: run --write and review the diff");
      process.exit(1);
    }
  } else if (mode === "--interop") {
    console.log(JSON.stringify(await interop(database, JSON.parse(argument))));
  } else {
    console.error("usage: make-row-writes-fixtures.mjs --seed <database> <root> | --write | --check | --interop <database> <json>");
    process.exit(2);
  }
}
