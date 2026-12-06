// The golden cases of Markdown document versions in the daemon (document
// editor PRD R11, daemon.md 7.8). The expected values come from
// asset-services and the models, never from the daemon.
//   node make-text-versions-fixtures.mjs --seed <database> <root>
//     A migrated database with one Markdown document for each scenario.
//     Prints {projects, docs: {<scenario>: {id, name, path}}, image, other}.
//   node make-text-versions-fixtures.mjs --write
//     Runs each scenario through asset-services and writes fixtures/native-store/text-versions.json.
//   node make-text-versions-fixtures.mjs --check
//     Fails when that file differs from what asset-services answers now.
//   node make-text-versions-fixtures.mjs --interop <database> '<{id, restore}>'
//     asset-services on a folder the daemon wrote: lists the versions, restores one, lists again.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const FILE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "native-store", "text-versions.json");
export const USER = "1";
const START = "start\n";

const write = (text, saveType, causeId) => ({
  op: "write", text, ...(saveType ? { cause: { saveType, ...(causeId ? { causeId } : {}) } } : {})
});
const autosaves = (count) => Array.from({ length: count }, (_, i) => write(`autosave ${i + 1}\n`, "autosave"));

// Each scenario runs its steps in order on one document that holds "start\n".
//   write: {text, cause?, expected?: "stale"}   createVersion: {saveType, name?}
//   rename: {version, name}   delete: {version}   restore: {version}   get: {version}
export const SCENARIOS = [
  { name: "cause-dedupe", steps: [
    write("one\n", "agent_turn", "turn-1"), write("two\n", "agent_turn", "turn-1"), write("three\n", "agent_turn", "turn-2"),
    write("four\n", "workflow_run", "job-1"), write("five\n", "workflow_run", "job-1"), { op: "get", version: 1 }, { op: "get", version: 9 }] },
  { name: "write-without-cause", steps: [write("one\n"), write("two\n")] },
  { name: "unchanged-write", steps: [write(START, "manual"), write("one\n", "manual"), write("one\n", "manual")] },
  // An automatic write keeps no copy that the newest version already holds.
  { name: "automatic-dedupe", steps: [
    { op: "createVersion", saveType: "manual", name: "Kept" }, write("one\n", "autosave"), write("two\n", "autosave"),
    { op: "restore", version: 1 }, write("three\n", "agent_turn")] },
  { name: "workflow-without-cause-id", steps: [write("one\n", "workflow_run"), write("two\n", "workflow_run")] },
  { name: "autosave-prune", steps: [
    write("manual 1\n", "manual"), ...autosaves(12), write("turn\n", "agent_turn", "turn-1"), ...autosaves(11).map((step) => ({ ...step, text: "late " + step.text }))] },
  { name: "create-version", steps: [
    { op: "createVersion", saveType: "manual", name: "First" }, { op: "createVersion", saveType: "manual" },
    { op: "createVersion", saveType: "autosave" }, { op: "createVersion", saveType: "agent_turn" },
    { op: "createVersion", saveType: "agent_turn", name: "Named turn" }, write("one\n"), { op: "createVersion", saveType: "autosave" }] },
  { name: "rename-delete", steps: [
    write("one\n", "manual"), write("two\n", "manual"), { op: "rename", version: 1, name: "  Draft  " }, { op: "rename", version: 2, name: "   " },
    { op: "rename", version: 1, name: null }, { op: "rename", version: 7, name: "x" }, { op: "delete", version: 1 }, { op: "delete", version: 1 },
    write("three\n", "manual")] },
  { name: "restore", steps: [
    write("one\n", "manual"), write("two\n", "manual"), { op: "rename", version: 2, name: "Second" }, write("unsaved\n"),
    { op: "restore", version: 1 }, { op: "restore", version: 1 }, { op: "restore", version: 2 }, { op: "restore", version: 9 }] },
  { name: "stale-write", steps: [{ ...write("one\n", "manual"), expected: "stale" }, write("two\n", "manual")] },
  // The two refusals of requireTextDocument.
  { name: "not-markdown", document: "image", steps: [write("x\n", "manual"), { op: "createVersion", saveType: "manual" }, { op: "restore", version: 1 }] },
  { name: "missing-document", document: "missing", steps: [write("x\n", "manual"), { op: "delete", version: 1 }] }
];

