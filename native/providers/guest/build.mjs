// Builds the provider guest bundle: node build.mjs [--out] <out.js>
// One ES module with every offered HTTP provider and guest/entry.mjs. Node
// built-ins and native addons resolve to a module that throws when used, so a
// provider that reaches one fails at the call, not at load.
import { builtinModules } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

/**
 * Shared esbuild resolver settings for the provider guest bundle.
 * Imported by `scripts/check-guest-exports.mjs` so the export audit resolves
 * the exact same dependency graph as the shipped guest bundle.
 */
export const PROVIDER_GUEST_RESOLVE_OPTIONS = {
  platform: "browser",
  mainFields: ["module", "main"],
  conditions: ["nodetool-guest", "nodetool-dev", "import", "default"]
};

const here = dirname(fileURLToPath(import.meta.url));

const BLOCKED = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  "undici", "sharp", "ws", "node-av", "@napi-rs/canvas", "mediabunny",
  "@mediabunny/server", "node-llama-cpp", "@fugood/whisper.node",
  "onnxruntime-node", "onnxruntime-common", "@huggingface/transformers",
  "playwright", "playwright-core", "@nodetool-ai/browser",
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

async function main() {
  const argv = process.argv.slice(2);
  const out = argv[0] === "--out" ? argv[1] : argv[0];
  if (!out) {
    console.error("usage: node build.mjs [--out] <out.js>");
    process.exit(2);
  }
  const result = await build({
    entryPoints: [join(here, "entry.mjs")],
    outfile: out,
    bundle: true,
    format: "esm",
    ...PROVIDER_GUEST_RESOLVE_OPTIONS,
    target: "es2022",
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: "none",
    metafile: true,
    logLevel: "warning",
    plugins: [blocked]
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(`${out}.meta.json`, JSON.stringify(result.metafile));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
