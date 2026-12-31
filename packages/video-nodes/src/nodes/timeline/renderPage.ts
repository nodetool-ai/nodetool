/**
 * The script of the headless render page, as one ES module.
 *
 * A source checkout bundles the web host's headless page on first use
 * so server renders pick up local changes to the editor's exporter.
 * Built installs read the bundle that `npm run build` writes to `dist/`.
 * Electron and Docker ship it as a registered package asset.
 */

import { fileURLToPath } from "node:url";
import { loadPackageAssetBytes } from "@nodetool-ai/config";

/** The web app, from `src/nodes/timeline/` or `dist/nodes/timeline/`. */
const WEB_ROOT = new URL("../../../../../web/", import.meta.url);
const PAGE_SOURCE = fileURLToPath(
  new URL("src/editor_host/timeline/components/render/headless/renderPage.ts", WEB_ROOT)
);

/**
 * `node:` built-ins that shared timeline modules import for their server
 * paths, mapped to the stubs the web build uses (`web/vite.config.ts`).
 */
const NODE_BUILTIN_STUBS: Record<string, string> = {
  "node:crypto": "crypto-stub.js",
  "node:fs": "fs-stub.js",
  "node:fs/promises": "fs-promises-stub.js",
  "node:path": "path-stub.js",
  "node:url": "url-stub.js"
};

/** Compile the page from the web sources. */
export async function bundleTimelineRenderPage(): Promise<string> {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [PAGE_SOURCE],
    bundle: true,
    // A module script: yoga-layout initializes with a top-level await.
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    // The loopback server delivers one module. Embed the exported synth's
    // samples and worklets so Chromium never requests a second asset path.
    loader: { ".wav": "dataurl", ".WAV": "dataurl", ".worklet.js": "dataurl" },
    // Workspace packages resolve to their sources, as Vite resolves them.
    conditions: ["nodetool-dev"],
    // Shared web modules read Vite's `import.meta.env`; the page has no
    // backend URL or Supabase project of its own, so every key is unset.
    define: {
      "import.meta.env": JSON.stringify({ MODE: "production", DEV: false, PROD: true, SSR: false })
    },
    logLevel: "silent",
    plugins: [
      {
        name: "stub-node-builtins",
        setup(build) {
          build.onResolve({ filter: /^node:/ }, (args) => ({
            path: fileURLToPath(
              new URL(
                `vite-node-stubs/${NODE_BUILTIN_STUBS[args.path] ?? "empty.js"}`,
                WEB_ROOT
              )
            )
          }));
        }
      }
    ]
  });
  const output = result.outputFiles[0];
  if (!output) throw new Error("The timeline render page bundle is empty");
  return output.text;
}

function isMissingDevSourceError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
    return true;
  }
  const errors = (error as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return errors.every(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as { location?: unknown }).location === null &&
      typeof (item as { text?: unknown }).text === "string" &&
      /Could not resolve/i.test((item as { text: string }).text)
  );
}

let pageScript: Promise<string> | undefined;

/** The page script, built once per process. */
export function loadTimelineRenderPage(): Promise<string> {
  pageScript ??= bundleTimelineRenderPage()
    .catch((error: unknown) => {
      if (!isMissingDevSourceError(error)) throw error;
      return new TextDecoder().decode(
        loadPackageAssetBytes(
          { pkg: "@nodetool-ai/video-nodes", path: "timeline-render-page.js" },
          import.meta.url
        )
      );
    })
    .catch((error: unknown) => {
      pageScript = undefined;
      throw error;
    });
  return pageScript;
}
