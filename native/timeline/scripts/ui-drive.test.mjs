// node --test native/timeline/scripts/ui-drive.test.mjs
// `ui-drive.mjs stop` against a stand-in app: a symlink named
// nodetool-timeline to Node, which `ps` names as it names the real app. The
// stand-in starts one child, as the app starts the provider sidecar, and exits
// on SIGTERM. Runs on macOS: runsTimeline reads the full name that its `ps`
// prints, and Linux `ps` truncates it to 15 characters.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./ui-drive.mjs", import.meta.url));
const skip = process.platform !== "darwin" && "needs the macOS ps";

// argv[1] "orphan" leaves the child running at SIGTERM, as an app that ends
// without stopping its sidecar does. "clean" stops the child first.
const APP = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
process.stdout.write(child.pid + "\\n");
process.on("SIGTERM", () => {
  if (process.argv[1] !== "orphan") child.kill("SIGTERM");
  process.exit(0);
});
setInterval(() => {}, 1000);
`;

function runs(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Starts the stand-in app in `mode` and writes the state file of `dir`, as
// `ui-drive.mjs start` does. Resolves with the PIDs of the app and its child.
async function startApp(dir, mode) {
  const binary = join(dir, "nodetool-timeline");
  symlinkSync(process.execPath, binary);
  const app = spawn(binary, ["-e", APP, mode], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  await new Promise((resolve, reject) => {
    app.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("\n")) resolve();
    });
    app.once("exit", () => reject(new Error("the stand-in app exited")));
  });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ pid: app.pid, log: join(dir, "app.log") }));
  return { app: app.pid, child: Number(output.trim()) };
}

// Runs `ui-drive.mjs stop` for the state folder `dir`. Asynchronous, so this
// process keeps reaping the stand-in app when it exits.
function stop(dir) {
  const run = spawn(process.execPath, [script, "stop"], {
    env: { ...process.env, NT_UI_DRIVE_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  run.stdout.on("data", (chunk) => { stdout += chunk; });
  run.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise((resolve) => run.once("exit", (status) => resolve({ status, stdout, stderr })));
}

test("stop reports a child of the app that outlives it", { skip }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ui-drive-stop-"));
  const pids = [];
  t.after(() => {
    for (const pid of pids) if (runs(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const { app, child } = await startApp(dir, "orphan");
  pids.push(app, child);
  const result = await stop(dir);
  assert.equal(runs(app), false);
  assert.equal(runs(child), true);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`PID ${child}\\b`));
});

test("stop reports nothing when the app's children end with it", { skip }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ui-drive-stop-"));
  const pids = [];
  t.after(() => {
    for (const pid of pids) if (runs(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const { app, child } = await startApp(dir, "clean");
  pids.push(app, child);
  const result = await stop(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Stopped nodetool-timeline \\(PID ${app}\\)`));
  assert.equal(result.stderr, "");
  assert.equal(runs(child), false);
});
