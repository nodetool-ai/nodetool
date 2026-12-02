import { builtinModules } from "node:module";
import { mkdirSync, writeFileSync, statSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { ALL_PROVIDERS } from "./providers-catalog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
const providersDistDir = join(distDir, "providers");
mkdirSync(providersDistDir, { recursive: true });

const BLOCKED_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  "undici",
  "sharp",
  "ws",
  "node-av",
  "@napi-rs/canvas",
  "mediabunny",
  "@mediabunny/server",
  "node-llama-cpp",
  "@fugood/whisper.node",
  "onnxruntime-node",
  "onnxruntime-common",
  "@huggingface/transformers",
  "playwright",
  "playwright-core",
  "@nodetool-ai/browser"
]);

export function createBlockedHostPlugin(recordedImports) {
  return {
    name: "blocked-host-modules",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (
          args.path.startsWith("node:") ||
          BLOCKED_MODULES.has(args.path) ||
          args.path.endsWith(".node")
        ) {
          recordedImports?.add(args.path);
          return { path: args.path, namespace: "blocked-host" };
        }
      });
      b.onLoad({ filter: /.*/, namespace: "blocked-host" }, async (args) => {
        const mod = JSON.stringify(args.path);
        // For Node builtins, generate real ESM named exports so static named
        // imports like `import { randomUUID } from "node:crypto"` throw our
        // explicit blocked-module error instead of `TypeError: not a function`.
        let namedExports = "";
        if (args.path.startsWith("node:") || builtinModules.includes(args.path)) {
          try {
            const real = await import(args.path.startsWith("node:") ? args.path : `node:${args.path}`);
            const validIdent = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
            const reserved = new Set([
              "default", "delete", "export", "import", "class", "function",
              "return", "var", "let", "const", "new", "void", "typeof", "in",
              "of", "if", "else", "for", "while", "do", "switch", "case",
              "break", "continue", "try", "catch", "finally", "throw", "with",
              "yield", "await", "enum", "extends", "super", "this", "true",
              "false", "null"
            ]);
            const names = Object.keys(real).filter((k) => validIdent.test(k) && !reserved.has(k));
            namedExports = names.map((k) => `export const ${k} = fail;`).join("\n");
          } catch {}
        }
        if (namedExports) {
          return {
            contents: `
              const fail = () => {
                throw new Error("Blocked host/Node module accessed in QuickJS sandbox: " + ${mod});
              };
              const proxy = new Proxy(fail, {
                get(_target, prop) {
                  if (prop === "__esModule") return true;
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
              export default proxy;
              ${namedExports}
            `,
            loader: "js"
          };
        }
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
    cppWebApis: {}
  };

  // 1. Measure each C++ native Web API and Option B host module (LOC and source bytes).
  const cppModules = [
    ["web_text_encoding", ["web_text_encoding.h", "web_text_encoding.cpp"]],
    ["web_url", ["web_url.h", "web_url.cpp"]],
    ["web_abort", ["web_abort.h", "web_abort.cpp"]],
    ["web_streams", ["web_streams.h", "web_streams.cpp"]],
    ["web_fetch", ["web_fetch.h", "web_fetch.cpp"]],
    ["fetch_client", ["fetch_client.h", "fetch_client.cpp"]],
    ["web_crypto", ["web_crypto.h", "web_crypto.cpp"]],
    ["web_process", ["web_process.h", "web_process.cpp"]],
    ["web_loopback_http", ["web_loopback_http.h", "web_loopback_http.cpp"]],
    ["qjs_util", ["qjs_util.h"]]
  ];
  for (const [label, files] of cppModules) {
    let bytes = 0;
    let lines = 0;
    for (const f of files) {
      const p = join(here, "host", f);
      bytes += statSync(p).size;
      lines += readFileSync(p, "utf8").split("\n").length;
    }
    sizes.cppWebApis[label] = { files, bytes, lines };
  }

  // 2. Measure @nodetool-ai/protocol + @nodetool-ai/config (already in graph-runner).
  {
    const blocked = new Set();
    const outfile = join(distDir, "protocol-config-base.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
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

  // 3. Measure shared base (BaseProvider + protocol + config + genai-prices).
  {
    const blocked = new Set();
    const outfile = join(distDir, "shared-base.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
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

  // 4. Build each vendor bundle (ZERO JS polyfills).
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

  // 5. Measure all four vendors combined in one bundle (ZERO JS polyfills).
  {
    const blocked = new Set();
    const outfile = join(distDir, "all-vendors.mjs");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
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

  // 7. Build Option B subprocess/crypto/loopback test bundle (zero JS polyfills).
  {
    const outfile = join(distDir, "subprocess.mjs");
    await build({
      ...commonOptions,
      entryPoints: [join(here, "guest/entry-subprocess.mjs")],
      outfile,
      plugins: [createBlockedHostPlugin()]
    });
  }

  // 8. Build standalone bundles for ALL 74 providers (zero JS polyfills).
  const embeddedManifests = {
    higgsfield: {
      pkg: "@nodetool-ai/higgsfield-nodes",
      path: "higgsfield-manifest.json",
      file: "../../packages/higgsfield-nodes/src/higgsfield-manifest.json"
    }
  };
  sizes.allProviders = {};
  const bundleErrors = [];
  for (const p of ALL_PROVIDERS) {
    const blocked = new Set();
    const outfile = join(providersDistDir, `${p.id}.mjs`);
    const manifestCfg = embeddedManifests[p.id];
    const manifestSetup = manifestCfg
      ? `
            import { registerPackageAssetJson } from "@nodetool-ai/config";
            import embeddedManifest from ${JSON.stringify(manifestCfg.file)};
            registerPackageAssetJson({ pkg: ${JSON.stringify(manifestCfg.pkg)}, path: ${JSON.stringify(manifestCfg.path)} }, embeddedManifest);
        `
      : "";
    try {
      await build({
        ...commonOptions,
        stdin: {
          contents: `
            ${manifestSetup}
            import { ${p.exportName} } from ${JSON.stringify(p.importPath)};
            import { runProviderCase } from "./guest/run-provider-case.mjs";
            const args = JSON.parse(globalThis.__exp.argsJson);
            const result = await runProviderCase(${p.exportName}, args, () => globalThis.__exp.nowMs());
            globalThis.__exp.report(JSON.stringify(result));
          `,
          resolveDir: here,
          loader: "js"
        },
        outfile,
        plugins: [createBlockedHostPlugin(blocked)]
      });
      const totalBytes = statSync(outfile).size;
      sizes.allProviders[p.id] = {
        ok: true,
        category: p.category,
        exportName: p.exportName,
        outfile,
        totalBytes,
        deltaOverProtocolConfigBytes: totalBytes - sizes.protocolAndConfig.bytes,
        deltaOverSharedBaseBytes: totalBytes - sizes.sharedBase.bytes,
        blockedModules: [...blocked].sort()
      };
    } catch (err) {
      const msg = String(err?.message ?? err);
      bundleErrors.push({ id: p.id, error: msg });
      sizes.allProviders[p.id] = {
        ok: false,
        category: p.category,
        exportName: p.exportName,
        error: msg,
        blockedModules: [...blocked].sort()
      };
    }
  }

  // 9. Measure ALL HTTP + pure-JS providers combined in one single bundle.
  {
    const httpAndJs = ALL_PROVIDERS.filter(
      (p) =>
        p.category !== "chrome-extension" &&
        p.category !== "in-process-native" &&
        sizes.allProviders[p.id]?.ok
    );
    const blocked = new Set();
    const outfile = join(distDir, "all-http-providers.mjs");
    const imports = httpAndJs
      .map((p, i) => `import { ${p.exportName} as P${i} } from ${JSON.stringify(p.importPath)};`)
      .join("\n");
    const refs = httpAndJs.map((_, i) => `P${i}`).join(", ");
    await build({
      ...commonOptions,
      stdin: {
        contents: `
          ${imports}
          globalThis.__exp.report(JSON.stringify({ count: [${refs}].length }));
        `,
        resolveDir: here,
        loader: "js"
      },
      outfile,
      plugins: [createBlockedHostPlugin(blocked)]
    });
    const totalBytes = statSync(outfile).size;
    sizes.allHttpProvidersCombined = {
      count: httpAndJs.length,
      outfile,
      totalBytes,
      deltaOverProtocolConfigBytes: totalBytes - sizes.protocolAndConfig.bytes,
      deltaOverSharedBaseBytes: totalBytes - sizes.sharedBase.bytes,
      blockedModules: [...blocked].sort()
    };
  }

  writeFileSync(join(distDir, "bundle-sizes.json"), JSON.stringify(sizes, null, 2));
  console.log("Built bundles cleanly (zero JS polyfills):");
  for (const v of vendors) {
    const s = sizes.vendors[v];
    console.log(
      `  ${v.padEnd(10)} total=${(s.totalBytes / 1024).toFixed(1)} KiB  overProtCfg=+${(s.deltaOverProtocolConfigBytes / 1024).toFixed(1)} KiB  overBase=+${(s.deltaOverSharedBaseBytes / 1024).toFixed(1)} KiB  sdk=${(s.vendorSdkBytes / 1024).toFixed(1)} KiB`
    );
  }
  console.log(
    `  prot+cfg   ${(sizes.protocolAndConfig.bytes / 1024).toFixed(1)} KiB  sharedBase=${(sizes.sharedBase.bytes / 1024).toFixed(1)} KiB  4-vendor=${(sizes.allVendorsCombined.totalBytes / 1024).toFixed(1)} KiB (+${(sizes.allVendorsCombined.deltaOverProtocolConfigBytes / 1024).toFixed(1)} KiB)`
  );
  console.log(
    `  all-${ALL_PROVIDERS.length}    built=${ALL_PROVIDERS.length - bundleErrors.length}/${ALL_PROVIDERS.length}  all-http-combined(${sizes.allHttpProvidersCombined.count})=${(sizes.allHttpProvidersCombined.totalBytes / 1024).toFixed(1)} KiB (+${(sizes.allHttpProvidersCombined.deltaOverProtocolConfigBytes / 1024).toFixed(1)} KiB over prot+cfg)`
  );
  if (bundleErrors.length > 0) {
    console.log("  Bundle errors:");
    for (const e of bundleErrors) console.log(`    ${e.id}: ${e.error}`);
  }
  return sizes;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildAllBundles();
}
