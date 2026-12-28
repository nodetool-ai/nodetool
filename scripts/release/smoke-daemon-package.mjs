#!/usr/bin/env node
/**
 * Install the packed daemon client, its workspace dependencies (including
 * @nodetool-ai/native-services), and the platform package of this host into an
 * empty offline project, then start the daemon through the client and verify
 * all bundled daemon-family executables.
 *
 * Delegates to smoke-native-service-package.mjs so daemon and native-runtime
 * share the same offline workspace closure packing and override logic.
 * Run daemon-packages.mjs and build @nodetool-ai/daemon-client first.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { smokeNativeServicePackage } from "./smoke-native-service-package.mjs";

export function smokeDaemonPackage(options = {}) {
  return smokeNativeServicePackage("daemon", options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      target: { type: "string" },
      "keep-temp": { type: "boolean", default: false }
    }
  });
  smokeDaemonPackage({
    target: values.target ?? `${process.platform}-${process.arch}`,
    keepTemp: values["keep-temp"]
  });
}
