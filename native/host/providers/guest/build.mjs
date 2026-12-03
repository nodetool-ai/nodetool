// Builds the provider guest bundle: node build.mjs <out.js>
// One ES module with every offered HTTP provider and guest/entry.mjs. Node
// built-ins and native addons resolve to a module that throws when used, so a
// provider that reaches one fails at the call, not at load.
import { builtinModules } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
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
// from their own files (runtime-slice.mjs), no capability modules
// (capability-loaders.mjs) and CodeAct on the Host's sandbox (sandbox.mjs).
const swaps = {
  name: "provider-guest-swaps",
  setup(b) {
    b.onResolve({ filter: /^@nodetool-ai\/runtime$/ }, (a) =>
      a.importer === join(here, "runtime-slice.mjs") ? undefined : { path: join(here, "runtime-slice.mjs") });
    b.onResolve({ filter: /[\\/]module-loaders\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]capabilities[\\/]/.test(a.importer) ? { path: join(here, "capability-loaders.mjs") } : undefined);
    b.onResolve({ filter: /[\\/]js-sandbox\.js$/ }, (a) =>
      /[\\/]agents[\\/]src[\\/]codeact[\\/]/.test(a.importer) ? { path: join(here, "sandbox.mjs") } : undefined);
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
  plugins: [blocked, swaps]
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.meta.json`, JSON.stringify(result.metafile));
