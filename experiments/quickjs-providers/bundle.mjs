import { builtinModules } from "node:module";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
mkdirSync(distDir, { recursive: true });

const BLOCKED_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  "undici",
  "sharp",
  "ws",
  "node-av",
  "@napi-rs/canvas",
  "mediabunny",
  "@mediabunny/server"
]);

export function createBlockedHostPlugin(recordedImports) {
  return {
    name: "blocked-host-modules",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.path.startsWith("node:") || BLOCKED_MODULES.has(args.path)) {
          recordedImports?.add(args.path);
          return { path: args.path, namespace: "blocked-host" };
        }
      });
      b.onLoad({ filter: /.*/, namespace: "blocked-host" }, (args) => {
        const mod = JSON.stringify(args.path);
        return {
          contents: `
            const fail = () => {
              throw new Error("Blocked host/Node module accessed in QuickJS sandbox: " + ${mod});
            };
            const proxy = new Proxy(fail, {
              get(_target, prop) {
                if (prop === "__esModule") return false;
                if (prop === Symbol.toStringTag) return "BlockedHostModule";
                if (prop === "default") return proxy;
                return new Proxy(fail, {
                  apply() { fail(); },
                  construct() { fail(); },
                  get() { fail(); }
                });
              },
              apply() { fail(); },
              construct() { fail(); }
            });
            module.exports = proxy;
          `,
          loader: "js"
        };
      });
    }
  };
}

const commonOptions = {
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: "none",
  metafile: true,
  logLevel: "warning"
};

