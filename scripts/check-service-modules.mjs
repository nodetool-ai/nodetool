#!/usr/bin/env node
// Loads every service module bundle in QuickJS (service-modules.md, "The CI
// check"): build and compile each module, load it with grants that match its
// needs, compare its manifest, call each procedure with its fixture, and
// load again without the db grant.
//   node scripts/check-service-modules.mjs <nodetool-graph-runner>
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modulesDir = join(root, "native/graph-runner/guest/modules");
const compiler = process.argv[2] ?? join(root, "native/graph-runner/build/nodetool-graph-runner");
if (!existsSync(compiler)) {
  console.error(`check:service-modules: no graph runner at ${compiler}. Build nodetool-graph-runner first.`);
  process.exit(1);
}
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd: root });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.stderr}${r.stdout}`);
  return r.stdout;
};
const work = mkdtempSync(join(tmpdir(), "service-modules-"));
let checked = 0;
try {
  for (const dir of readdirSync(modulesDir, { withFileTypes: true })) {
    const build = join(modulesDir, dir.name, "build.mjs");
    if (!dir.isDirectory() || !existsSync(build)) continue;
    const out = join(work, dir.name);
    const built = JSON.parse(run(process.execPath, [build, out, compiler]).trim().split("\n").pop());
    const database = join(out, "nodetool.sqlite3");
    run(process.execPath, [join(root, "native/host/local/tests/make-read-fixture.mjs"), database, "u1"]);
    const line = run(compiler, ["module-check", "--bytecode", built.bytecode, "--manifest", built.manifest,
      "--fixtures", join(modulesDir, dir.name, "fixtures.json"), "--database", database]).trim();
    const result = JSON.parse(line);
    if (!(result.procedures > 0)) throw new Error(`${dir.name}: no procedure ran`);
    console.log(`check:service-modules: ${line}`);
    checked++;
  }
  if (checked === 0) throw new Error("no module was checked");
} catch (error) {
  console.error(`check:service-modules: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
