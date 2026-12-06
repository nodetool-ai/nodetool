// Bundles one spike entry for the graph runner's QuickJS guest.
//   node bundle.mjs <entry.mjs> <out.js> [--unmodified] [--report <file.json>]
// --unmodified uses guest/module-contract.mjs as it is. Without it the
// spike's changes in contract-changes.mjs apply to the in-memory table only.
// Prints the bundle size, the contract problems and the modules by package.
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { capabilityPlugins } from "../../guest/host/plugins.mjs";
import { hostModulesPlugin } from "../../guest/host-modules.mjs";
import { lazyTextEncodingBanner } from "../../guest/text-encoding-banner.mjs";
import { bundleAssetPlugins, enableBundleAssets, writeBundleAssets } from "../../guest/bundle-assets-build.mjs";
import { contractKey, contractPlugin, checkContract } from "../../guest/module-contract-build.mjs";
import { ModuleGraph } from "../../guest/contract-analysis.mjs";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const unmodified = flag("--unmodified");
const reportFile = option("--report");
const [entry, outfile] = args;
mkdirSync(dirname(outfile), { recursive: true });
enableBundleAssets();

let spikePlugins = [];
if (!unmodified) {
  const changes = await import("./contract-changes.mjs");
  changes.apply();
  spikePlugins = changes.plugins();
}
const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile,
  banner: { js: await lazyTextEncodingBanner() },
  write: false,
  metafile: true,
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: "none",
  logLevel: "silent",
  logLimit: 0,
  plugins: [...spikePlugins, ...capabilityPlugins(), ...bundleAssetPlugins(), hostModulesPlugin(), contractPlugin()],
}).catch((error) => {
  for (const e of error.errors ?? [error]) console.error(`ERROR ${e.location?.file ?? ""}:${e.location?.line ?? ""} ${e.text ?? e.message}`);
  process.exit(1);
});
for (const w of result.warnings.slice(0, 20)) console.error(`WARN ${w.location?.file}:${w.location?.line} ${w.text}`);
const graph = new ModuleGraph(result.metafile, (spec) => contractKey(spec) !== null);
const problems = await checkContract(graph.importedNames(), { complete: false });
const js = result.outputFiles.find((f) => f.path.endsWith(".js"));
writeFileSync(outfile, js.text);
for (const f of result.outputFiles) if (f !== js) writeFileSync(f.path, f.contents);
writeBundleAssets(outfile);

const out = Object.values(result.metafile.outputs).find((o) => o.entryPoint);
const bytes = new Map();
for (const [path, { bytesInOutput }] of Object.entries(out.inputs)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path) ?? /packages\/([^/]+)/.exec(path) ?? [null, path.split("/").slice(0, 3).join("/")];
  bytes.set(m[1], (bytes.get(m[1]) ?? 0) + bytesInOutput);
}
console.log(`bundle ${outfile} ${js.text.length} bytes, ${Object.keys(out.inputs).length} modules`);
console.log([...bytes].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `  ${k} ${v}`).join("\n"));
console.log(`contract problems: ${problems.length}`);
for (const p of problems) console.log(`  - ${p}`);
if (reportFile) writeFileSync(reportFile, JSON.stringify({ problems, metafile: result.metafile }));
