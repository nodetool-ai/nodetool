// A migrated NodeTool database with loose rows: rows of a user whose
// project_id is "default" or empty, and no Personal project row.
//   node make-read-fixture.mjs <database> <userId>
import { closeDb, getRawDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";

const [database, userId] = process.argv.slice(2);
await migrateSqliteDb(database);
initDb(database);
const raw = getRawDb();

/** Inserts `row`, with a filler value for every other NOT NULL column. */
function insert(table, row) {
  const columns = raw.prepare(`pragma table_info(${table})`).all();
  const full = { ...row };
  for (const c of columns) {
    if (c.name in full || !c.notnull || c.dflt_value !== null || c.pk) continue;
    const type = String(c.type).toUpperCase();
    full[c.name] = type.includes("INT") || type.includes("REAL") ? 0 : type.includes("BLOB") ? Buffer.alloc(0) : c.name.endsWith("_at") ? "2026-12-01T00:00:00.000Z" : c.name.endsWith("json") || c.name === "graph" || c.name === "metadata" ? "{}" : "";
  }
  const names = Object.keys(full);
  raw.prepare(`insert into ${table} (${names.join(",")}) values (${names.map(() => "?").join(",")})`).run(...names.map((n) => full[n]));
}

const hex = (n) => n.toString(16).padStart(32, "0");
insert("nodetool_assets", { id: hex(1), user_id: userId, name: "loose-default.png", content_type: "image/png", project_id: "default", parent_id: userId, created_at: "2026-12-01T00:00:01.000Z" });
insert("nodetool_assets", { id: hex(2), user_id: userId, name: "loose-empty.png", content_type: "image/png", project_id: "", parent_id: userId, created_at: "2026-12-01T00:00:02.000Z" });
insert("nodetool_assets", { id: hex(3), user_id: "someone-else", name: "other.png", content_type: "image/png", project_id: "default", parent_id: "someone-else", created_at: "2026-12-01T00:00:03.000Z" });
insert("nodetool_workflows", { id: hex(4), user_id: userId, name: "Loose workflow", project_id: "default", access: "private" });
insert("projects", { id: hex(5), user_id: userId, name: "Demo Project", kind: "spot", created_at: "2026-12-01T00:00:04.000Z", updated_at: "2026-12-01T00:00:05.000Z" });
insert("nodetool_jobs", { id: hex(6), user_id: userId, workflow_id: hex(4), project_id: hex(5), job_type: "workflow", status: "completed", name: "Local Render", created_at: "2026-12-01T00:00:06.000Z", updated_at: "2026-12-01T00:00:07.000Z" });
insert("nodetool_threads", { id: hex(7), user_id: userId, project_id: hex(5), title: "Local Thread", kind: "chat", created_at: "2026-12-01T00:00:08.000Z", updated_at: "2026-12-01T00:00:09.000Z" });
insert("nodetool_messages", { id: hex(8), user_id: userId, thread_id: hex(7), role: "assistant", content: JSON.stringify("Hello local"), created_at: "2026-12-01T00:00:10.000Z" });
await closeDb();
console.log(JSON.stringify({ database, userId }));
