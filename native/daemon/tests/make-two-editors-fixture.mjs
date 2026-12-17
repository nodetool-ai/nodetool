// The database of tst_daemon_two_editors (docs/plans/native-apps/daemon.md,
// section 12, step 1): user 1 owns project P1 with a timeline and project P2
// with a script. Each project has a workspace row that names a folder under
// <root>, outside the data folder, and each project file is on disk. User 3
// owns one timeline in a fresh personal project: a project row with no folder (step 9).
//   node make-two-editors-fixture.mjs <database> <root>
// Prints {timeline: {id, updatedAt, folder, file}, script: {...}, personal: {id, updatedAt}}.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Project, Script, TimelineSequence, Workspace, closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";
import { documentFileStem, documentFileText } from "@nodetool-ai/project-services/document-file-sync";
import { timelineFileAdapter } from "@nodetool-ai/project-services/timeline-file";
import { scriptFileAdapter } from "@nodetool-ai/project-services/script-file";

const [database, root] = process.argv.slice(2);
mkdirSync(root, { recursive: true });
await migrateSqliteDb(database);
initDb(database);

async function project(name) {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  const workspace = await Workspace.create({ user_id: "1", name, path: folder });
  const row = await Project.insertNew({ user_id: "1", name, workspace_id: workspace.id });
  return { folder, id: row.id };
}

// One text clip: it needs no media file, so the editor loads it offline.
const timelineDocument = {
  tracks: [{ id: "v1", name: "V1", type: "video", index: 0, visible: true, locked: false }],
  clips: [{
    id: "c1", trackId: "v1", name: "Title", startMs: 0, durationMs: 2000, inPointMs: 0, mediaType: "text",
    sourceType: "generated", status: "generated", locked: false, versions: []
  }],
  markers: []
};

const p1 = await project("P1");
const timeline = await TimelineSequence.create({
  user_id: "1", project_id: p1.id, name: "Shared timeline", duration_ms: 2000, document: JSON.stringify(timelineDocument)
});
const p2 = await project("P2");
const script = await Script.insertNew({
  user_id: "1", project_id: p2.id, name: "Shared script",
  document: JSON.stringify({ cast: [], sections: [], setup: { stage: "done", markdown: "# Draft\n\nFirst line.\n" } })
});
// The personal project as the server makes it lazily: a row, and no folder yet.
const personalProject = await Project.ensurePersonal("3");
const personal = await TimelineSequence.create({
  user_id: "3", project_id: personalProject.id, name: "Loose timeline", duration_ms: 2000, document: JSON.stringify(timelineDocument)
});

// The project file of a row as the server writes it, and the path and hash the
// row then carries. No folder: the row keeps no file.
const files = [];
const described = async (model, adapter, table, id, folder) => {
  const row = await model.get(id);
  let file = null;
  if (folder) {
    const filePath = `${adapter.directory}/${documentFileStem(row.name, adapter.untitled)}${adapter.suffix}`;
    const text = documentFileText(adapter, row.id, adapter.fieldsOf(row));
    file = join(folder, filePath);
    mkdirSync(join(folder, adapter.directory), { recursive: true });
    writeFileSync(file, text);
    files.push({ table, id, filePath, hash: createHash("sha256").update(text).digest("hex") });
  }
  return { id, updatedAt: row.updated_at, projectId: row.project_id, folder, file };
};
const out = {
  timeline: await described(TimelineSequence, timelineFileAdapter, "timeline_sequences", timeline.id, p1.folder),
  script: await described(Script, scriptFileAdapter, "scripts", script.id, p2.folder),
  personal: await described(TimelineSequence, timelineFileAdapter, "timeline_sequences", personal.id, "")
};
await closeDb();
// Outside the models, so the revision of each row stays the one printed above.
const db = new DatabaseSync(database);
for (const f of files) {
  db.prepare(`UPDATE ${f.table} SET file_path = ?, file_hash = ? WHERE id = ?`).run(f.filePath, f.hash, f.id);
}
db.close();
console.log(JSON.stringify(out));
