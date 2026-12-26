#!/usr/bin/env node
/**
 * Fake `blender` for `LocalBlenderRunner` tests.
 *
 * The runner scrubs the child environment (D6 step 2), so the mode cannot
 * travel in env: tests copy this file to `fake-<mode>.mjs` and point
 * `BLENDER_PATH` at the copy. The `.mjs` suffix stays so Node keeps the
 * copy an ES module (an extensionless copy exits on unsettled top-level
 * await instead of hanging). `--version` always reports 5.2.0 so binary
 * discovery accepts the fake under the 5.2 floor.
 *
 * Modes: ok, fra, exit64-empty, import-failed, hang, ignore-term, evil,
 * big-output, big-total, crash.
 */

import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync
} from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("Blender 5.2.0 (hash deadbeef)");
  process.exit(0);
}

const mode = path
  .basename(process.argv[1])
  .replace(/^fake-/, "")
  .replace(/\.mjs$/, "");
const job = JSON.parse(readFileSync("job.json", "utf8"));
const outputs = job.outputs ?? {};

function writeResult(result) {
  writeFileSync("result.json", JSON.stringify(result));
}

function writeDeclared(size) {
  for (const file of Object.values(outputs)) {
    writeFileSync(file, Buffer.alloc(size, 0x50));
  }
}

/**
 * Declared outputs as directories. Opening a directory for reading throws
 * `EISDIR` for every user — including root, which a `chmod 000` file does
 * not stop — so a runner that reads before it stats fails here instead of
 * with `output_too_large`. A sentinel child gives the directory metadata
 * above the fixture caps even on Btrfs, where an empty directory has size zero.
 */
function writeDeclaredDirs() {
  for (const file of Object.values(outputs)) {
    mkdirSync(file, { recursive: true });
    writeFileSync(path.join(file, "output-byte-cap-sentinel"), "");
  }
}

function okStats() {
  return { blender_version: "5.2.0", render_seconds: 0.2 };
}

switch (mode) {
  case "ok": {
    writeDeclared(32);
    writeResult({ ok: true, produced: Object.keys(outputs), stats: okStats() });
    break;
  }
  case "fra": {
    for (let frame = job.job.params.frame_start; frame <= job.job.params.frame_end; frame++) {
      process.stderr.write(`Fra:${frame} Mem:10.00M | Time:00:00.10\n`);
    }
    writeDeclared(32);
    writeResult({ ok: true, produced: Object.keys(outputs), stats: okStats() });
    break;
  }
  case "exit64-empty": {
    process.stderr.write(
      'Traceback (most recent call last):\n  File "run_job.py", line 1\nException: script raised\n'
    );
    process.exit(64);
    break;
  }
  case "import-failed": {
    writeResult({
      ok: false,
      error: { code: "import_failed", message: "glTF importer: unsupported extension KHR_x" }
    });
    break;
  }
  case "hang": {
    // A bare unsettled promise lets the event loop drain and Node exits;
    // a live timer holds it until the runner kills the child.
    setInterval(() => {}, 1000);
    await new Promise(() => {});
    break;
  }
  case "ignore-term": {
    // A Cycles render that never handles SIGTERM: the runner's abort kills
    // escalate to SIGKILL five seconds later, and the run must keep its
    // slot and its scratch directory until then. The `started` marker
    // proves the spawn happened: tests abort only after it appears, so no
    // timer races the `--version` probe and the spawn under load.
    writeFileSync("started", "1");
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
    await new Promise(() => {});
    break;
  }
  case "crash": {
    // A segfaulting Blender: no result.json, and the crash log where
    // Blender really writes it — its temp directory, not the run's cwd.
    const tmp = process.env["TMPDIR"] || process.env["TEMP"] || "/tmp";
    writeFileSync(
      path.join(tmp, "blender.crash.txt"),
      "Blender 5.2.0, segfault in render pipeline (fake)\n"
    );
    process.stderr.write("Writing: blender.crash.txt\nSegmentation fault\n");
    process.exit(139);
    break;
  }
  case "evil": {
    // `produced` names an output the job never declared (no such file is
    // written), and the result smuggles an absolute path: a FIFO with no
    // writer, so opening it for reading blocks forever. The runner must
    // never open anything from `result.json`, so this blocks only an
    // implementation that reads the smuggled path — turning a silent
    // `try/catch` swallow into a timeout failure. A directory sentinel
    // cannot do that: opening it throws EISDIR, which a `try/catch`
    // swallows.
    writeDeclared(32);
    mkdirSync("sneak", { recursive: true });
    execFileSync("mkfifo", [path.join("sneak", "fifo")]);
    writeResult({
      ok: true,
      produced: [...Object.keys(outputs), "evil"],
      stats: okStats(),
      log_file: path.resolve("sneak", "fifo")
    });
    break;
  }
  case "big-output": {
    // Directories, not files: the test caps one output at 16 bytes and the
    // sentinel directory metadata exceeds that (see `writeDeclaredDirs`),
    // while opening it throws EISDIR even for root.
    writeDeclaredDirs();
    writeResult({ ok: true, produced: Object.keys(outputs), stats: okStats() });
    break;
  }
  case "big-total": {
    // Four directories; the test caps the sum at 100 bytes.
    writeDeclaredDirs();
    writeResult({ ok: true, produced: Object.keys(outputs), stats: okStats() });
    break;
  }
  case "symlink-output": {
    // Point the declared output at a file outside cwd via a symlink.
    const outsideTarget = path.resolve("..", "symlink-target-secret.txt");
    for (const file of Object.values(outputs)) {
      symlinkSync(outsideTarget, file);
    }
    writeResult({ ok: true, produced: Object.keys(outputs), stats: okStats() });
    break;
  }
  case "symlink-result": {
    writeDeclared(32);
    const outsideResult = path.resolve("..", "symlink-result.json");
    symlinkSync(outsideResult, "result.json");
    break;
  }
  default: {
    process.stderr.write(`unknown fake-blender mode: ${mode}\n`);
    process.exit(1);
  }
}
