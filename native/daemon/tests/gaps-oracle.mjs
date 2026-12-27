// The Node oracle of tst_daemon_gaps (daemon.md, row S5): the real server on a
// copy of the data folder runs the operations the daemon ran on the original.
//   node gaps-oracle.mjs <repoRoot> <database> <ops.json>
// It starts the server from source on a free port, with no file watcher and no
// browser, sends each operation over HTTP and stops the server by the pid it
// started. ops.json is a list of
//   {op: "updateMetadata", id, expectedMetadata, metadata}
//   {op: "assignEntity", projectId, ref}
//   {op: "import", projectId, name, contentType, content, metadata}
//   {op: "update", id, name?, parentId?, favorite?}
//   {op: "createFolder", name, parentId, projectId?}
//   {op: "delete", id}
//   {op: "relink", id, path}
// Prints a JSON list with one {ok, data | error} per operation.
// The server never reaches the user's data: its home, its data, config and
// cache folders and its asset folder are under the copy, and a fixed test
// master key replaces the OS key store.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const [repoRoot, database, opsFile] = process.argv.slice(2);
const ops = JSON.parse(readFileSync(opsFile, "utf8"));

const port = await new Promise((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => done(free));
  });
});

const sandbox = resolve(dirname(database), "oracle-home");
const homeDirs = { HOME: sandbox, XDG_DATA_HOME: resolve(sandbox, "data"), XDG_CONFIG_HOME: resolve(sandbox, "config"), XDG_CACHE_HOME: resolve(sandbox, "cache") };
for (const dir of Object.values(homeDirs)) mkdirSync(dir, { recursive: true });
const env = {
  ...process.env,
  ...homeDirs,
  DB_PATH: database,
  ASSET_FOLDER: resolve(dirname(database), "assets"),
  SECRETS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  // The relinked files of the test are in temporary folders.
  NODETOOL_LOCAL_FILE_ROOTS: "*",
  // Compare the daemon against the in-process Node server, never an installed app daemon.
  NODETOOL_DAEMON: "0",
  PORT: String(port),
  HOST: "127.0.0.1",
  NODE_ENV: "development",
  NODETOOL_HOST: "source"
};
delete env.NODETOOL_DAEMON_PATH;
delete env.STORAGE_PATH;
delete env.DATABASE_URL;
delete env.SERVER_AUTH_TOKEN;
const server = spawn(
  process.execPath,
  [resolve(repoRoot, "node_modules/tsx/dist/cli.mjs"), resolve(repoRoot, "packages/websocket/src/server.ts")],
  { cwd: repoRoot, env, stdio: ["ignore", "ignore", "inherit"] }
);
let exited = false;
server.once("exit", () => {
  exited = true;
});
const stop = async () => {
  if (exited) return;
  process.kill(server.pid, "SIGTERM");
  const until = Date.now() + 15000;
  while (!exited && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (!exited) process.kill(server.pid, "SIGKILL");
};

const base = `http://127.0.0.1:${port}`;
try {
  const until = Date.now() + 120000;
  for (;;) {
    if (exited) throw new Error("the server ended before it listened");
    if (Date.now() > until) throw new Error("the server did not listen in time");
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  const trpc = async (procedure, input, query = false) => {
    const res = query
      ? await fetch(`${base}/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(input))}`)
      : await fetch(`${base}/trpc/${procedure}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input)
        });
    const body = await res.json();
    if (!res.ok) return { ok: false, error: body?.error?.data?.code ?? body?.error?.message ?? String(res.status) };
    return { ok: true, data: body?.result?.data ?? null };
  };

  const out = [];
  for (const op of ops) {
    if (op.op === "updateMetadata") {
      out.push(await trpc("assets.update", { id: op.id, expected_metadata: op.expectedMetadata, metadata: op.metadata }));
    } else if (op.op === "assignEntity") {
      out.push(await trpc("projects.assignDocument", { projectId: op.projectId, type: "entity", ref: op.ref }));
    } else if (op.op === "import") {
      const form = new FormData();
      form.set("file", new Blob([op.content], { type: op.contentType }), op.name);
      form.set(
        "json",
        JSON.stringify({ name: op.name, content_type: op.contentType, project_id: op.projectId, metadata: op.metadata ?? null })
      );
      const res = await fetch(`${base}/api/assets`, { method: "POST", body: form });
      const body = await res.json().catch(() => null);
      out.push(res.ok ? { ok: true, data: body } : { ok: false, error: body?.detail ?? String(res.status) });
    } else if (op.op === "update") {
      out.push(await trpc("assets.update", { id: op.id, name: op.name, parent_id: op.parentId, favorite: op.favorite }));
    } else if (op.op === "createFolder") {
      const res = await fetch(`${base}/api/assets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: op.name, content_type: "folder", parent_id: op.parentId, project_id: op.projectId })
      });
      const body = await res.json().catch(() => null);
      out.push(res.ok ? { ok: true, data: body } : { ok: false, error: body?.detail ?? String(res.status) });
    } else if (op.op === "delete") {
      out.push(await trpc("assets.delete", { id: op.id }));
    } else if (op.op === "relink") {
      out.push(await trpc("assets.relinkExternal", { id: op.id, path: op.path }));
    } else if (op.op === "list") {
      out.push(await trpc("assets.list", op.query, true));
    } else if (op.op === "get") {
      out.push(await trpc("assets.get", { id: op.id }, true));
    } else {
      out.push({ ok: false, error: `unknown op ${op.op}` });
    }
  }
  console.log(JSON.stringify(out));
} finally {
  await stop();
}
