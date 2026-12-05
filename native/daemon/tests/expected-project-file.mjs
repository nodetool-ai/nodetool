// The expected text of a project file, from the row and the server's file
// adapter (packages/project-services). The oracle of tst_daemon_two_editors, step 8.
//   node expected-project-file.mjs <database> <timeline|script> <id>
// Prints {filePath, text}.
import { Script, TimelineSequence, closeDb, initDb } from "@nodetool-ai/models";
import { documentFileText } from "@nodetool-ai/project-services/document-file-sync";
import { timelineFileAdapter } from "@nodetool-ai/project-services/timeline-file";
import { scriptFileAdapter } from "@nodetool-ai/project-services/script-file";

const [database, kind, id] = process.argv.slice(2);
initDb(database);
const [model, adapter] = kind === "script" ? [Script, scriptFileAdapter] : [TimelineSequence, timelineFileAdapter];
const row = await model.get(id);
if (!row) throw new Error(`no ${kind} ${id}`);
const out = { filePath: row.file_path, text: documentFileText(adapter, row.id, adapter.fieldsOf(row)) };
await closeDb();
console.log(JSON.stringify(out));
