// Builds the migrate-only bundle of nodetool-migrate:
//   node build.mjs <outDir> [nodetool-migrate]
// It writes <outDir>/migrate.js and, with the helper binary, <outDir>/migrate.bin
// through `nodetool-migrate compile`. The bundle holds the MigrationRunner and
// the migrations of packages/models/dist, the node:sqlite API of the graph
// runner's guest, and no service module code.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { guestBuildOptions } from "../../graph-runner/guest/module-build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const guestHost = join(here, "../../graph-runner/guest/host");
const [outDir, compiler] = process.argv.slice(2);
if (!outDir) throw new Error("usage: build.mjs <outDir> [nodetool-migrate]");

const migrations = join(dirname(fileURLToPath(import.meta.resolve("@nodetool-ai/models"))), "migrations");
const ALIASES = {
  "nodetool-migrate:runner": join(migrations, "runner.js"),
  "nodetool-migrate:db-adapter": join(migrations, "db-adapter.js"),
  "nodetool-migrate:state": join(migrations, "state.js"),
  "nodetool-migrate:sqlite-baseline": join(migrations, "sqlite-baseline.js"),
  "nodetool-migrate:versions": join(migrations, "versions.js"),
  "node:sqlite": join(guestHost, "node-sqlite.mjs"),
  "node:crypto": join(here, "crypto.mjs"),
  "node:os": join(here, "os.mjs")
};
// A Node builtin or a host package outside this list fails the build: the
// helper has only SQLite, so nothing else may reach the bundle.
const aliasPlugin = {
  name: "nodetool-migrate-aliases",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (ALIASES[args.path]) return { path: ALIASES[args.path] };
      if (args.path.startsWith("node:")) return { errors: [{ text: `the migrate bundle has no ${args.path} (imported by ${args.importer})` }] };
      return undefined;
    });
  }
};

const outfile = join(outDir, "migrate.js");
const result = await build(await guestBuildOptions({ entry: join(here, "entry.mjs"), outfile, plugins: [aliasPlugin], logLevel: "silent" }));
const output = result.outputFiles.find((f) => f.path.endsWith(".js"));
mkdirSync(outDir, { recursive: true });
writeFileSync(outfile, output.contents);
// The npm packages in the bundle, for the license notices of the daemon package
// (scripts/release/daemon-notices.mjs). The text encoding banner is prebuilt, so
// the metafile leaves it out and only its module comments name its package.
const bundled = Object.values(result.metafile.outputs).flatMap(({ inputs }) => Object.keys(inputs).filter((input) => inputs[input].bytesInOutput > 0));
const bannerModules = Array.from(output.text.matchAll(/^\s*\/\/ (\S*node_modules\/\S+)$/gm), ([, path]) => path);
const packages = [...bundled, ...bannerModules].flatMap((path) => path.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1] ?? []);
writeFileSync(join(outDir, "migrate.packages.json"), `${JSON.stringify([...new Set(packages)].sort())}\n`);
let bytecode = null;
if (compiler) {
  bytecode = join(outDir, "migrate.bin");
  const run = spawnSync(compiler, ["compile", "--bundle", outfile, "--out", bytecode], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`migrate bundle: bytecode compile failed: ${run.stderr || run.error}`);
}
console.log(JSON.stringify({ bundle: outfile, bytecode, inputs: Object.keys(result.metafile.inputs).length }));
