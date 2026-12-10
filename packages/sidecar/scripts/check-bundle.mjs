// npm run check:bundle: fails when dist/ holds a .node file, when an input
// of dist/sidecar.mjs is a .node file, a native addon package or a forbidden
// package, or when the production dependency closure holds a forbidden
// package (sidecar.md 4.1, rules R1 and R4). Run `npm run bundle` first.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { inspectClosure, inspectMetafile, nodeFilesIn } from "./guard.mjs";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(PACKAGE_DIR, "dist");
const BUNDLE = join(DIST, "sidecar.mjs");
const METAFILE = join(DIST, "sidecar.meta.json");

if (!existsSync(BUNDLE) || !existsSync(METAFILE)) {
  console.error("check:bundle: dist/sidecar.mjs or its metafile is missing. Run `npm run bundle` first.");
  process.exit(1);
}

const metafile = JSON.parse(readFileSync(METAFILE, "utf8"));
// esbuild writes input paths relative to its working folder, the package folder.
const inputs = inspectMetafile(metafile, PACKAGE_DIR);
const closure = inspectClosure(PACKAGE_DIR);
const nodeFiles = nodeFilesIn(DIST).map((file) => `native addon file in dist: ${file}`);
const stubbed = Object.keys(metafile.inputs).filter((input) => input.startsWith("native-addon:"));

if (inputs.inputs === 0 || closure.packages === 0) {
  console.error(`check:bundle: inspected nothing (${inputs.inputs} inputs, ${closure.packages} packages)`);
  process.exit(1);
}

const violations = [...nodeFiles, ...inputs.violations, ...closure.violations];
for (const violation of violations) console.error(`check:bundle: ${violation}`);
const entrySize = statSync(BUNDLE).size;
const chunkOutputs = Object.entries(metafile.outputs).filter(([file]) => file.endsWith(".mjs"));
const totalSize = chunkOutputs.reduce((sum, [, info]) => sum + (info.bytes ?? 0), 0);
const entryOutputKey = chunkOutputs.find(([file]) => file === "dist/sidecar.mjs" || file.endsWith("/sidecar.mjs"))?.[0];
const eagerSet = new Set(entryOutputKey ? [entryOutputKey] : []);
const queue = entryOutputKey ? [entryOutputKey] : [];
while (queue.length > 0) {
  const current = queue.shift();
  for (const imp of metafile.outputs[current]?.imports ?? []) {
    if (imp.kind === "import-statement" && metafile.outputs[imp.path] && !eagerSet.has(imp.path)) {
      eagerSet.add(imp.path);
      queue.push(imp.path);
    }
  }
}
const eagerSize = [...eagerSet].reduce((sum, file) => sum + (metafile.outputs[file]?.bytes ?? 0), 0);
console.log(
  `check:bundle: ${inputs.inputs} inputs from ${inputs.packages} packages, ` +
    `${closure.packages} packages in the production closure, ` +
    `${stubbed.length} native addon imports stubbed (${stubbed.map((input) => input.slice("native-addon:".length)).join(", ") || "none"}), ` +
    `entry dist/sidecar.mjs ${(entrySize / 1024 / 1024).toFixed(2)} MiB, ` +
    `eager ${(eagerSize / 1024 / 1024).toFixed(2)} MiB (${eagerSet.size} chunk(s)), ` +
    `total ${(totalSize / 1024 / 1024).toFixed(2)} MiB (${chunkOutputs.length} chunk(s)), ` +
    `${violations.length} violations`
);
process.exit(violations.length > 0 ? 1 : 0);
