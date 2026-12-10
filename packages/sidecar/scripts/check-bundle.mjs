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
const size = statSync(BUNDLE).size;
console.log(
  `check:bundle: ${inputs.inputs} inputs from ${inputs.packages} packages, ` +
    `${closure.packages} packages in the production closure, ` +
    `${stubbed.length} native addon imports stubbed (${stubbed.map((input) => input.slice("native-addon:".length)).join(", ") || "none"}), ` +
    `dist/sidecar.mjs ${(size / 1024 / 1024).toFixed(1)} MiB, ${violations.length} violations`
);
process.exit(violations.length > 0 ? 1 : 0);
