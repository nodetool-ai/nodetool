#!/usr/bin/env node
/**
 * Pack one native service family's host package(s) and its generated platform
 * package for the current host, install them offline into an empty project,
 * verify every binary resolves from `node_modules/@nodetool-ai/<pkg>/bin/`,
 * and run live protocol smoke probes against every bundled executable.
 *
 * Usage:
 *   node scripts/release/smoke-native-service-package.mjs --service <daemon|native-runtime>
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runReleaseCommand } from "./commands.mjs";
import {
  nativeServiceById,
  servicePackageDirName,
  servicePackageName
} from "./native-services.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

/** Env vars cleared so the smoke proves resolution comes from node_modules. */
const OVERRIDE_ENV_VARS = [
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_REALTIME_PATH",
  "NODETOOL_MCP_RELAY_PATH",
  "NODETOOL_DOCUMENT_SERVICE_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GRAPH_RUNNER",
  "NODETOOL_GUEST_BUNDLE"
];

function extraHostDirs(service) {
  if (service.id === "native-runtime") {
    return [join(ROOT, "packages/service-runtime")];
  }
  return [];
}

export function probeSource(service, platformPackage, { requireGuest = false } = {}) {
  const expectedFragment = join("node_modules", platformPackage, "bin");
  if (service.id === "daemon") {
    return `
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DaemonClient, daemonBinary, daemonBundledBinary } from "@nodetool-ai/daemon-client";

const binary = daemonBinary();
assert.ok(binary?.includes(${JSON.stringify(expectedFragment)}), "unexpected daemon: " + binary);
const client = await DaemonClient.connect({
  dataDir: process.argv[1],
  identity: { kind: "trusted", name: "package-smoke" },
  want: ["sql.v1", "rows.read.v1", "secrets.v1"]
});
let result;
let daemonPid = null;
try {
  const { result: status } = await client.call("daemon.status", {});
  if (
    status &&
    typeof status === "object" &&
    typeof status.pid === "number" &&
    Number.isInteger(status.pid) &&
    status.pid > 0
  ) {
    daemonPid = status.pid;
  }
  ({ result } = await client.call("secrets.list", {}));
} finally {
  try {
    await client.call("daemon.stop", {});
  } finally {
    await client.close();
  }
  if (daemonPid !== null) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        process.kill(daemonPid, 0);
      } catch (error) {
        if (error && typeof error === "object" && error.code === "ESRCH") {
          break;
        }
        throw error;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
  }
}

const realtime = daemonBundledBinary("nodetool-realtime");
assert.ok(realtime?.includes(${JSON.stringify(expectedFragment)}), "unexpected realtime: " + realtime);
const rtRes = spawnSync(realtime, [], { encoding: "utf8" });
assert.ok((rtRes.stdout + rtRes.stderr).includes("Usage:"));

const relay = daemonBundledBinary("nodetool-mcp-relay");
assert.ok(relay?.includes(${JSON.stringify(expectedFragment)}), "unexpected mcp-relay: " + relay);
const relayRes = spawnSync(relay, ["--help"], { encoding: "utf8" });
assert.equal(relayRes.status, 0, relayRes.stderr);
assert.ok(relayRes.stdout.includes("nodetool-mcp-relay"));

console.log("ok  daemon (" + binary + "), realtime, and mcp-relay verified: secrets.list=" + JSON.stringify(result));
`;
  }
  if (service.id === "native-runtime") {
    const guestFragment = join("node_modules", "@nodetool-ai/native-runtime", "modules", "guest.js");
    return `
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { graphRunnerBinary, graphRunnerGuestBundle } from "@nodetool-ai/native-runtime";
import { documentBinary, openDocument, subscribe } from "@nodetool-ai/service-runtime";

const runner = graphRunnerBinary();
assert.ok(runner?.includes(${JSON.stringify(expectedFragment)}), "unexpected graph-runner: " + runner);
const runnerRes = spawnSync(runner, [], { encoding: "utf8" });
assert.ok((runnerRes.stdout + runnerRes.stderr).includes("usage:"));

const guest = graphRunnerGuestBundle();
if (${JSON.stringify(requireGuest)}) {
  assert.ok(guest, "guest bundle is required");
}
if (guest) {
  assert.ok(guest.includes(${JSON.stringify(guestFragment)}), "guest bundle must resolve from host package: " + guest);
  assert.ok(existsSync(guest), "missing guest bundle: " + guest);
  const loadRes = spawnSync(runner, ["run", "--bundle", guest, "--bench-load", "--no-daemon"], { encoding: "utf8" });
  assert.equal(loadRes.status, 0, "graph-runner --bench-load failed: " + loadRes.stderr);
  assert.ok(loadRes.stdout.includes("resident_bytes"), "unexpected --bench-load output: " + loadRes.stdout);
}

const docBin = documentBinary();
assert.ok(docBin.includes(${JSON.stringify(expectedFragment)}), "unexpected document-service: " + docBin);
const file = join(process.argv[1], "doc.json");
const state = join(process.argv[1], "doc.checkpoint");
writeFileSync(file, JSON.stringify({ id: "smoke", tracks: [{ id: "v", type: "video" }], clips: [{ id: "c1", trackId: "v", mediaType: "video", startMs: 0, durationMs: 2000 }] }));
const handle = await openDocument({ file, state, shared: false });
try {
  const sub = await subscribe(handle.endpoint);
  try {
    sub.send({ op: "split_clip", clipId: "c1", atMs: 1000, expectedRevision: 0, mutationId: "smoke-split" });
    const changed = await sub.next();
    assert.equal(changed.type, "changed");
    assert.equal(changed.revision, 1);
  } finally { sub.close(); }
} finally { await handle.release(); }

console.log("ok  native-runtime verified: graph-runner=" + runner + ", document-service=" + docBin + (guest ? ", guest=" + guest : ""));
`;
  }
  throw new Error(`No smoke probe defined for service: ${service.id}`);
}

