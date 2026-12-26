#!/usr/bin/env node
/**
 * Install the packed daemon client and the platform package of this host into
 * an empty project, then start the daemon through the client and call it.
 * The daemon keeps its default idle timeout: on Windows the client connects
 * through a PowerShell helper that can take over a second to start, so a short
 * timeout ends the daemon before the first connection.
 * Run daemon-packages.mjs and build @nodetool-ai/daemon-client first. The
 * temporary project is kept, for a look at a failure.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runReleaseCommand } from "./commands.mjs";
import { daemonPackageName } from "./daemon-packages.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const CLIENT = "@nodetool-ai/daemon-client";
const target = `${process.platform}-${process.arch}`;
const platformPackage = daemonPackageName(target);

const PROBE = `
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DaemonClient, daemonBinary, daemonBundledBinary } from ${JSON.stringify(CLIENT)};
const binary = daemonBinary();
assert.ok(binary?.includes(${JSON.stringify(join("node_modules", platformPackage, "bin"))}), "unexpected daemon: " + binary);
const client = await DaemonClient.connect({
  dataDir: process.argv[1],
  identity: { kind: "trusted", name: "package-smoke" },
  want: ["sql.v1", "rows.read.v1", "secrets.v1"]
});
const { result } = await client.call("secrets.list", {});
await client.close();
const realtime = daemonBundledBinary("nodetool-realtime");
assert.ok(realtime?.includes(${JSON.stringify(join("node_modules", platformPackage, "bin"))}), "unexpected realtime: " + realtime);
const rtRes = spawnSync(realtime, [], { encoding: "utf8" });
assert.ok((rtRes.stdout + rtRes.stderr).includes("Usage:"));
const relay = daemonBundledBinary("nodetool-mcp-relay");
assert.ok(relay?.includes(${JSON.stringify(join("node_modules", platformPackage, "bin"))}), "unexpected mcp-relay: " + relay);
const relayRes = spawnSync(relay, ["--help"], { encoding: "utf8" });
assert.equal(relayRes.status, 0, relayRes.stderr);
assert.ok(relayRes.stdout.includes("nodetool-mcp-relay"));
console.log("ok  " + binary + " (+ realtime, mcp-relay) answered secrets.list with " + JSON.stringify(result));
`;

const work = mkdtempSync(join(tmpdir(), "nodetool-daemon-package-"));
const app = join(work, "app");
const data = join(work, "data");
mkdirSync(app);
mkdirSync(data);
const tarballs = {};
for (const [name, folder] of [[CLIENT, "daemon-client"], [platformPackage, `daemon-${target}`]]) {
  const [packed] = JSON.parse(runReleaseCommand("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: join(ROOT, "packages", folder) }));
  tarballs[name] = `file:${join(work, packed.filename).replaceAll("\\", "/")}`;
  const largest = packed.files.toSorted((a, b) => b.size - a.size).slice(0, 5).map(file => `${file.path} ${file.size}`);
  console.log(`${name} unpacks to ${packed.unpackedSize} bytes. Largest: ${largest.join(", ")}`);
}
writeFileSync(join(app, "package.json"), JSON.stringify({
  private: true,
  dependencies: tarballs,
  // Keeps npm from asking the registry for the unpublished platform package.
  overrides: { [platformPackage]: `$${platformPackage}` }
}));
runReleaseCommand("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: app });
const env = { ...process.env };
delete env.NODETOOL_DAEMON_PATH;
delete env.NODETOOL_REALTIME_PATH;
delete env.NODETOOL_MCP_RELAY_PATH;
console.log(runReleaseCommand(process.execPath, ["--input-type=module", "-e", PROBE, data], { cwd: app, env }).trim());
