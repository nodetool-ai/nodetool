// Builds and starts NodeTool Timeline in the native setup: the daemon owns
// the local data (NODETOOL_DAEMON=1), the provider sidecar runs generations
// (NT_SIDECAR_SCRIPT, packages/sidecar/dist/sidecar.mjs, on this Node), and
// nodetool-mcp-relay beside the app serves the app's MCP tools.
//
//   node native/timeline/scripts/run.mjs [--dev-server] [-- app arguments]
//
// Arguments after `--` go to nodetool-timeline, for example
// `-- --timeline <id>` or a timeline JSON file.
//
// --dev-server runs the app against the development server instead, as
// before the daemon: the script uses http://127.0.0.1:7777, starts
// scripts/dev-server.mjs when nothing answers there, and stops it when the
// app and every window it opened have quit. That server takes writer.lock of
// the data folder, so the daemon is not used. An app --server option also
// skips the daemon setup. --no-server is the default and is still accepted.
//
// The first run configures native/timeline/build (README.md, Build) with
// Ninja and the Qt 6.12 from CMAKE_PREFIX_PATH, ~/qt/6.12.* or Homebrew.
// NODETOOL_TIMELINE_BUILD_DIR selects another configured build directory.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createUsersDir, runApp, serverUrl, startServer, stopServer, waitForUsers } from "../../../scripts/dev-server-session.mjs";

const timelineSource = fileURLToPath(new URL("..", import.meta.url));
const root = resolve(timelineSource, "../..");
const windows = process.platform === "win32";
const build = process.env.NODETOOL_TIMELINE_BUILD_DIR || join(timelineSource, "build");
const configuration = process.env.CMAKE_BUILD_TYPE || "Release";
const usage = "Usage: run.mjs [--dev-server] [-- app arguments]";
const sidecarScript = join(root, "packages", "sidecar", "dist", "sidecar.mjs");

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root });
  if (result.error) {
    throw new Error(`Cannot execute ${command}: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal || result.status}).`);
  }
}

// The build rejects every Qt minor version other than 6.12 (CMakeLists.txt).
function qtPrefix() {
  if (process.env.CMAKE_PREFIX_PATH) {
    return process.env.CMAKE_PREFIX_PATH;
  }
  const qtRoot = join(homedir(), "qt");
  const installed = existsSync(qtRoot)
    ? readdirSync(qtRoot).filter((version) => version.startsWith("6.12.")).sort().reverse()
      .flatMap((version) => ["gcc_64", "macos", "msvc2022_64"].map((kit) => join(qtRoot, version, kit)))
      .find(existsSync)
    : undefined;
  if (installed || process.platform !== "darwin") {
    return installed;
  }
  const result = spawnSync("brew", ["--prefix", "qt"], { encoding: "utf8" });
  const prefix = result.status === 0 ? result.stdout.trim() : "";
  return prefix && existsSync(prefix) ? prefix : undefined;
}

function parseArgs(argv) {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const appArgs = separator === -1 ? [] : argv.slice(separator + 1);
  const unknown = own.filter((arg) => arg !== "--no-server" && arg !== "--dev-server");
  if (unknown.length > 0) {
    throw new Error(`Unknown option ${unknown[0]}. ${usage}`);
  }
  const appServer = appArgs.some((arg) => arg.split("=")[0] === "--server");
  return { devServer: own.includes("--dev-server") && !appServer, native: !own.includes("--dev-server") && !appServer, appArgs };
}

function relayBinary() {
  return [join(build, windows ? "nodetool-mcp-relay.exe" : "nodetool-mcp-relay"),
    join(build, configuration, "nodetool-mcp-relay.exe")].find(existsSync);
}

// The environment of the native setup. A variable the shell sets wins.
function nativeEnv() {
  return {
    NODETOOL_DAEMON: "1",
    NT_SIDECAR_SCRIPT: sidecarScript,
    NODETOOL_NODE: process.execPath,
    ...process.env
  };
}

function timelineBinary() {
  const candidates = windows
    ? [join(build, configuration, "nodetool-timeline.exe"), join(build, "nodetool-timeline.exe")]
    : [join(build, "nodetool-timeline"), join(build, "nodetool-timeline.app/Contents/MacOS/nodetool-timeline")];
  return candidates.find(existsSync);
}

async function main() {
  const { devServer: wantServer, native, appArgs } = parseArgs(process.argv.slice(2));
  // The install script is written only after successful CMake generation.
  if (!existsSync(join(build, "cmake_install.cmake"))) {
    const prefix = qtPrefix();
    run("cmake", ["-S", timelineSource, "-B", build, "-G", "Ninja", `-DCMAKE_BUILD_TYPE=${configuration}`,
      ...(prefix ? [`-DCMAKE_PREFIX_PATH=${prefix}`] : [])]);
  }
  // nodetool-timeline also builds nodetool-daemon and nodetool-mcp-relay,
  // which ship beside it. The sidecar bundle is its own target.
  run("cmake", ["--build", build, "--config", configuration, "--target", "nodetool-timeline",
    ...(native ? ["nodetool_sidecar_bundle"] : [])]);
  const binary = timelineBinary();
  if (!binary) {
    throw new Error(`No nodetool-timeline binary in ${build}`);
  }
  const relay = relayBinary();
  if (native && relay) {
    console.log(`MCP server for agents: ${relay}`);
    console.log(`  claude mcp add -s user nodetool-timeline -- "${relay}"`);
  }
  const server = wantServer ? await startServer(join(build, "server.log")) : undefined;
  // Only a server this script started has users to wait for.
  const users = server ? createUsersDir(join(build, "server-users")) : undefined;
  const env = wantServer
    ? { ...process.env, NODETOOL_SERVER_URL: serverUrl, ...(users ? { NT_BUNDLED_SERVER_USERS: users } : {}) }
    : native ? nativeEnv() : process.env;
  try {
    process.exitCode = await runApp(binary, appArgs, server, { env });
    if (users) {
      await waitForUsers(users);
    }
  } finally {
    await stopServer(server);
  }
}

try {
  await main();
} catch (error) {
  console.error(`Native timeline run failed: ${error.message}`);
  process.exitCode = 1;
}
