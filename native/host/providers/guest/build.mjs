// Builds the provider guest bundle: node build.mjs <out.js>
// One ES module with every offered HTTP provider and guest/entry.mjs. Node
// built-ins and native addons resolve to a module that throws when used, so a
// provider that reaches one fails at the call, not at load.
import { builtinModules } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
if (!out) {
  console.error("usage: node build.mjs <out.js>");
  process.exit(2);
}

const BLOCKED = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  "undici", "sharp", "ws", "node-av", "@napi-rs/canvas", "mediabunny",
  "@mediabunny/server", "node-llama-cpp", "@fugood/whisper.node",
  "onnxruntime-node", "onnxruntime-common", "@huggingface/transformers",
  "playwright", "playwright-core", "@nodetool-ai/browser",
  // The Node QuickJS worker's virtual file system. CodeAct here runs on the
  // Host's sandbox, and memfs needs Node at load.
  "memfs"
]);

const blocked = {
  name: "blocked-host-modules",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (args.path.startsWith("node:") || BLOCKED.has(args.path) || args.path.endsWith(".node")) {
        return { path: args.path, namespace: "blocked" };
      }
      return undefined;
    });
    b.onLoad({ filter: /.*/, namespace: "blocked" }, (args) => {
      const name = JSON.stringify(args.path);
      return {
        loader: "js",
        contents: `
          const fail = () => { throw new Error("not available in the provider guest: " + ${name}); };
          const proxy = new Proxy(fail, {
            get(_t, prop) {
              if (prop === "__esModule") return false;
              if (prop === "default") return proxy;
              if (prop === Symbol.toPrimitive || prop === "then") return undefined;
              return new Proxy(fail, { apply: fail, construct: fail, get: fail });
            },
            apply: fail,
            construct: fail
          });
          module.exports = proxy;`
      };
    });
  }
};

// The agent loop's packages, cut to what the guest runs: the runtime names
// and config names from their own files (runtime-slice.mjs,
// config-slice.mjs), no capability modules
// (capability-loaders.mjs), CodeAct on the Host's sandbox (sandbox.mjs), and
// no capability specs or price tables (trims.mjs).
const swaps = {
  name: "provider-guest-swaps",
  setup(b) {
    b.onResolve({ filter: /^@nodetool-ai\/runtime$/ }, (a) =>
      a.importer === join(here, "runtime-slice.mjs") ? undefined : { path: join(here, "runtime-slice.mjs") });
    b.onResolve({ filter: /^@nodetool-ai\/config$/ }, (a) =>
      a.importer === join(here, "config-slice.mjs") ? undefined : { path: join(here, "config-slice.mjs") });
    b.onResolve({ filter: /[\\/]module-loaders\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]capabilities[\\/]/.test(a.importer) ? { path: join(here, "capability-loaders.mjs") } : undefined);
    b.onResolve({ filter: /[\\/]js-sandbox\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]codeact[\\/]/.test(a.importer) ? { path: join(here, "sandbox.mjs") } : undefined);
    b.onResolve({ filter: /[\\/]js-sandbox-worker[\\/]interpreter\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]codeact[\\/]/.test(a.importer) ? { path: join(here, "trims.mjs") } : undefined);
    b.onResolve({ filter: /[\\/]metadata\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]capabilities[\\/]/.test(a.importer) || /[\\/]agents[\\/]src[\\/]codeact[\\/]/.test(a.importer)
        ? { path: join(here, "trims.mjs") } : undefined);
    b.onResolve({ filter: /[\\/]cost-calculator\.js$/ }, (a) =>
      /[\\/]runtime[\\/]src[\\/]/.test(a.importer) ? { path: join(here, "trims.mjs") } : undefined);
  }
};

// The `export *` modules of the protocol index that the guest imports from.
// The index re-exports about 90 modules, and esbuild keeps every one that a
// star export reaches. A module missing here fails the build with "No
// matching export".
const PROTOCOL_STAR_MODULES = new Set([
  "messages", "missing-runtime-package", "graph", "comfy-graph", "loop", "api-types",
  "custom-providers", "asset-file-name", "package-assets", "reasoning-effort", "gemini-models",
  "provider-failure", "builtin-packs", "cloud-profile", "sandbox-capability", "sandbox-host",
  "sandbox-package", "sandbox-wasm", "skill-document", "wasm-binary", "resource-id", "run-trace",
  "game-migration", "asset-generation", "nodetool-models", "predicates", "mcp-server-config",
  "workflow-document-revision", "audio-run"
]);
const protocolIndex = {
  name: "provider-guest-protocol-index",
  setup(b) {
    b.onLoad({ filter: /[\\/]protocol[\\/]src[\\/]index\.ts$/ }, (a) => ({
      loader: "ts",
      resolveDir: dirname(a.path),
      contents: readFileSync(a.path, "utf8")
        .split("\n")
        .filter((line) => {
          const star = /^export \* from "\.\/(.+)\.js";$/.exec(line);
          return !star || PROTOCOL_STAR_MODULES.has(star[1]);
        })
        .join("\n")
    }));
  }
};

const result = await build({
  entryPoints: [join(here, "entry.mjs")],
  outfile: out,
  bundle: true,
  format: "esm",
  platform: "browser",
  mainFields: ["module", "main"],
  conditions: ["nodetool-dev", "import", "default"],
  target: "es2022",
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
  plugins: [blocked, swaps, protocolIndex]
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.meta.json`, JSON.stringify(result.metafile));
