// The local setup of NodeTool Timeline, shared by run.mjs and ui-drive.mjs:
// the build folder, the built binaries, and the environment in which the
// daemon owns the local data (NODETOOL_DAEMON=1) and the provider sidecar
// (packages/sidecar/dist/sidecar.mjs, on this Node) runs generations.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const timelineSource = fileURLToPath(new URL("..", import.meta.url));
export const root = resolve(timelineSource, "../..");
export const windows = process.platform === "win32";
// NODETOOL_TIMELINE_BUILD_DIR selects another configured build directory.
export const build = process.env.NODETOOL_TIMELINE_BUILD_DIR || join(timelineSource, "build");
export const configuration = process.env.CMAKE_BUILD_TYPE || "Release";
export const sidecarScript = join(root, "packages", "sidecar", "dist", "sidecar.mjs");

export function timelineBinary() {
  const candidates = windows
    ? [join(build, configuration, "nodetool-timeline.exe"), join(build, "nodetool-timeline.exe")]
    : [join(build, "nodetool-timeline"), join(build, "nodetool-timeline.app/Contents/MacOS/nodetool-timeline")];
  return candidates.find(existsSync);
}

export function relayBinary() {
  const exe = windows ? "nodetool-mcp-relay.exe" : "nodetool-mcp-relay";
  return [
    join(build, "mcp", exe),
    join(build, "mcp", configuration, exe),
    join(build, exe),
    join(build, configuration, exe)
  ].find(existsSync);
}

// The environment of the local setup. A variable the shell sets wins.
export function nativeEnv() {
  return {
    NODETOOL_DAEMON: "1",
    NT_SIDECAR_SCRIPT: sidecarScript,
    NODETOOL_NODE: process.execPath,
    ...process.env
  };
}
