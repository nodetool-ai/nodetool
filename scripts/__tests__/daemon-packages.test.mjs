import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { daemonPlatformPackageName } from "../../packages/daemon-client/src/launch.ts";
import { daemonPackageName, writeDaemonPackages } from "../release/daemon-packages.mjs";
import { resolveWorkspaceDeps } from "../prepare-publish.mjs";
import { publishOrder, workspaceDeps } from "../publish-packages.mjs";

const REPO = resolve(import.meta.dirname, "../..");
const TARGETS = JSON.parse(readFileSync(join(REPO, "packages/daemon-client/platforms.json"), "utf8"));
const filesOf = target => [
  ...["nodetool-daemon", "nodetool-scheduler", "nodetool-migrate", "nodetool-realtime", "nodetool-mcp-relay"].map(name => target.startsWith("win32") ? `${name}.exe` : name),
  "modules/descriptors.json", "modules/migrate.bin", "THIRD_PARTY_NOTICES.txt"
];
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); } });

function fixture(targets = TARGETS) {
  const root = mkdtempSync(join(tmpdir(), "daemon-packages-"));
  roots.push(root);
  writeFileSync(join(root, "LICENSE.txt"), readFileSync(join(REPO, "LICENSE.txt")));
  mkdirSync(join(root, "packages/daemon-client"), { recursive: true });
  for (const file of ["package.json", "platforms.json"]) {
    writeFileSync(join(root, "packages/daemon-client", file), readFileSync(join(REPO, "packages/daemon-client", file)));
  }
  const bundles = join(root, "bundles");
  for (const target of targets) {
    mkdirSync(join(bundles, `nodetool-daemon-${target}`, "modules"), { recursive: true });
    for (const file of filesOf(target)) { writeFileSync(join(bundles, `nodetool-daemon-${target}`, file), file, { mode: 0o644 }); }
  }
  return { root, bundles };
}
const manifest = (root, name) => JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8"));

describe("daemon platform packages", () => {
  it("uses the names the daemon client looks up", () => {
    expect(TARGETS.length).toBeGreaterThan(0);
    for (const target of TARGETS) {
      const [platform, arch] = target.split("-");
      expect(daemonPackageName(target)).toBe(daemonPlatformPackageName(platform, arch));
    }
  });

  it("writes one package per platform and makes each an optional dependency published before the client", () => {
    const { root, bundles } = fixture();
    expect(writeDaemonPackages({ bundles, root })).toEqual(TARGETS.map(daemonPackageName));
    const client = manifest(root, "daemon-client");
    const packages = TARGETS.map(target => manifest(root, `daemon-${target}`));
    expect(packages[TARGETS.indexOf("linux-x64")]).toMatchObject({ version: client.version, license: "AGPL-3.0-only", os: ["linux"], cpu: ["x64"], libc: ["glibc"] });
    expect(packages[TARGETS.indexOf("darwin-arm64")]).toMatchObject({ license: "AGPL-3.0-only", os: ["darwin"], cpu: ["arm64"] });
    expect(existsSync(join(root, "packages/daemon-linux-x64/LICENSE"))).toBe(true);

    const names = new Set([client, ...packages].map(pkg => pkg.name));
    const order = publishOrder([client, ...packages].map(pkg => ({ name: pkg.name, deps: workspaceDeps(pkg, names) })));
    expect(order.at(-1).name).toBe(client.name);
    resolveWorkspaceDeps(client, new Map(packages.map(pkg => [pkg.name, pkg.version])));
    expect(client.optionalDependencies).toEqual(Object.fromEntries(packages.map(pkg => [pkg.name, client.version])));
  });

  it.skipIf(process.platform === "win32")("packs executables that lost their mode in a workflow artifact", { timeout: 30_000 }, () => {
    const { root, bundles } = fixture(["linux-x64"]);
    writeDaemonPackages({ bundles, root, only: "linux-x64" });
    const packed = spawnSync("npm", ["pack", "--json", "--ignore-scripts"], { cwd: join(root, "packages/daemon-linux-x64"), encoding: "utf8" });
    expect(packed.status, packed.stderr).toBe(0);
    const [{ files }] = JSON.parse(packed.stdout);
    for (const file of filesOf("linux-x64")) { expect(files.map(entry => entry.path)).toContain(`bin/${file}`); }
    expect(statSync(join(root, "packages/daemon-linux-x64/bin/nodetool-daemon")).mode & 0o111).toBe(0o111);
    expect(files.find(entry => entry.path === "bin/nodetool-migrate").mode & 0o111).toBe(0o111);
  });

  it("writes nothing when one bundle is missing or the platform is unknown", () => {
    const { root, bundles } = fixture(TARGETS.slice(0, -1));
    expect(() => writeDaemonPackages({ bundles, root })).toThrow("Daemon bundle file missing");
    expect(existsSync(join(root, "packages", `daemon-${TARGETS[0]}`))).toBe(false);
    expect(manifest(root, "daemon-client").optionalDependencies).toBeUndefined();
    expect(() => writeDaemonPackages({ bundles, root, only: "plan9-mips" })).toThrow("Unknown daemon platform");
  });
});
