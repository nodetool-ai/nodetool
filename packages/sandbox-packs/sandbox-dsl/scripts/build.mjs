/**
 * Build the pack's guest modules from `packages/dsl/src/generated`.
 *
 * The DSL's namespace files are TypeScript whose only runtime import is
 * `../core.js`; every type in a signature is erased. So the build is a
 * per-file transform, not a bundle: one guest module per namespace, all of
 * them sharing the one `core.js` this pack ships by hand. Bundling instead
 * would inline that core into all 71 entries.
 *
 * The manifest's `sandboxModules` list is written from the same pass, so the
 * pack cannot declare a module it did not build.
 *
 *   node packages/sandbox-packs/sandbox-dsl/scripts/build.mjs
 *   node packages/sandbox-packs/sandbox-dsl/scripts/build.mjs --check
 *
 * Each module also gets a declaration file under `types/`, mirroring
 * `sandbox/`: `types/generated/<namespace>.d.ts` from the same TypeScript
 * source, through TypeScript's isolated declaration emit. The host type-checks
 * a guest program against these before it runs (packages/agents
 * `typecheckDslProgram`). `types/core.d.ts`, `types/types.d.ts` and
 * `types/index.d.ts` are hand-written beside the hand-written `core.js` and
 * `index.js`.
 *
 * `--check` writes nothing and exits non-zero when the built output differs
 * from what is committed. The pack carries its own copy of the DSL, so it can
 * rot against `packages/dsl` exactly the way that directory rotted against the
 * node registry — and this copy is what agents author against.
 */

import { createRequire } from "node:module";
import { readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
/** @type {import("esbuild")} */
const esbuild = require("esbuild");
/** @type {import("typescript")} */
const ts = require("typescript");

const here = dirname(fileURLToPath(import.meta.url));
const packDir = join(here, "..");
const generatedSource = join(packDir, "..", "..", "dsl", "src", "generated");
const generatedOut = join(packDir, "sandbox", "generated");
const typesOut = join(packDir, "types", "generated");

const banner = "// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit\n";

const check = process.argv.includes("--check");

/** Built files, path → contents. Written at the end, or compared under --check. */
const outputs = new Map();
/** Paths that differ from what is on disk. */
const stale = [];

function emit(path, contents) {
  outputs.set(path, contents);
  if (!check) return;
  let current = null;
  try {
    current = readFileSync(path, "utf8");
  } catch {
    // Missing counts as stale, reported by the null comparison below.
  }
  if (current !== contents) stale.push(path);
}

if (!check) {
  rmSync(generatedOut, { recursive: true, force: true });
  mkdirSync(generatedOut, { recursive: true });
  rmSync(typesOut, { recursive: true, force: true });
  mkdirSync(typesOut, { recursive: true });
}

/**
 * A module's declarations, from its TypeScript source. Isolated declaration
 * emit needs no module resolution, so the output depends on this one file
 * alone. A diagnostic means an export the emitter had to widen to `any`, which
 * would pass every program; it fails the build instead.
 */
function declarationsFor(source, fileName) {
  const result = ts.transpileDeclaration(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  });
  if (result.diagnostics && result.diagnostics.length > 0) {
    const messages = result.diagnostics.map((diagnostic) => {
      const where =
        diagnostic.file && diagnostic.start !== undefined
          ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
          : undefined;
      const position = where ? `:${where.line + 1}:${where.character + 1}` : "";
      return `  ${fileName}${position} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`;
    });
    throw new Error(`Declaration emit failed:\n${messages.join("\n")}`);
  }
  return result.outputText;
}

const sources = readdirSync(generatedSource)
  .filter((file) => file.endsWith(".ts"))
  .sort();

const modules = [];
let bytes = 0;
for (const file of sources) {
  const stem = file.replace(/\.ts$/, "");
  const source = readFileSync(join(generatedSource, file), "utf8");
  emit(join(typesOut, `${stem}.d.ts`), banner + declarationsFor(source, file));
  const built = await esbuild.transform(source, {
    loader: "ts",
    format: "esm",
    target: "es2022",
    sourcefile: file
  });
  const code = `${banner}${built.code}`;
  emit(join(generatedOut, `${stem}.js`), code);
  bytes += Buffer.byteLength(code, "utf8");
  if (stem === "index") continue;
  modules.push({ name: stem, kind: "js", file: `sandbox/generated/${stem}.js` });
}

modules.sort((left, right) => (left.name < right.name ? -1 : 1));
// The root is hand-written: it exports `workflow` from the core alongside the
// generated namespaces, which the generated barrel alone cannot do.
modules.unshift({ name: ".", kind: "js", file: "sandbox/index.js" });

const authoringSource = join(packDir, "..", "..", "dsl", "src", "authoring.ts");
const authoringText = readFileSync(authoringSource, "utf8");
const authoring = await esbuild.transform(authoringText, { loader: "ts", format: "esm", target: "es2022" });
emit(join(packDir, "sandbox", "authoring.js"), banner + authoring.code);
emit(join(packDir, "types", "authoring.d.ts"), banner + declarationsFor(authoringText, "authoring.ts"));

const manifestPath = join(packDir, "package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.nodetool.sandboxModules = modules;
manifest.nodetool.internal = ["sandbox/core.js", "sandbox/authoring.js", "sandbox/generated/index.js"];
emit(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

if (check) {
  if (stale.length > 0) {
    console.error(
      `sandbox-dsl is stale — ${stale.length === 1 ? "1 file differs" : `${stale.length} files differ`} from @nodetool-ai/dsl:`
    );
    for (const path of stale.slice(0, 10)) console.error(`  ${path}`);
    if (stale.length > 10) console.error(`  … and ${stale.length - 10} more`);
    console.error("Run `npm run build:sandbox-dsl` and commit the result.");
    process.exit(1);
  }
  console.log(`sandbox-dsl is up to date (${modules.length} modules).`);
} else {
  for (const [path, contents] of outputs) writeFileSync(path, contents);
}

const core = Buffer.byteLength(readFileSync(join(packDir, "sandbox", "core.js"), "utf8"), "utf8");
console.log(
  `${modules.length} modules, ${bytes} bytes of generated JavaScript, ${core} bytes of core`
);
