// Builds the provider sidecar: node build.mjs <out.mjs>
// One ES module for Node with the HTTP providers and main.mjs. Native addons
// resolve to a module that throws when used, so the sidecar ships no .node
// file (sidecar.md R4) and a provider that reaches one fails at the call.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));

const BLOCKED = new Set([
  "sharp", "node-av", "@napi-rs/canvas", "mediabunny", "@mediabunny/server", "node-llama-cpp",
  "@fugood/whisper.node", "onnxruntime-node", "onnxruntime-common", "@huggingface/transformers",
  "playwright", "playwright-core", "@nodetool-ai/browser", "better-sqlite3", "keytar"
]);

const blocked = {
  name: "blocked-native-modules",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (BLOCKED.has(args.path) || args.path.endsWith(".node")) return { path: args.path, namespace: "blocked" };
      return undefined;
    });
    b.onLoad({ filter: /.*/, namespace: "blocked" }, (args) => {
      const name = JSON.stringify(args.path);
      return {
        loader: "js",
        contents: `
          const fail = () => { throw new Error("not available in the provider sidecar: " + ${name}); };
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

const out = process.argv[2];
if (!out) {
  console.error("usage: node build.mjs <out.mjs>");
  process.exit(2);
}
mkdirSync(dirname(out), { recursive: true });
await build({
  entryPoints: [join(here, "main.mjs")],
  outfile: out,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  // The dependency graph of the former provider guest, which has no
  // @nodetool-ai/models and no database.
  mainFields: ["module", "main"],
  conditions: ["nodetool-guest", "nodetool-dev", "import", "default"],
  banner: { js: 'import { createRequire as __sidecarRequire } from "node:module"; const require = __sidecarRequire(import.meta.url);' },
  minifySyntax: true,
  legalComments: "none",
  logLevel: "warning",
  plugins: [blocked]
});
