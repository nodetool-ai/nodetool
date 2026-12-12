#!/usr/bin/env node
/**
 * Reproducible Apple ARM64 build driver for the NodeTool native C++ game iOS/iPadOS host.
 *
 * Configures and builds:
 *   - simulator : CMake + Ninja ARM64 iphonesimulator (portable libs + iOS adapter + .app bundle)
 *   - device    : CMake + Ninja ARM64 iphoneos (portable libs + iOS adapter + unsigned archive-ready .app)
 *   - xcode-sim : CMake Xcode generator + xcodebuild -sdk iphonesimulator -arch arm64 CODE_SIGNING_ALLOWED=NO
 *
 * Usage:
 *   node native/game/ios/build-ios.mjs [--target all|simulator|device|xcode-sim]
 *                                      [--deps-root <path-to-_deps>]
 *                                      [--deployment-target 16.4]
 *                                      [--config Release|Debug]
 *                                      [--keep-build]
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const iosDir = resolve(dirname(fileURLToPath(import.meta.url)));
const gameDir = resolve(iosDir, "..");

function parseArgs(argv) {
  const opts = {
    target: "all",
    depsRoot: process.env.GAME_DEPS_ROOT || "",
    deploymentTarget: "16.4",
    config: "Release",
    keepBuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && i + 1 < argv.length) {
      opts.target = argv[++i];
    } else if (arg === "--deps-root" && i + 1 < argv.length) {
      opts.depsRoot = resolve(argv[++i]);
    } else if (arg === "--deployment-target" && i + 1 < argv.length) {
      opts.deploymentTarget = argv[++i];
    } else if (arg === "--config" && i + 1 < argv.length) {
      opts.config = argv[++i];
    } else if (arg === "--keep-build") {
      opts.keepBuild = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node native/game/ios/build-ios.mjs [--target all|simulator|device|xcode-sim] [--deps-root <dir>] [--deployment-target 16.4] [--config Release|Debug] [--keep-build]\n"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function run(cmd, args, cwd = iosDir) {
  process.stdout.write(`\n> ${cmd} ${args.join(" ")}\n`);
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit", encoding: "utf8" });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function runCapture(cmd, args, cwd = iosDir) {
  const res = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (res.error || res.status !== 0) {
    return "";
  }
  return (res.stdout || "").trim();
}

function depsFlags(depsRoot) {
  if (!depsRoot) {
    return [];
  }
  const map = [
    ["FETCHCONTENT_SOURCE_DIR_JSON", "json-src"],
    ["FETCHCONTENT_SOURCE_DIR_JOLT", "jolt-src"],
    ["FETCHCONTENT_SOURCE_DIR_ENTT", "entt-src"],
    ["FETCHCONTENT_SOURCE_DIR_LUAU", "luau-src"],
  ];
  const flags = [];
  for (const [cmakeVar, subdir] of map) {
    const full = join(depsRoot, subdir);
    if (existsSync(full)) {
      flags.push(`-D${cmakeVar}=${full}`);
    }
  }
  return flags;
}

function verifyBundledAssets() {
  const docPath = join(gameDir, "benchmarks", "multiplayer-playground.json");
  if (!existsSync(docPath)) {
    throw new Error(`Missing bundled document asset: ${docPath}`);
  }
  const size = statSync(docPath).size;
  if (size <= 0) {
    throw new Error(`Bundled document asset is empty: ${docPath}`);
  }
  process.stdout.write(`Bundled document check OK: ${docPath} (${size} bytes)\n`);
}

function verifyCacheConstraints(buildDir) {
  const cachePath = join(buildDir, "CMakeCache.txt");
  if (!existsSync(cachePath)) {
    throw new Error(`Missing CMakeCache.txt in ${buildDir}`);
  }
  const cache = readFileSync(cachePath, "utf8");
  if (!/^GAME_LUAU_CODEGEN:BOOL=OFF$/m.test(cache)) {
    throw new Error(`Expected GAME_LUAU_CODEGEN:BOOL=OFF in ${cachePath}`);
  }
  if (/Qt6_DIR:|GAME_BUILD_PLAYER:BOOL=ON|GAME_BUILD_EDITOR:BOOL=ON/m.test(cache)) {
    throw new Error(`Unexpected Qt/desktop/editor configuration found in ${cachePath}`);
  }
  const forbiddenLibs = ["libLuau.CodeGen.a", "libgame_render.a", "libgame_editor_model.a"];
  for (const lib of forbiddenLibs) {
    if (existsSync(join(buildDir, lib))) {
      throw new Error(`Forbidden desktop/CodeGen artifact built in iOS target: ${lib}`);
    }
  }
}

function reportArtifactSizes(buildDir, label) {
  const candidates = [
    "libnodetool_game_ios_runtime.a",
    "libgame_core.a",
    "libgame_physics.a",
    "libgame_scripts.a",
    "libgame_document.a",
    "libgame_scene.a",
    "libgame_types.a",
    "libgame_assets.a",
    "libgame_presentation.a",
    "libgame_boundary_json.a",
    "NodeToolGameIOS.app/NodeToolGameIOS",
  ];
  const sizes = [];
  for (const rel of candidates) {
    const full = join(buildDir, rel);
    if (existsSync(full)) {
      const st = statSync(full);
      const arch = runCapture("lipo", ["-archs", full]) || "unknown";
      sizes.push({ artifact: rel, bytes: st.size, arch });
    }
  }
  process.stdout.write(`\n[${label}] Built artifacts:\n`);
  for (const item of sizes) {
    const kib = (item.bytes / 1024).toFixed(1);
    process.stdout.write(`  - ${item.artifact}: ${item.bytes} bytes (${kib} KiB) [${item.arch}]\n`);
  }
  return sizes;
}

function buildNinjaTarget(name, sysroot, opts) {
  const buildDir = join(iosDir, `build-${name}`);
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(buildDir, { recursive: true });

  const configureArgs = [
    "-S",
    iosDir,
    "-B",
    buildDir,
    "-G",
    "Ninja",
    "-DCMAKE_SYSTEM_NAME=iOS",
    `-DCMAKE_OSX_SYSROOT=${sysroot}`,
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${opts.deploymentTarget}`,
    `-DCMAKE_BUILD_TYPE=${opts.config}`,
    "-DGAME_LUAU_CODEGEN=OFF",
    "-DGAME_IOS_BUILD_APP=ON",
    "-DCMAKE_JOB_POOLS=compile=2;link=1",
    "-DCMAKE_JOB_POOL_COMPILE=compile",
    "-DCMAKE_JOB_POOL_LINK=link",
    ...depsFlags(opts.depsRoot),
  ];

  run("cmake", configureArgs);
  verifyCacheConstraints(buildDir);
  run("cmake", [
    "--build",
    buildDir,
    "--target",
    "nodetool_game_ios_runtime",
    "NodeToolGameIOS",
    "--",
    "-j",
    "2",
    "-l",
    "8",
  ]);

  const appDoc = join(buildDir, "NodeToolGameIOS.app", "multiplayer-playground.json");
  if (!existsSync(appDoc)) {
    throw new Error(`Bundled document missing from .app bundle: ${appDoc}`);
  }
  const sizes = reportArtifactSizes(buildDir, name);
  if (!opts.keepBuild) {
    rmSync(buildDir, { recursive: true, force: true });
  }
  return sizes;
}

function buildXcodeSimulator(opts) {
  const buildDir = join(iosDir, "build-xcode-sim");
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(buildDir, { recursive: true });

  const configureArgs = [
    "-S",
    iosDir,
    "-B",
    buildDir,
    "-G",
    "Xcode",
    "-DCMAKE_SYSTEM_NAME=iOS",
    "-DCMAKE_OSX_SYSROOT=iphonesimulator",
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${opts.deploymentTarget}`,
    "-DGAME_LUAU_CODEGEN=OFF",
    "-DGAME_IOS_BUILD_APP=ON",
    ...depsFlags(opts.depsRoot),
  ];

  run("cmake", configureArgs);
  verifyCacheConstraints(buildDir);
  run("xcodebuild", [
    "-project",
    join(buildDir, "NodeToolGameIOS.xcodeproj"),
    "-scheme",
    "NodeToolGameIOS",
    "-configuration",
    opts.config,
    "-sdk",
    "iphonesimulator",
    "-arch",
    "arm64",
    "CODE_SIGNING_ALLOWED=NO",
    "ONLY_ACTIVE_ARCH=YES",
    "build",
  ]);

  const appBundle = join(buildDir, `${opts.config}-iphonesimulator`, "NodeToolGameIOS.app");
  const appBinary = join(appBundle, "NodeToolGameIOS");
  const appDoc = join(appBundle, "multiplayer-playground.json");
  if (!existsSync(appBinary) || !existsSync(appDoc)) {
    throw new Error(`Expected Xcode Simulator app bundle outputs missing under ${appBundle}`);
  }
  const st = statSync(appBinary);
  const arch = runCapture("lipo", ["-archs", appBinary]) || "unknown";
  process.stdout.write(
    `\n[xcode-sim] Built app bundle: ${appBundle}\n  - NodeToolGameIOS: ${st.size} bytes (${(st.size / 1024).toFixed(1)} KiB) [${arch}]\n`
  );

  if (!opts.keepBuild) {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const xcodeVersion = runCapture("xcodebuild", ["-version"]).replace(/\n/g, " | ");
  const iosSdk = runCapture("xcrun", ["-sdk", "iphoneos", "--show-sdk-version"]);
  const simSdk = runCapture("xcrun", ["-sdk", "iphonesimulator", "--show-sdk-version"]);
  process.stdout.write(
    `iOS host build environment:\n  Xcode: ${xcodeVersion || "unknown"}\n  iphoneos SDK: ${iosSdk || "unknown"}\n  iphonesimulator SDK: ${simSdk || "unknown"}\n  Deployment target: iOS ${opts.deploymentTarget}\n  Config: ${opts.config}\n`
  );

  verifyBundledAssets();

  if (opts.target === "simulator" || opts.target === "all") {
    buildNinjaTarget("iphonesimulator-arm64", "iphonesimulator", opts);
  }
  if (opts.target === "device" || opts.target === "all") {
    buildNinjaTarget("iphoneos-arm64", "iphoneos", opts);
  }
  if (opts.target === "xcode-sim" || opts.target === "all") {
    buildXcodeSimulator(opts);
  }
}

main();
