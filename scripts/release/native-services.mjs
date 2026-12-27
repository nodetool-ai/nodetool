#!/usr/bin/env node
/**
 * Registry and release-time npm platform package writer for NodeTool's two
 * native platform package families (O2 architecture):
 *
 *   1. `@nodetool-ai/daemon-<target>` (hosted by `@nodetool-ai/daemon-client`)
 *      Bundles `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`,
 *      and `nodetool-realtime` across 5 targets.
 *
 *   2. `@nodetool-ai/native-runtime-<target>` (hosted by `@nodetool-ai/native-runtime`)
 *      Bundles `nodetool-graph-runner` alongside its relocated `lib/` directory
 *      across 4 targets. Platform-independent `modules/guest.js` ships once
 *      inside `@nodetool-ai/native-runtime`.
 *
 * Platform packages are generated at release time rather than checked in as
 * workspaces so `npm ci` works on any checkout without fetching prior releases.
 *
 * Usage:
 *   node scripts/release/native-services.mjs --bundles <dir> [--service <id>...] [--only <platform-arch>]
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { STAGE_MARKER_FILE } from "../../electron/scripts/stage-daemon.mjs";
import { NOTICES_FILE } from "./daemon-notices.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

/**
 * Canonical catalog of NodeTool's native npm platform package families. Keep
 * each host package's `platforms.json` and binary locators in sync with this
 * table (enforced by scripts/__tests__/native-services.test.mjs).
 */
export const NATIVE_SERVICES = Object.freeze([
  Object.freeze({
    id: "daemon",
    packagePrefix: "daemon",
    bundlePrefix: "nodetool-daemon",
    hostPackage: "@nodetool-ai/daemon-client",
    hostDir: "packages/daemon-client",
    platformsFile: "packages/daemon-client/platforms.json",
    repoDirectory: "native/daemon",
    executables: Object.freeze([
      "nodetool-daemon",
      "nodetool-scheduler",
      "nodetool-migrate",
      "nodetool-realtime"
    ]),
    dataFiles: Object.freeze(["modules/descriptors.json", "modules/migrate.bin", NOTICES_FILE]),
    description: target => `The native NodeTool daemon and realtime audio binaries for ${target}`,
    readmeBody: "the local NodeTool database daemon plus the lightweight `nodetool-realtime` executable. `@nodetool-ai/daemon-client` installs this package on a matching host.",
    manifestExtras: Object.freeze({})
  }),
  Object.freeze({
    id: "native-runtime",
    packagePrefix: "native-runtime",
    bundlePrefix: "nodetool-native-runtime",
    hostPackage: "@nodetool-ai/native-runtime",
    hostDir: "packages/native-runtime",
    platformsFile: "packages/native-runtime/platforms.json",
    repoDirectory: "native/graph-runner",
    executables: Object.freeze([
      "nodetool-graph-runner"
    ]),
    dataFiles: Object.freeze([NOTICES_FILE]),
    description: target => `The native NodeTool graph runner binary for ${target}`,
    readmeBody: "the `nodetool-graph-runner` executable and its runtime library directory. `@nodetool-ai/native-runtime` installs this package on a matching host.",
    manifestExtras: Object.freeze({})
  }),
  Object.freeze({
    id: "document-cores",
    packagePrefix: "document-cores",
    bundlePrefix: "nodetool-document-cores",
    hostPackage: "@nodetool-ai/document-cores",
    hostDir: "packages/document-cores",
    platformsFile: "packages/document-cores/platforms.json",
    repoDirectory: "native/document-cores",
    executables: Object.freeze([
      "nodetool_document_cores_napi.node"
    ]),
    dataFiles: Object.freeze([NOTICES_FILE]),
    description: target => `The native NodeTool N-API v8 document core addon for ${target}`,
    readmeBody: "the `nodetool_document_cores_napi.node` N-API v8 addon. `@nodetool-ai/document-cores` installs this package on a matching host and falls back to `@nodetool-ai/document-cores-wasm` when absent.",
    manifestExtras: Object.freeze({
      main: "bin/nodetool_document_cores_napi.node"
    })
  })
]);

const BY_ID = new Map(NATIVE_SERVICES.map(service => [service.id, service]));

export function nativeServiceById(id) {
  const service = BY_ID.get(id);
  if (!service) {
    throw new Error(`Unknown native service: ${id} (expected one of: ${NATIVE_SERVICES.map(s => s.id).join(", ")})`);
  }
  return service;
}

export function servicePackageName(serviceOrId, target) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  return `@nodetool-ai/${service.packagePrefix}-${target}`;
}

export function servicePackageDirName(serviceOrId, target) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  return `${service.packagePrefix}-${target}`;
}

export function serviceBundleDirName(serviceOrId, target) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  return `${service.bundlePrefix}-${target}`;
}

export function executablesForTarget(serviceOrId, target) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  return target.startsWith("win32-")
    ? service.executables.map(name => (name.endsWith(".node") ? name : `${name}.exe`))
    : [...service.executables];
}

export function supportedTargets(serviceOrId, root = ROOT) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  const targets = JSON.parse(readFileSync(join(root, service.platformsFile), "utf8"));
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error(`${service.platformsFile} must list at least one platform target`);
  }
  return targets;
}

