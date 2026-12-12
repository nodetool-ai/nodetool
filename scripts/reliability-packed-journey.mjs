#!/usr/bin/env node
/**
 * Ring 2 packed-backend journey (docs/RELIABILITY_ARCHITECTURE.md §5 item 15,
 * §11; docs/RELIABILITY_TASKS.md F2): runs the linear-text-pipeline journey
 * (journey 1 — "the baseline; if this diverges across surfaces, everything is
 * suspect") against the real per-OS PACKED backend — electron-builder's
 * `afterPack` output, the same tree release.yaml's existing smoke-boot step
 * boots — via the reliability harness's `PackagedDriver`, diffed against the
 * kernel oracle. Catches packaging-only regressions (native module ABI skew,
 * flattened `_modules/` resolution) a plain health-check smoke test can't:
 * this actually runs a workflow through the packed artifact's real WS
 * protocol, not just `/health`.
 *
 * Usage: node scripts/reliability-packed-journey.mjs <packedBackendDir>
 *                                                    [--daemon <path> | --no-daemon]
 *                                                    [--node <path>]
 *        Same argument convention as scripts/smoke-backend-bundle.mjs.
 *        Auto-detects sibling `../daemon/nodetool-daemon(.exe)` unless
 *        `--no-daemon` is passed.
 *        Requires `npm run build:packages` first (for the CLI/harness dist
 *        AND @nodetool-ai/reliability-harness's own dist).
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");

function parseArgs(argv) {
  const opts = {
    bundleDir: null,
    daemonBinary: undefined,
    noDaemon: false,
    nodeBinary: undefined,
  };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--daemon") {
      if (i + 1 >= rest.length || !rest[i + 1] || rest[i + 1].startsWith("--")) {
        throw new Error("--daemon requires a path");
      }
      opts.daemonBinary = resolve(rest[++i]);
    } else if (arg === "--no-daemon") {
      opts.noDaemon = true;
    } else if (arg === "--node") {
      if (i + 1 >= rest.length || !rest[i + 1] || rest[i + 1].startsWith("--")) {
        throw new Error("--node requires a path");
      }
      opts.nodeBinary = resolve(rest[++i]);
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown argument: ${arg}`);
    } else {
      opts.bundleDir = resolve(arg);
    }
  }
  if (opts.daemonBinary && opts.noDaemon) {
    throw new Error("--daemon cannot be combined with --no-daemon");
  }
  return opts;
}

let parsed;
try {
  parsed = parseArgs(process.argv);
} catch (error) {
  console.error(error.message);
  console.error(
    "Usage: node scripts/reliability-packed-journey.mjs <packedBackendDir> [--daemon <path> | --no-daemon] [--node <path>]"
  );
  process.exit(1);
}

const { bundleDir, daemonBinary, noDaemon, nodeBinary } = parsed;
if (!bundleDir || !existsSync(bundleDir)) {
  console.error(
    "Usage: node scripts/reliability-packed-journey.mjs <packedBackendDir> [--daemon <path> | --no-daemon] [--node <path>]"
  );
  process.exit(1);
}

const JOURNEY_NAME = "linear-text-pipeline";
const journeyDir = resolve(repoRoot, "reliability", "journeys", JOURNEY_NAME);

const {
  compareJourney,
  formatCompareReport,
  loadJourney,
  KernelDriver,
  PackagedDriver,
  resolvePackagedDaemonBinary,
} = await import("@nodetool-ai/reliability-harness");

const resolvedDaemon = resolvePackagedDaemonBinary(bundleDir, { daemonBinary, noDaemon });
const journey = await loadJourney(journeyDir);
const drivers = [
  new KernelDriver(),
  new PackagedDriver({
    bundleDir,
    ...(daemonBinary ? { daemonBinary } : {}),
    ...(noDaemon ? { noDaemon } : {}),
    ...(nodeBinary ? { nodeBinary } : {}),
  }),
];

console.log(
  `Running journey "${JOURNEY_NAME}" against the packed backend at ${bundleDir}` +
    (resolvedDaemon ? ` (with nodetool-daemon: ${resolvedDaemon})` : " (direct SQLite)")
);
const report = await compareJourney(journey, drivers);
console.log(formatCompareReport(report, { showDiff: true }));

process.exit(report.verdict.ok ? 0 : 1);