/**
 * Strip non-target `@nodetool-ai/<family>-*` optionalDependencies from a copy
 * of a host manifest before packing for a single-platform smoke test. This
 * prevents `publish.yaml`'s pre-publish smoke from hitting npm 404 or pulling
 * `0.0.0` placeholders for other OS/arch packages not yet on the registry.
 */
export function stripNonTargetPlatformOptionalDeps(manifest, service, targetPlatformPackage) {
  if (!manifest?.optionalDependencies) { return manifest; }
  const prefix = `@nodetool-ai/${service.packagePrefix}-`;
  const filtered = {};
  for (const [dep, spec] of Object.entries(manifest.optionalDependencies)) {
    if (dep.startsWith(prefix) && dep !== targetPlatformPackage) { continue; }
    filtered[dep] = spec;
  }
  return { ...manifest, optionalDependencies: filtered };
}

/** Collect workspace dependency packages needed when packing host packages offline. */
export function packWorkspaceClosure(rootPackageDirs, workDir, { service, platformPackage } = {}) {
  const tarballs = {};
  const queue = [...rootPackageDirs];
  const visited = new Set();
  const byName = new Map();
  let hasExternalDeps = false;
  for (const dirName of ["packages", "reliability"]) {
    const base = join(ROOT, dirName);
    if (!existsSync(base)) { continue; }
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) { continue; }
      const manifestPath = join(base, entry.name, "package.json");
      if (!existsSync(manifestPath)) { continue; }
      const pkg = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (pkg.name) { byName.set(pkg.name, join(base, entry.name)); }
    }
  }
  while (queue.length > 0) {
    const dir = queue.shift();
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (visited.has(pkg.name)) { continue; }
    visited.add(pkg.name);

    let packCwd = dir;
    const filteredPkg = service && platformPackage
      ? stripNonTargetPlatformOptionalDeps(pkg, service, platformPackage)
      : pkg;
    const strippedAny = Object.keys(pkg.optionalDependencies ?? {}).length !==
      Object.keys(filteredPkg.optionalDependencies ?? {}).length;
    if (strippedAny) {
      packCwd = mkdtempSync(join(workDir, "pack-host-"));
      cpSync(dir, packCwd, {
        recursive: true,
        filter: src => !src.endsWith("/node_modules") && !src.endsWith("\\node_modules")
      });
      writeFileSync(join(packCwd, "package.json"), `${JSON.stringify(filteredPkg, null, 2)}\n`);
    }

    const [packed] = JSON.parse(
      runReleaseCommand("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", workDir], { cwd: packCwd })
    );
    tarballs[pkg.name] = `file:${join(workDir, packed.filename).replaceAll("\\", "/")}`;
    const largest = packed.files.toSorted((a, b) => b.size - a.size).slice(0, 5).map(file => `${file.path} ${file.size}`);
    console.log(`${pkg.name} unpacks to ${packed.unpackedSize} bytes. Largest: ${largest.join(", ")}`);
    for (const dep of Object.keys(filteredPkg.dependencies ?? {})) {
      if (byName.has(dep)) {
        if (!visited.has(dep)) { queue.push(byName.get(dep)); }
      } else {
        hasExternalDeps = true;
      }
    }
    for (const dep of Object.keys(filteredPkg.optionalDependencies ?? {})) {
      if (dep !== platformPackage && !byName.has(dep)) {
        hasExternalDeps = true;
      }
    }
  }
  return { tarballs, hasExternalDeps };
}