export function serviceManifest(serviceOrId, target, hostManifest) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  const [os, cpu] = target.split("-");
  const manifest = {
    name: servicePackageName(service, target),
    version: hostManifest.version,
    description: service.description(target),
    license: "AGPL-3.0-only",
    repository: { type: "git", url: hostManifest.repository.url, directory: service.repoDirectory },
    os: [os],
    cpu: [cpu]
  };
  // The Linux build links glibc.
  if (os === "linux") {
    manifest.libc = ["glibc"];
  }
  Object.assign(manifest, service.manifestExtras, {
    files: ["bin", "LICENSE", "README.md"],
    publishConfig: { access: "public" }
  });
  return manifest;
}

function resolveRootLicense(root) {
  for (const name of ["LICENSE.txt", "LICENSE"]) {
    const candidate = join(root, name);
    if (existsSync(candidate)) { return candidate; }
  }
  throw new Error(`Root AGPL-3.0 LICENSE file missing under ${root} (expected LICENSE.txt or LICENSE)`);
}

function serviceReadme(service, target) {
  const names = service.executables.map(name => `\`${name}\``).join(", ");
  return `# ${servicePackageName(service, target)}

Native executables (${names}) for ${target}, ${service.readmeBody} Do not install it directly.

These binaries are distributed under \`AGPL-3.0-only\`; see \`LICENSE\`. The licenses of the bundled third-party software are in \`bin/${NOTICES_FILE}\`.
`;
}

/**
 * Validate and write the generated npm platform packages for one native
 * service family under `root`, attaching them as `"*"` optionalDependencies on
 * its host package. Validates every required bundle file before writing.
 */
export function writeNativeServicePackages({ service: serviceOrId, bundles, root = ROOT, only }) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  const supported = supportedTargets(service, root);
  if (only && !supported.includes(only)) {
    throw new Error(`Unknown ${service.id} platform: ${only}`);
  }
  const licenseSource = resolveRootLicense(root);
  const targets = only ? [only] : supported;
  for (const target of targets) {
    const bundleDir = join(bundles, serviceBundleDirName(service, target));
    for (const file of [...executablesForTarget(service, target), ...service.dataFiles]) {
      const path = join(bundleDir, file);
      if (!existsSync(path)) {
        throw new Error(`${service.id} bundle file missing: ${path}`);
      }
    }
  }
  const hostFile = join(root, service.hostDir, "package.json");
  const hostManifest = JSON.parse(readFileSync(hostFile, "utf8"));
  hostManifest.optionalDependencies ??= {};
  for (const target of targets) {
    const directory = join(root, "packages", servicePackageDirName(service, target));
    const bin = join(directory, "bin");
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    cpSync(join(bundles, serviceBundleDirName(service, target)), bin, {
      recursive: true,
      filter: src => basename(src) !== STAGE_MARKER_FILE
    });
    // A workflow artifact does not keep the executable bit.
    if (!target.startsWith("win32-")) {
      for (const name of executablesForTarget(service, target)) {
        chmodSync(join(bin, name), 0o755);
      }
      const lib = join(bin, "lib");
      for (const name of existsSync(lib) ? readdirSync(lib) : []) {
        chmodSync(join(lib, name), 0o755);
      }
    }
    cpSync(licenseSource, join(directory, "LICENSE"));
    writeFileSync(join(directory, "package.json"), `${JSON.stringify(serviceManifest(service, target, hostManifest), null, 2)}\n`);
    writeFileSync(join(directory, "README.md"), serviceReadme(service, target));
    hostManifest.optionalDependencies[servicePackageName(service, target)] = "*";
  }
  writeFileSync(hostFile, `${JSON.stringify(hostManifest, null, 2)}\n`);
  return targets.map(target => servicePackageName(service, target));
}

/**
 * Validate every selected service family's bundles first, then write all
 * platform packages under `root` and return their npm names.
 */
export function writeAllNativeServicePackages({ bundles, root = ROOT, services, only }) {
  const selected = services?.length
    ? services.map(nativeServiceById)
    : NATIVE_SERVICES;
  for (const service of selected) {
    const supported = supportedTargets(service, root);
    if (only && !supported.includes(only)) {
      throw new Error(`Unknown ${service.id} platform: ${only}`);
    }
    const targets = only ? [only] : supported;
    for (const target of targets) {
      const bundleDir = join(bundles, serviceBundleDirName(service, target));
      for (const file of [...executablesForTarget(service, target), ...service.dataFiles]) {
        const path = join(bundleDir, file);
        if (!existsSync(path)) {
          throw new Error(`${service.id} bundle file missing: ${path}`);
        }
      }
    }
  }
  const written = [];
  for (const service of selected) {
    written.push(...writeNativeServicePackages({ service, bundles, root, only }));
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      bundles: { type: "string" },
      service: { type: "string", multiple: true },
      only: { type: "string" }
    }
  });
  if (!values.bundles) {
    throw new Error("--bundles is required");
  }
  const names = writeAllNativeServicePackages({
    bundles: resolve(values.bundles),
    services: values.service,
    only: values.only
  });
  console.log(`Wrote ${names.length} native service package(s): ${names.join(", ")}`);
}
