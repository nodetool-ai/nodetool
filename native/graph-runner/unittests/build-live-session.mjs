import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { capabilityPlugins } from "../guest/host/plugins.mjs";
import { parityPlugins } from "../guest/parity/profile.mjs";
import { providerCapabilitiesPlugin } from "../guest/provider-capabilities-plugin.mjs";
import { textEncodingBanner } from "../guest/text-encoding-banner.mjs";

const outfile = process.argv[2];
if (!outfile) {
  console.error("usage: node build-live-session.mjs <outfile>");
  process.exit(2);
}

const path = (ref) => fileURLToPath(new URL(ref, import.meta.url));

await build({
  entryPoints: [path("../guest/entry.mjs")],
  outfile,
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  banner: { js: textEncodingBanner },
  plugins: [
    providerCapabilitiesPlugin(),
    ...capabilityPlugins(),
    ...(await parityPlugins({
      modules: [path("./live-session-nodes.mjs")],
      builtinShims: {
        process: path("../guest/host/process.mjs"),
        timers: path("../guest/host/timers.mjs")
      }
    }))
  ]
});
