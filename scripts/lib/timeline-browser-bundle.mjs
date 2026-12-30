import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** Samples and benchmark probes serve one ESM file without Vite's asset server. */
export function bundleTimelineBrowser(entry) {
  return build({
    entryPoints: [fileURLToPath(entry)],
    bundle: true,
    write: false,
    minify: true,
    metafile: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["nodetool-dev"],
    loader: { ".wav": "dataurl", ".WAV": "dataurl", ".worklet.js": "dataurl" }
  });
}
