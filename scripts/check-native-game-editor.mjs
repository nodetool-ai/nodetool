#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = "native/game/build-editor-check";
const prefix = process.env.NODETOOL_GAME_QT_PREFIX;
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
const testArgs = ["--test-dir", build, "--output-on-failure", "--no-tests=error", "-L", "editor"];
const testCommand = process.platform === "linux"
  ? ["xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", "ctest", ...testArgs]]
  : ["ctest", testArgs];
const testEnvironment = process.platform === "linux"
  ? { ...process.env, QT_QPA_PLATFORM: "xcb", QSG_RHI_BACKEND: process.env.QSG_RHI_BACKEND ?? "vulkan" }
  : process.env;
const commands = [
  [process.execPath, ["--import", "tsx", "packages/protocol/scripts/generate-native-game-schema.ts", "--check"]],
  ["cmake", ["-S", "native/game", "-B", build, "-DCMAKE_BUILD_TYPE=Debug", "-DGAME_BUILD_PLAYER=ON", "-DGAME_BUILD_EDITOR=ON", ...(prefix ? [`-DCMAKE_PREFIX_PATH=${prefix}`] : []), ...configureExtra]],
  ["cmake", ["--build", build, "--parallel", jobs]],
  testCommand
];

for (const [command, args] of commands) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env: command === testCommand[0] ? testEnvironment : process.env });
  if (result.error || result.status !== 0) {
    process.stderr.write(`Native game editor check failed: ${command} ${args.join(" ")}\n`);
    if (result.error) { process.stderr.write(`${result.error.message}\n`); }
    if (command === "cmake" && args.includes("-S")) {
      process.stderr.write("Configuration requires the pinned Qt Quick/ShaderTools development modules. Set NODETOOL_GAME_QT_PREFIX or CMAKE_PREFIX_PATH to the Qt installation.\n");
    } else if (command === testCommand[0]) {
      process.stderr.write("Check the failing test output. GUI tests require a supported graphics device and Xvfb on Linux.\n");
    }
    process.exit(result.status ?? 1);
  }
}
