// Bundles turn.mjs for the graph-runner guest, as unittests/build-context.mjs
// does, plus one redirect: chat-codeact's relative ../js-sandbox.js import
// goes to the guest sandbox (guest/host/sandbox.mjs).
//   node build.mjs <outfile> [entry]
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { textEncodingBanner } from "../../text-encoding-banner.mjs";
import { capabilityPlugins } from "../../host/plugins.mjs";
import { providerCapabilitiesPlugin } from "../../provider-capabilities-plugin.mjs";
import { parityPlugins } from "../../parity/profile.mjs";
import { MODULES } from "../../module-contract.mjs";
// Contract edits, in memory only. Each one is a finding of the spike.
MODULES["@nodetool-ai/runtime"].provider = "spikes/agent-loop/runtime-patch.mjs";
const RT = MODULES["@nodetool-ai/runtime"].exports;
const patch = { kind: "guest-impl", file: "spikes/agent-loop/runtime-patch.mjs" };
RT.ACTIVE_MODEL_CONTEXT_KEY = patch;
RT.mediaResolverFor = patch;
RT.isProviderMessageEvent = { kind: "guest", from: "@nodetool-ai/runtime/providers/types.js" };
RT.isProviderSessionUpdate = { kind: "guest", from: "@nodetool-ai/runtime/providers/types.js" };
RT.countTokens = RT.initializeTokenCounter = { kind: "guest", from: "@nodetool-ai/runtime/token-counter.js" };
const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const sandbox = path("../../host/sandbox.mjs");
const mappings = {
  "node:crypto": path("../../shims/crypto.cjs"),
  crypto: path("../../shims/crypto.cjs"),
  "@nodetool-ai/agents/js-sandbox": sandbox
};
const result = await build({
  entryPoints: [process.argv[3] ?? path("./turn.mjs")],
  outfile: process.argv[2],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  metafile: true,
  banner: { js: textEncodingBanner },
  plugins: [
    providerCapabilitiesPlugin(),
    ...capabilityPlugins(),
    {
      name: "agent-loop-spike",
      setup(b) {
        b.onResolve({ filter: /^(node:crypto|crypto|@nodetool-ai\/agents\/js-sandbox)$/ }, (args) => ({ path: mappings[args.path] }));
        // processChat's @nodetool-ai/agents import: the slice, not the package
        // index and not the node-side guest/host/agents.mjs.
        b.onResolve({ filter: /^@nodetool-ai\/agents$/ }, (args) =>
          /packages[\\/]chat[\\/]src/.test(args.importer) ? { path: path("./agents-slice.mjs") } : undefined
        );
        b.onResolve({ filter: /[\\/]js-sandbox\.js$/ }, (args) =>
          /packages[\\/]agents[\\/]src[\\/]codeact/.test(args.importer) ? { path: sandbox } : undefined
        );
      }
    },
    ...(await parityPlugins({
      modules: [],
      builtinShims: { process: path("../../host/process.mjs"), timers: path("../../host/timers.mjs") }
    }))
  ]
});
const { writeFileSync } = await import("node:fs");
writeFileSync(`${process.argv[2]}.meta.json`, JSON.stringify(result.metafile));