export function smokeNativeServicePackage(
  serviceId,
  { target = `${process.platform}-${process.arch}`, keepTemp = false, requireGuest = false } = {}
) {
  const service = nativeServiceById(serviceId);
  const platformPackage = servicePackageName(service, target);
  const platformDir = join(ROOT, "packages", servicePackageDirName(service, target));
  const hostDirs = [join(ROOT, service.hostDir), ...extraHostDirs(service)];

  const work = mkdtempSync(join(tmpdir(), `nodetool-${service.id}-package-`));
  const app = join(work, "app");
  const data = join(work, "data");
  mkdirSync(app);
  mkdirSync(data);
  let passed = false;
  try {
    const { tarballs: hostTarballs, hasExternalDeps } = packWorkspaceClosure(hostDirs, work, { service, platformPackage });
    const [platformPacked] = JSON.parse(
      runReleaseCommand("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: platformDir })
    );
    const platformUrl = `file:${join(work, platformPacked.filename).replaceAll("\\", "/")}`;
    const largest = platformPacked.files.toSorted((a, b) => b.size - a.size).slice(0, 5).map(file => `${file.path} ${file.size}`);
    console.log(`${platformPackage} unpacks to ${platformPacked.unpackedSize} bytes. Largest: ${largest.join(", ")}`);

    const overrides = { [platformPackage]: `$${platformPackage}` };
    for (const name of Object.keys(hostTarballs)) {
      overrides[name] = `$${name}`;
    }
    writeFileSync(join(app, "package.json"), JSON.stringify({
      private: true,
      dependencies: { ...hostTarballs, [platformPackage]: platformUrl },
      overrides
    }, null, 2));
    const installArgs = ["install", "--ignore-scripts", "--no-audit", "--no-fund"];
    if (!hasExternalDeps) {
      installArgs.push("--offline", "--cache", join(work, "npm-cache"));
    }
    runReleaseCommand("npm", installArgs, { cwd: app });

    const env = { ...process.env };
    for (const key of OVERRIDE_ENV_VARS) { delete env[key]; }
    const output = runReleaseCommand(
      process.execPath,
      ["--input-type=module", "-e", probeSource(service, platformPackage, { requireGuest }), data],
      { cwd: app, env }
    ).trim();
    console.log(output);
    passed = true;
    return { service: service.id, platformPackage, output };
  } finally {
    if (passed && !keepTemp) { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      service: { type: "string" },
      target: { type: "string" },
      "keep-temp": { type: "boolean", default: false },
      "require-guest": { type: "boolean", default: false }
    }
  });
  if (!values.service) { throw new Error("--service is required"); }
  smokeNativeServicePackage(values.service, {
    target: values.target ?? `${process.platform}-${process.arch}`,
    keepTemp: values["keep-temp"],
    requireGuest: values["require-guest"]
  });
}