export async function buildAllBundles() {
  const vendors = ["openai", "groq", "anthropic", "gemini"];
  const sizes = {
    vendors: {},
    protocolAndConfig: {},
    sharedBase: {},
    allVendorsCombined: {},
    polyfills: {}
  };

  // 1. Measure each individual polyfill minified size.
  const polyfillFiles = [
    "text-encoding.mjs",
    "url.mjs",
    "abort.mjs",
    "streams.mjs",
    "formdata.mjs",
    "fetch.mjs",
    "console.mjs",
    "index.mjs"
  ];
  for (const file of polyfillFiles) {
    const res = await build({
      ...commonOptions,
      entryPoints: [join(here, "guest/polyfills", file)],
      write: false
    });
    const sourceBytes = statSync(join(here, "guest/polyfills", file)).size;
    sizes.polyfills[file] = {
      sourceBytes,
      bundledBytes: res.outputFiles[0].contents.length
    };
  }

  // 2. Measure @nodetool-ai/protocol + @nodetool-ai/config (already in graph-runner).
  {
    const blocked = new Set();
    const outfile = join(distDir, "protocol-config-base.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
          import "./guest/polyfills/index.mjs";
          import * as p from "@nodetool-ai/protocol";
          import * as c from "@nodetool-ai/config";
          globalThis.__exp.report(JSON.stringify({ protocolExports: Object.keys(p).length, configExports: Object.keys(c).length }));
        `,
        resolveDir: here,
        loader: "js"
      },
      outfile,
      plugins: [createBlockedHostPlugin(blocked)]
    });
    sizes.protocolAndConfig = {
      outfile,
      bytes: statSync(outfile).size,
      blockedModules: [...blocked].sort()
    };
  }

  // 3. Measure shared base (polyfills + BaseProvider + protocol + config + genai-prices).
  {
    const blocked = new Set();
    const outfile = join(distDir, "shared-base.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
          import "./guest/polyfills/index.mjs";
          import { BaseProvider } from "../../packages/runtime/dist/providers/base-provider.js";
          globalThis.__exp.report(JSON.stringify({ baseProvider: typeof BaseProvider }));
        `,
        resolveDir: here,
        loader: "js"
      },
      outfile,
      plugins: [createBlockedHostPlugin(blocked)]
    });
    sizes.sharedBase = {
      outfile,
      bytes: statSync(outfile).size,
      deltaOverProtocolConfigBytes:
        statSync(outfile).size - sizes.protocolAndConfig.bytes,
      blockedModules: [...blocked].sort()
    };
  }

  // 4. Build each vendor bundle.
  for (const vendor of vendors) {
    const blocked = new Set();
    const outfile = join(distDir, `${vendor}.mjs`);
    const res = await build({
      ...commonOptions,
      entryPoints: [join(here, "guest", `entry-${vendor}.mjs`)],
      outfile,
      plugins: [createBlockedHostPlugin(blocked)]
    });
    const totalBytes = statSync(outfile).size;
    const outputKey = Object.keys(res.metafile.outputs)[0];
    const inputSizes = res.metafile.outputs[outputKey].inputs;
    const sdkBytes = Object.entries(inputSizes)
      .filter(
        ([k]) =>
          k.includes("node_modules/openai/") ||
          k.includes("node_modules/@anthropic-ai/sdk/")
      )
      .reduce((acc, [, v]) => acc + v.bytesInOutput, 0);

    sizes.vendors[vendor] = {
      outfile,
      totalBytes,
      deltaOverProtocolConfigBytes: totalBytes - sizes.protocolAndConfig.bytes,
      deltaOverSharedBaseBytes: totalBytes - sizes.sharedBase.bytes,
      vendorSdkBytes: sdkBytes,
      blockedModules: [...blocked].sort()
    };
  }

  // 5. Measure all four vendors combined in one bundle.
  {
    const blocked = new Set();
    const outfile = join(distDir, "all-vendors.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
          import "./guest/polyfills/index.mjs";
          import { OpenAIProvider } from "../../packages/runtime/dist/providers/openai-provider.js";
          import { GroqProvider } from "../../packages/runtime/dist/providers/groq-provider.js";
          import { AnthropicProvider } from "../../packages/runtime/dist/providers/anthropic-provider.js";
          import { GeminiProvider } from "../../packages/runtime/dist/providers/gemini-provider.js";
          globalThis.__exp.report(JSON.stringify({ count: [OpenAIProvider, GroqProvider, AnthropicProvider, GeminiProvider].length }));
        `,
        resolveDir: here,
        loader: "js"
      },
      outfile,
      plugins: [createBlockedHostPlugin(blocked)]
    });
    const totalBytes = statSync(outfile).size;
    sizes.allVendorsCombined = {
      outfile,
      totalBytes,
      deltaOverProtocolConfigBytes: totalBytes - sizes.protocolAndConfig.bytes,
      deltaOverSharedBaseBytes: totalBytes - sizes.sharedBase.bytes,
      blockedModules: [...blocked].sort()
    };
  }

  // 6. Build negative sandbox-isolation probe bundle (must throw on blocked host module).
  {
    const outfile = join(distDir, "blocked-probe.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
          import fs from "node:fs";
          let caught = null;
          try {
            fs.readFileSync("/etc/passwd");
          } catch (err) {
            caught = String(err?.message ?? err);
          }
          globalThis.__exp.report(JSON.stringify({ blockedError: caught }));
        `,
        resolveDir: here,
        loader: "js"
      },
      outfile,
      plugins: [createBlockedHostPlugin()]
    });
  }

  writeFileSync(join(distDir, "bundle-sizes.json"), JSON.stringify(sizes, null, 2));
  console.log("Built bundles cleanly:");
  for (const v of vendors) {
    const s = sizes.vendors[v];
    console.log(
      `  ${v.padEnd(10)} total=${(s.totalBytes / 1024).toFixed(1)} KiB  overProtCfg=+${(s.deltaOverProtocolConfigBytes / 1024).toFixed(1)} KiB  overBase=+${(s.deltaOverSharedBaseBytes / 1024).toFixed(1)} KiB  sdk=${(s.vendorSdkBytes / 1024).toFixed(1)} KiB`
    );
  }
  console.log(
    `  prot+cfg   ${(sizes.protocolAndConfig.bytes / 1024).toFixed(1)} KiB  sharedBase=${(sizes.sharedBase.bytes / 1024).toFixed(1)} KiB  combined=${(sizes.allVendorsCombined.totalBytes / 1024).toFixed(1)} KiB (+${(sizes.allVendorsCombined.deltaOverProtocolConfigBytes / 1024).toFixed(1)} KiB over prot+cfg)`
  );
  return sizes;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildAllBundles();
}
