#!/usr/bin/env node
/**
 * Backward-compatible entrypoint for writing the native `nodetool-daemon`
 * platform packages. Delegates to scripts/release/native-services.mjs.
 *
 * Usage:
 *   node scripts/release/daemon-packages.mjs --bundles <dir> [--only <platform-arch>]
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  nativeServiceById,
  serviceManifest,
  servicePackageName,
  writeNativeServicePackages
} from "./native-services.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const DAEMON = nativeServiceById("daemon");
export const PLATFORMS_FILE = DAEMON.platformsFile;

export function daemonPackageName(target) {
  return servicePackageName(DAEMON, target);
}

export function daemonManifest(target, client) {
  return serviceManifest(DAEMON, target, client);
}

/** Write the daemon platform packages under `root` and return their names. */
export function writeDaemonPackages({ bundles, root = ROOT, only }) {
  try {
    return writeNativeServicePackages({ service: DAEMON, bundles, root, only });
  } catch (error) {
    // Preserve historical error prefixes expected by daemon-packages.test.mjs.
    if (error instanceof Error && error.message.startsWith("daemon bundle file missing:")) {
      throw new Error(error.message.replace(/^daemon bundle file missing:/, "Daemon bundle file missing:"));
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { bundles: { type: "string" }, only: { type: "string" } } });
  if (!values.bundles) { throw new Error("--bundles is required"); }
  const names = writeDaemonPackages({ bundles: resolve(values.bundles), only: values.only });
  console.log(`Wrote ${names.join(", ")}`);
}
