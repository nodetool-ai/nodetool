import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs } from "./run.mjs";

const scripts = fileURLToPath(new URL(".", import.meta.url));

test("run.mjs defaults to native daemon mode without starting the dev server", () => {
  assert.deepEqual(parseArgs([]), { rebuildGuest: false, devServer: false, native: true, editorArgs: [] });
  assert.deepEqual(parseArgs(["--no-server"]), { rebuildGuest: false, devServer: false, native: true, editorArgs: [] });
  assert.deepEqual(parseArgs(["--dev-server"]), { rebuildGuest: false, devServer: true, native: false, editorArgs: [] });
  assert.deepEqual(parseArgs(["--", "--server", "http://127.0.0.1:7777"]), {
    rebuildGuest: false,
    devServer: false,
    native: false,
    editorArgs: ["--server", "http://127.0.0.1:7777"]
  });
  assert.deepEqual(parseArgs(["--dev-server", "--", "--offline"]), {
    rebuildGuest: false,
    devServer: false,
    native: false,
    editorArgs: ["--offline"]
  });
});

// A checkout reached through a symlink gives process.argv[1] the link path
// while import.meta.url holds the real path. The launchers must still run.
for (const [script, failure] of [["run.mjs", "Native node editor run failed"], ["check.mjs", "Native node editor check failed"]]) {
  test(`${script} runs when started through a symlinked directory`, () => {
    const dir = mkdtempSync(join(tmpdir(), "node-editor-guard-"));
    try {
      const linked = join(dir, "scripts");
      symlinkSync(scripts, linked, process.platform === "win32" ? "junction" : "dir");
      // An unknown option fails before any build step, so the test needs no toolchain.
      const result = spawnSync(process.execPath, [join(linked, script), "--not-an-option"], { encoding: "utf8", timeout: 10000 });
      assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
      assert.match(result.stderr, new RegExp(failure));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