const STALE = "2020-01-01T00:00:00.000Z";
const MISSING = "0".repeat(32);

/** The folder of each project comes from the rows the daemon reads: `projects` and `nodetool_workspaces`. */
async function installResolver(database) {
  const { createLocalWorkspace, setProjectFolderResolver } = await import("@nodetool-ai/runtime-core");
  setProjectFolderResolver(async (projectId, userId) => {
    const db = new DatabaseSync(database, { readOnly: true });
    const row = db
      .prepare("SELECT w.path AS path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id WHERE p.id = ? AND p.user_id = ?")
      .get(projectId ?? "", userId);
    db.close();
    if (!row) return { ok: false, reason: `project ${projectId} has no folder` };
    return { ok: true, projectId, workspace: createLocalWorkspace(row.path) };
  });
}

export async function seed(database, root) {
  const models = await import("@nodetool-ai/models");
  const { createTextDocument } = await import("@nodetool-ai/asset-services/text-documents");
  const { Asset, Project, Workspace } = models;
  mkdirSync(root, { recursive: true });
  await models.migrateSqliteDb(database);
  models.initDb(database);
  await installResolver(database);
  const projects = {};
  for (const key of ["a", "b"]) {
    const folder = join(root, `project-${key}`);
    mkdirSync(folder, { recursive: true });
    const workspace = await Workspace.create({ user_id: USER, name: `Text ${key}`, path: folder });
    const project = await Project.insertNew({ user_id: USER, name: `Text ${key}`, workspace_id: workspace.id });
    projects[key] = { id: project.id, folder };
  }
  const docs = {};
  for (const scenario of SCENARIOS) {
    if (scenario.document) continue;
    const asset = await createTextDocument({ userId: USER, projectId: projects.a.id, name: scenario.name, content: START });
    docs[scenario.name] = { id: asset.id, name: asset.name, path: asset.workspace_path };
  }
  // A document in the second project, for the scope cases of the C++ suite.
  const scoped = await createTextDocument({ userId: USER, projectId: projects.b.id, name: "in-b", content: START });
  docs["in-b"] = { id: scoped.id, name: scoped.name, path: scoped.workspace_path };
  const image = await Asset.insertNew({
    id: "e".repeat(32), user_id: USER, project_id: projects.a.id, parent_id: null, name: "pixel.png", content_type: "image/png",
    workspace_path: "pixel.png", size: 1, metadata: null, content_hash: null
  });
  writeFileSync(join(projects.a.folder, "pixel.png"), "x");
  // A document of another owner (D2).
  const otherProject = await Project.insertNew({ user_id: "2", name: "Other" });
  const other = await Asset.insertNew({
    id: "f".repeat(32), user_id: "2", project_id: otherProject.id, parent_id: null, name: "theirs.md", content_type: "text/markdown",
    workspace_path: "theirs.md", size: 1, metadata: null, content_hash: null
  });
  await models.closeDb();
  return { projects, docs, image: image.id, other: other.id };
}

const shown = (version) => ({
  version: version.version, name: version.name, save_type: version.save_type, cause_id: version.cause_id, content_hash: version.content_hash
});

