#!/usr/bin/env node
// Loads every service module bundle in QuickJS (service-modules.md, "The CI
// check"): build and compile each module, load it with grants that match its
// needs, compare its manifest, call each procedure with its fixture, and
// load again without the db grant. Each guest heap stays within T12 of the
// Host design: 40 MB.
//   node scripts/check-service-modules.mjs <nodetool-graph-runner>
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const HEAP_LIMIT_BYTES = 40_000_000;
const work = mkdtempSync(join(tmpdir(), "service-modules-"));
let checked = 0;
try {
  for (const dir of readdirSync(modulesDir, { withFileTypes: true })) {
    const build = join(modulesDir, dir.name, "build.mjs");
    if (!dir.isDirectory() || !existsSync(build)) continue;
    const out = join(work, dir.name);
    const built = JSON.parse(run(process.execPath, [build, out, compiler]).trim().split("\n").pop());
    const database = join(out, "nodetool.sqlite3");
    const manifest = JSON.parse(readFileSync(built.manifest, "utf8"));
    let fixtures = join(modulesDir, dir.name, "fixtures.json");
    const extra = [];
    if (manifest.needs?.folders === "write") {
      // A write module: a project with its folder, and fixtures that name the
      // fixture's rows through "$<key>" values.
      const folder = join(out, "project");
      const made = JSON.parse(run(process.execPath, [join(root, "native/host/local/tests/make-write-fixture.mjs"), database, folder, "u1"]));
      const text = readFileSync(fixtures, "utf8").replace(/"\$(\w+)"/g, (whole, key) => (key in made ? JSON.stringify(made[key]) : whole));
      fixtures = join(out, "fixtures.json");
      writeFileSync(fixtures, text);
      extra.push("--folder", folder);
    } else {
      run(process.execPath, [join(root, "native/host/local/tests/make-read-fixture.mjs"), database, "u1"]);
    }
    const line = run(compiler, ["module-check", "--bytecode", built.bytecode, "--manifest", built.manifest,
      "--fixtures", fixtures, "--database", database, ...extra]).trim();
    const result = JSON.parse(line);
    if (!(result.procedures > 0)) throw new Error(`${dir.name}: no procedure ran`);
    if (!(result.heapBytes <= HEAP_LIMIT_BYTES)) {
      throw new Error(`${dir.name}: guest heap ${result.heapBytes} bytes is over ${HEAP_LIMIT_BYTES} (T12)`);
    }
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
