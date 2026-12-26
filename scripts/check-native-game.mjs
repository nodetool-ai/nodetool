#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = "native/game/build";
const jobs = process.env.CMAKE_BUILD_PARALLEL_LEVEL ?? String(Math.max(1, availableParallelism()));
const hasCmd = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
const configureExtra = [];
if (!existsSync(resolve(root, build, "CMakeCache.txt")) && hasCmd("ninja")) {
  configureExtra.push("-G", "Ninja");
}
if (process.env.NT_COMPILER_LAUNCHER) {
  configureExtra.push(
    `-DCMAKE_C_COMPILER_LAUNCHER=${process.env.NT_COMPILER_LAUNCHER}`,
    `-DCMAKE_CXX_COMPILER_LAUNCHER=${process.env.NT_COMPILER_LAUNCHER}`
  );
}
if (process.platform === "linux" && hasCmd("ld.lld")) {
  configureExtra.push("-DCMAKE_EXE_LINKER_FLAGS=-fuse-ld=lld");
}
// `--worker` builds only the `game-worker` executable that the TypeScript
// integration suites spawn (NODETOOL_NATIVE_GAME_WORKER). It skips the
// contract checks, the test executables and ctest, which only change when
// native game files change and which the full check and native-game.yml run.
const workerOnly = process.argv.includes("--worker");
const configure = ["cmake", ["-S", "native/game", "-B", build, "-DCMAKE_BUILD_TYPE=Debug", "-DGAME_BUILD_PLAYER=OFF", "-DGAME_BUILD_EDITOR=OFF", ...configureExtra]];
const commands = workerOnly ? [
  configure,
  ["cmake", ["--build", build, "--parallel", jobs, "--target", "game-worker"]]
] : [
  [process.execPath, ["--import", "tsx", "packages/protocol/scripts/generate-native-game-schema.ts", "--check"]],
  [process.execPath, ["--import", "tsx", "packages/protocol/scripts/generate-native-game-cpp.ts", "--check"]],
  [process.execPath, ["native/game/scripts/check-no-internal-json.mjs"]],
  [process.execPath, ["native/game/scripts/check-layer-boundaries.mjs"]],
  [process.execPath, ["scripts/check-native-game-skills.mjs"]],
  configure,
  ["cmake", ["--build", build, "--parallel", jobs]],
  ["ctest", ["--test-dir", build, "--output-on-failure", "--no-tests=error"]]
];

for (const [command, args] of commands) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) {
    process.stderr.write(`Native game check could not run ${command}: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(`Native game check failed: ${command} ${args.join(" ")}\n`);
    process.exit(result.status ?? 1);
  }
}