/** One step through asset-services. `createVersion` is the body of the `textDocuments.createVersion` route. */
async function runStep(services, id, step) {
  const { models, text } = services;
  const { TextDocumentVersion, textDocumentContentHash } = models;
  const asset = await text.requireTextDocument(USER, id);
  if (step.op === "write") {
    const before = asset.updated_at;
    const saved = await text.writeTextDocument(asset, step.text, {
      ...(step.cause ? { cause: step.cause } : {}),
      ...(step.expected === "stale" ? { expectedUpdatedAt: STALE } : {})
    });
    return { advanced: saved.updated_at > before };
  }
  if (step.op === "createVersion") {
    const content = await text.readTextDocument(asset);
    const automatic = step.saveType === "autosave" || (step.saveType === "agent_turn" && !step.name?.trim());
    if (automatic) {
      const [newest] = await TextDocumentVersion.listForAsset(asset.id, { limit: 1 });
      if (newest?.content_hash === textDocumentContentHash(content)) return { version: null };
    }
    return { version: shown(await text.recordTextDocumentVersion(asset, content, { saveType: step.saveType }, step.name ?? null)) };
  }
  if (step.op === "rename") return { version: shown(await text.renameTextDocumentVersion(asset, step.version, step.name)) };
  if (step.op === "delete") {
    await text.deleteTextDocumentVersion(asset, step.version);
    return { deleted_version: step.version };
  }
  if (step.op === "restore") {
    const done = await text.restoreTextDocumentVersion(asset, step.version);
    return { restored_version: done.restored.version, latest_version: done.latest.version, changed: done.changed };
  }
  const version = await TextDocumentVersion.findByVersion(asset.id, step.version);
  return version ? { ...shown(version), content: version.content } : null;
}

export async function derive() {
  const work = mkdtempSync(join(tmpdir(), "text-versions-"));
  try {
    const database = join(work, "nodetool.sqlite3");
    const seeded = await seed(database, join(work, "folders"));
    const models = await import("@nodetool-ai/models");
    const text = await import("@nodetool-ai/asset-services/text-documents");
    models.initDb(database);
    const scenarios = [];
    for (const scenario of SCENARIOS) {
      const id = scenario.document === "image" ? seeded.image : scenario.document === "missing" ? MISSING : seeded.docs[scenario.name].id;
      const steps = [];
      for (const step of scenario.steps) {
        let expect;
        try {
          expect = { reply: await runStep({ models, text }, id, step) };
        } catch (error) {
          if (!(error instanceof text.TextDocumentError)) throw error;
          expect = { error: error.message.replaceAll(id, "@id") };
        }
        const versions = await models.TextDocumentVersion.listForAsset(id);
        steps.push({ ...step, expect: { ...expect, versions: versions.length } });
      }
      const asset = await models.Asset.find(USER, id);
      const versions = (await models.TextDocumentVersion.listForAsset(id, { limit: 1000 })).map((version) => ({ ...shown(version), content: version.content }));
      const content = asset && text.isMarkdownDocument(asset) ? await text.readTextDocument(asset) : null;
      scenarios.push({ name: scenario.name, ...(scenario.document ? { document: scenario.document } : {}), steps, end: { content, versions } });
    }
    await models.closeDb();
    return {
      note: "Generated by native/daemon/tests/make-text-versions-fixtures.mjs --write. Do not edit by hand.",
      nativeDiffers: {
        "stale-write": "the daemon answers a stale expectedUpdatedAt with `conflict` and {currentUpdatedAt}, with the message of the server",
        get: "the daemon answers a version that does not exist with `not_found`, where the model answers null"
      },
      keptAutosaves: text.KEPT_AUTOSAVE_VERSIONS,
      start: START,
      scenarios
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** asset-services on a folder the daemon wrote: the versions, a restore, the versions and the file after it. */
async function interop(database, request) {
  const models = await import("@nodetool-ai/models");
  const text = await import("@nodetool-ai/asset-services/text-documents");
  models.initDb(database);
  await installResolver(database);
  const list = async () => (await models.TextDocumentVersion.listForAsset(request.id)).map((version) => ({ ...shown(version), content: version.content }));
  const out = {};
  try {
    const asset = await text.requireTextDocument(USER, request.id);
    out.before = { content: await text.readTextDocument(asset), versions: await list() };
    const done = await text.restoreTextDocumentVersion(asset, request.restore);
    out.restore = { restored_version: done.restored.version, latest_version: done.latest.version, changed: done.changed };
    out.after = { content: await text.readTextDocument(await text.requireTextDocument(USER, request.id)), versions: await list() };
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
      console.error("fixtures/native-store/text-versions.json differs from asset-services: run --write and review the diff");
      process.exit(1);
    }
  } else if (mode === "--interop") {
    console.log(JSON.stringify(await interop(database, JSON.parse(argument))));
  } else {
    console.error("usage: make-text-versions-fixtures.mjs --seed <database> <root> | --write | --check | --interop <database> <json>");
    process.exit(2);
  }
}
