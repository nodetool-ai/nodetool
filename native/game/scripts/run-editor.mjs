// Builds and starts the NodeTool native game editor.
//
//   npm run game-editor [-- path/to/game.json] [--theme dark|light] [--size WxH]
//
// Pass --no-build before app arguments to skip incremental CMake compilation.
// Pass --game-id ID to open a game from a server or local data, with
// --server URL, --data-dir PATH or --project-folder PATH. See "Game editor
// modes" in native/game/README.md.
//
// The first run (or a run against a headless cache with player/editor disabled)
// configures native/game/build with Ninja, GAME_BUILD_PLAYER=ON,
// GAME_BUILD_EDITOR=ON, and Qt 6.12 from CMAKE_PREFIX_PATH, ~/qt/6.12.*, or
// Homebrew. NODETOOL_GAME_BUILD_DIR selects another configured build directory.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const gameSource = fileURLToPath(new URL("..", import.meta.url));
const root = resolve(gameSource, "../..");
const windows = process.platform === "win32";
const build = process.env.NODETOOL_GAME_BUILD_DIR || join(gameSource, "build");
const configuration = process.env.CMAKE_BUILD_TYPE || "RelWithDebInfo";

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd });
  if (result.error) {
    throw new Error(`Cannot execute ${command}: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal || result.status}).`);
  }
}

function qtPrefix() {
  if (process.env.CMAKE_PREFIX_PATH) {
    return process.env.CMAKE_PREFIX_PATH;
  }
  const qtRoot = join(homedir(), "qt");
  const installed = existsSync(qtRoot)
    ? readdirSync(qtRoot)
      .filter((version) => version.startsWith("6.12."))
      .sort()
      .reverse()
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

export function parseArgs(argv) {
  let skipBuild = false;
  const appArgs = [];
  let afterSeparator = false;
  for (const arg of argv) {
    if (!afterSeparator && arg === "--") {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && arg === "--no-build") {
      skipBuild = true;
      continue;
    }
    appArgs.push(arg);
  }
  return { skipBuild, appArgs };
}

export function readBuildCache(buildDir) {
  const file = join(buildDir, "CMakeCache.txt");
  if (!existsSync(file)) {
    return undefined;
  }
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = /^([^/#][^:]*):[^=]+=(.*)$/.exec(line);
        return match ? [[match[1], match[2]]] : [];
      })
  );
}

export function isCMakeBoolEnabled(value) {
  return /^(ON|TRUE|1|YES)$/i.test(String(value ?? "").trim());
}

export function needsEditorConfigure(buildDir, cache = readBuildCache(buildDir)) {
  if (!cache || !existsSync(join(buildDir, "cmake_install.cmake"))) {
    return true;
  }
  return !isCMakeBoolEnabled(cache.GAME_BUILD_EDITOR) || !isCMakeBoolEnabled(cache.GAME_BUILD_PLAYER);
}

export function buildConfigureArgs({
  sourceDir,
  buildDir,
  cache,
  buildType,
  explicitBuildType = false,
  prefix
}) {
  const args = ["-S", sourceDir, "-B", buildDir];
  if (!cache?.CMAKE_GENERATOR) {
    args.push("-G", "Ninja");
  }
  if (!cache || explicitBuildType) {
    args.push(`-DCMAKE_BUILD_TYPE=${buildType}`);
  }
  args.push(
    "-DGAME_BUILD_PLAYER=ON",
    "-DGAME_BUILD_EDITOR=ON",
    "-DGAME_EDITOR_CHAT=ON"
  );
  if (prefix) {
    args.push(`-DCMAKE_PREFIX_PATH=${prefix}`);
  }
  return args;
}

function editorBinary() {
  const candidates = windows
    ? [join(build, configuration, "game-editor.exe"), join(build, "game-editor.exe")]
    : [join(build, "game-editor"), join(build, "game-editor.app/Contents/MacOS/game-editor")];
  return candidates.find(existsSync);
}

function isMainModule(moduleUrl) {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

function main() {
  const { skipBuild, appArgs } = parseArgs(process.argv.slice(2));
  if (!skipBuild) {
    const cache = readBuildCache(build);
    if (needsEditorConfigure(build, cache)) {
      run("cmake", buildConfigureArgs({
        sourceDir: gameSource,
        buildDir: build,
        cache,
        buildType: configuration,
        explicitBuildType: Boolean(process.env.CMAKE_BUILD_TYPE),
        prefix: qtPrefix()
      }));
    }
    run("cmake", ["--build", build, "--config", configuration, "--target", "game-editor"]);
  }
  const binary = editorBinary();
  if (!binary) {
    throw new Error(`No game-editor binary in ${build}`);
  }
  const result = spawnSync(binary, appArgs, { stdio: "inherit", cwd: process.cwd() });
  if (result.error) {
    throw new Error(`Cannot launch ${binary}: ${result.error.message}`, { cause: result.error });
  }
  process.exitCode = result.status ?? (result.signal ? 1 : 0);
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Native game editor run failed: ${error.message}`);
    process.exitCode = 1;
  }
}
