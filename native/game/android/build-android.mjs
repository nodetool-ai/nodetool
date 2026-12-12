#!/usr/bin/env node
/**
 * Build helper for the native Android game host (APK + AAB).
 * Verifies ANDROID_HOME / ANDROID_SDK_ROOT and ANDROID_NDK_HOME before invoking Gradle.
 *
 * Usage:
 *   node native/game/android/build-android.mjs --check
 *   node native/game/android/build-android.mjs --apk [--abi arm64-v8a,x86_64] [--deps-root <dir>]
 *   node native/game/android/build-android.mjs --aab [--abi arm64-v8a] [--deps-root <dir>]
 */

import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const androidDir = resolve(fileURLToPath(new URL(".", import.meta.url)));

function printUsage() {
  process.stdout.write(
    [
      "Usage: node native/game/android/build-android.mjs [options]",
      "",
      "Options:",
      "  --check               Verify Android SDK, NDK, and Gradle availability",
      "  --apk                 Build installable debug APK (Gradle :app:assembleDebug)",
      "  --aab                 Build release App Bundle (Gradle :app:bundleRelease)",
      "  --abi <list>          Comma-separated ABI filters (default: arm64-v8a)",
      "  --deps-root <dir>     Pre-populated FetchContent _deps directory",
      "  --document <file>     Game document JSON to bundle as assets/game.json",
      "  --help                Show this help text",
      "",
      "Release signing credentials are read only from environment variables:",
      "  NODETOOL_ANDROID_KEYSTORE_FILE, NODETOOL_ANDROID_KEYSTORE_PASSWORD,",
      "  NODETOOL_ANDROID_KEY_ALIAS, NODETOOL_ANDROID_KEY_PASSWORD",
      "",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const opts = {
    checkOnly: false,
    task: "assembleDebug",
    abi: "arm64-v8a",
    depsRoot: "",
    documentPath: "",
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      opts.checkOnly = true;
    } else if (arg === "--apk") {
      opts.task = "assembleDebug";
    } else if (arg === "--aab") {
      opts.task = "bundleRelease";
    } else if (arg === "--abi" && i + 1 < argv.length) {
      opts.abi = argv[++i];
    } else if (arg === "--deps-root" && i + 1 < argv.length) {
      opts.depsRoot = resolve(argv[++i]);
    } else if (arg === "--document" && i + 1 < argv.length) {
      opts.documentPath = resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      process.stderr.write(`Unknown argument: ${arg}\n`);
      printUsage();
      process.exit(2);
    }
  }
  return opts;
}

function resolveAndroidSdk() {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(dir)) {
      return dir;
    }
  }
  return "";
}

function resolveAndroidNdk(sdkDir) {
  if (process.env.ANDROID_NDK_HOME && existsSync(process.env.ANDROID_NDK_HOME)) {
    return process.env.ANDROID_NDK_HOME;
  }
  if (sdkDir) {
    const ndkRoot = join(sdkDir, "ndk");
    if (existsSync(ndkRoot)) {
      const versions = readdirSync(ndkRoot).sort().reverse();
      for (const version of versions) {
        const candidate = join(ndkRoot, version);
        if (existsSync(join(candidate, "build", "cmake", "android.toolchain.cmake"))) {
          return candidate;
        }
      }
    }
    const legacyNdk = join(sdkDir, "ndk-bundle");
    if (existsSync(legacyNdk)) {
      return legacyNdk;
    }
  }
  return "";
}

function resolveGradleCommand() {
  const wrapper = join(androidDir, process.platform === "win32" ? "gradlew.bat" : "gradlew");
  if (existsSync(wrapper)) {
    return wrapper;
  }
  const probe = spawnSync("gradle", ["--version"], { stdio: "ignore" });
  if (probe.status === 0) {
    return "gradle";
  }
  return "";
}

function checkToolchain() {
  const sdkDir = resolveAndroidSdk();
  const ndkDir = resolveAndroidNdk(sdkDir);
  const gradleCmd = resolveGradleCommand();
  const issues = [];

  if (!sdkDir) {
    issues.push("ANDROID_HOME (or ANDROID_SDK_ROOT) is not set or does not exist.");
  }
  if (!ndkDir) {
    issues.push(
      "ANDROID_NDK_HOME is not set and no NDK was found under $ANDROID_HOME/ndk/."
    );
  } else if (!existsSync(join(ndkDir, "build", "cmake", "android.toolchain.cmake"))) {
    issues.push(`ANDROID_NDK_HOME (${ndkDir}) is missing build/cmake/android.toolchain.cmake.`);
  }
  if (!gradleCmd) {
    issues.push("Neither ./gradlew nor a system `gradle` binary was found in PATH.");
  }

  return { sdkDir, ndkDir, gradleCmd, issues };
}

function printToolchainMissing(issues) {
  process.stderr.write("Android toolchain check failed:\n");
  for (const issue of issues) {
    process.stderr.write(`  - ${issue}\n`);
  }
  process.stderr.write(
    [
      "",
      "Install Android SDK (API 35), NDK r26+ (or r27), CMake 3.22.1, and Gradle:",
      "  1. Install Android Studio or Android command-line tools (sdkmanager).",
      '  2. Run: sdkmanager "platforms;android-35" "build-tools;35.0.0" "ndk;27.2.12479018" "cmake;3.22.1"',
      "  3. Export environment variables:",
      '     export ANDROID_HOME="$HOME/Library/Android/sdk"',
      '     export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"',
      "  4. Install Gradle 8.7+ (or generate gradlew) and re-run this script.",
      "",
    ].join("\n")
  );
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printUsage();
  process.exit(0);
}

const envCheck = checkToolchain();
if (envCheck.issues.length > 0) {
  printToolchainMissing(envCheck.issues);
  process.exit(1);
}

if (opts.checkOnly) {
  process.stdout.write(
    [
      "Android toolchain check OK:",
      `  ANDROID_HOME:     ${envCheck.sdkDir}`,
      `  ANDROID_NDK_HOME: ${envCheck.ndkDir}`,
      `  Gradle:           ${envCheck.gradleCmd}`,
      "",
    ].join("\n")
  );
  process.exit(0);
}

const gradleArgs = [`:app:${opts.task}`, `-Pnodetool.abiFilters=${opts.abi}`];
if (opts.depsRoot) {
  gradleArgs.push(`-Pnodetool.depsRoot=${opts.depsRoot}`);
}
if (opts.documentPath) {
  gradleArgs.push(`-Pnodetool.gameDocument=${opts.documentPath}`);
}

const result = spawnSync(envCheck.gradleCmd, gradleArgs, {
  cwd: androidDir,
  stdio: "inherit",
  env: {
    ...process.env,
    ANDROID_HOME: envCheck.sdkDir,
    ANDROID_SDK_ROOT: envCheck.sdkDir,
    ANDROID_NDK_HOME: envCheck.ndkDir,
  },
});

if (result.error) {
  process.stderr.write(`Failed to run Gradle: ${result.error.message}\n`);
  process.exit(1);
}

process.exit(result.status ?? 1);
