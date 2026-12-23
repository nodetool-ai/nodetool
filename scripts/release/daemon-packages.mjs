#!/usr/bin/env node
/**
 * Write the npm packages that carry the native `nodetool-daemon`, one per
 * platform in packages/daemon-client/platforms.json, and make them optional
 * dependencies of @nodetool-ai/daemon-client. npm then installs the one that
 * matches the host, and `daemonBinary()` finds its `bin/nodetool-daemon`.
 *
 * The packages are generated, not workspaces: `npm ci` refuses a workspace
 * whose `os` or `cpu` does not match the host, and an optional dependency in
 * the checked-in manifest would install the last released daemon in a checkout.
 *
 * Each bundle is the output of electron/scripts/build-daemon.mjs in a folder
 * named nodetool-daemon-<platform>-<arch>, with the notices that
 * daemon-notices.mjs adds. Run this after bump-version and
 * before prepare-publish, which pins the "*" ranges written here.
 *
 * Usage:
 *   node scripts/release/daemon-packages.mjs --bundles <dir> [--only <platform-arch>]
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NOTICES_FILE } from "./daemon-notices.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
export const PLATFORMS_FILE = "packages/daemon-client/platforms.json";
const EXECUTABLES = ["nodetool-daemon", "nodetool-scheduler", "nodetool-migrate"];
const DATA_FILES = ["modules/descriptors.json", "modules/migrate.bin", NOTICES_FILE];

export function daemonPackageName(target) {
  return `@nodetool-ai/daemon-${target}`;
}

function executablesFor(target) {
  return target.startsWith("win32-") ? EXECUTABLES.map(name => `${name}.exe`) : EXECUTABLES;
}

export function daemonManifest(target, client) {
  const [os, cpu] = target.split("-");
  return {
    name: daemonPackageName(target),
    version: client.version,
    description: `The native nodetool-daemon for ${target}`,
    license: client.license,
    repository: { type: "git", url: client.repository.url, directory: "native/daemon" },
    os: [os],
    cpu: [cpu],
    // The Linux build links glibc.
    ...(os === "linux" ? { libc: ["glibc"] } : {}),
    files: ["bin", "README.md"],
    publishConfig: { access: "public" }
  };
}

function readme(target) {
  return `# ${daemonPackageName(target)}

The native \`nodetool-daemon\` for ${target}, the owner of the local NodeTool
database. \`@nodetool-ai/daemon-client\` installs this package on a matching
host and starts the daemon on demand. Do not install it directly.

The licenses of the bundled third-party software are in \`bin/${NOTICES_FILE}\`.
`;
}

/** Write the platform packages under `root` and return their names. */
export function writeDaemonPackages({ bundles, root = ROOT, only }) {
  const supported = JSON.parse(readFileSync(join(root, PLATFORMS_FILE), "utf8"));
  if (only && !supported.includes(only)) { throw new Error(`Unknown daemon platform: ${only}`); }
  const targets = only ? [only] : supported;
  // Check every bundle first, so a missing one leaves no partial release set.
  for (const target of targets) {
    for (const file of [...executablesFor(target), ...DATA_FILES]) {
      const path = join(bundles, `nodetool-daemon-${target}`, file);
      if (!existsSync(path)) { throw new Error(`Daemon bundle file missing: ${path}`); }
    }
  }
  const clientFile = join(root, "packages/daemon-client/package.json");
  const client = JSON.parse(readFileSync(clientFile, "utf8"));
  client.optionalDependencies ??= {};
  for (const target of targets) {
    const directory = join(root, "packages", `daemon-${target}`);
    const bin = join(directory, "bin");
    mkdirSync(directory, { recursive: true });
    cpSync(join(bundles, `nodetool-daemon-${target}`), bin, { recursive: true });
    // A workflow artifact does not keep the executable bit.
    for (const name of executablesFor(target)) { chmodSync(join(bin, name), 0o755); }
    const lib = join(bin, "lib");
    for (const name of existsSync(lib) ? readdirSync(lib) : []) { chmodSync(join(lib, name), 0o755); }
    writeFileSync(join(directory, "package.json"), `${JSON.stringify(daemonManifest(target, client), null, 2)}\n`);
    writeFileSync(join(directory, "README.md"), readme(target));
    client.optionalDependencies[daemonPackageName(target)] = "*";
  }
  writeFileSync(clientFile, `${JSON.stringify(client, null, 2)}\n`);
  return targets.map(daemonPackageName);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { bundles: { type: "string" }, only: { type: "string" } } });
  if (!values.bundles) { throw new Error("--bundles is required"); }
  const names = writeDaemonPackages({ bundles: resolve(values.bundles), only: values.only });
  console.log(`Wrote ${names.join(", ")}`);
}
