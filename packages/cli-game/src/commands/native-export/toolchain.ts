import { existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { NativeExportTarget } from "./common.js";

export interface ToolchainProbe {
  readonly commandExists: (command: string, env: NodeJS.ProcessEnv) => string | null;
  readonly directoryExists: (dirPath: string) => boolean;
  readonly fileExists: (filePath: string) => boolean;
  readonly listDir: (dirPath: string) => string[];
}

export interface ToolchainCheckReport {
  readonly target: NativeExportTarget;
  readonly ready: boolean;
  readonly missing: readonly string[];
  readonly detected: Readonly<Record<string, string>>;
  readonly remediation: readonly string[];
}

function defaultCommandExists(command: string, env: NodeJS.ProcessEnv): string | null {
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [command], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  });
  if (probe.status !== 0) {
    return null;
  }
  const firstLine = (probe.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return firstLine ?? command;
}

export const defaultToolchainProbe: ToolchainProbe = {
  commandExists: defaultCommandExists,
  directoryExists: (dirPath) => existsSync(dirPath),
  fileExists: (filePath) => existsSync(filePath),
  listDir: (dirPath) => (existsSync(dirPath) ? readdirSync(dirPath) : [])
};

export function checkIosToolchain(
  env: NodeJS.ProcessEnv = process.env,
  probe: ToolchainProbe = defaultToolchainProbe
): ToolchainCheckReport {
  const missing: string[] = [];
  const detected: Record<string, string> = {};
  const remediation: string[] = [];

  const cmakePath = probe.commandExists("cmake", env);
  if (cmakePath) {
    detected.cmake = cmakePath;
  } else {
    missing.push("cmake");
    remediation.push("Install CMake 3.22+ (e.g. `brew install cmake`).");
  }

  const xcodebuildPath = probe.commandExists("xcodebuild", env);
  if (xcodebuildPath) {
    detected.xcodebuild = xcodebuildPath;
  } else {
    missing.push("xcodebuild");
    remediation.push("Install Xcode on macOS and select it with `xcode-select --switch /Applications/Xcode.app`.");
  }

  return {
    target: "ios",
    ready: missing.length === 0,
    missing,
    detected,
    remediation
  };
}

function resolveAndroidNdkDir(
  sdkDir: string,
  env: NodeJS.ProcessEnv,
  probe: ToolchainProbe
): { readonly path: string; readonly hasToolchain: boolean } {
  const explicit = env.ANDROID_NDK_HOME?.trim() ?? "";
  if (explicit && probe.directoryExists(explicit)) {
    return {
      path: explicit,
      hasToolchain: probe.fileExists(join(explicit, "build", "cmake", "android.toolchain.cmake"))
    };
  }
  if (sdkDir) {
    const ndkRoot = join(sdkDir, "ndk");
    if (probe.directoryExists(ndkRoot)) {
      const versions = [...probe.listDir(ndkRoot)].sort().reverse();
      for (const version of versions) {
        const candidate = join(ndkRoot, version);
        if (probe.fileExists(join(candidate, "build", "cmake", "android.toolchain.cmake"))) {
          return { path: candidate, hasToolchain: true };
        }
      }
    }
    const legacy = join(sdkDir, "ndk-bundle");
    if (probe.directoryExists(legacy)) {
      return {
        path: legacy,
        hasToolchain: probe.fileExists(join(legacy, "build", "cmake", "android.toolchain.cmake"))
      };
    }
  }
  return { path: "", hasToolchain: false };
}

export function checkAndroidToolchain(
  env: NodeJS.ProcessEnv = process.env,
  probe: ToolchainProbe = defaultToolchainProbe
): ToolchainCheckReport {
  const missing: string[] = [];
  const detected: Record<string, string> = {};
  const remediation: string[] = [];

  const sdkCandidates = [env.ANDROID_HOME?.trim(), env.ANDROID_SDK_ROOT?.trim()].filter(
    (value): value is string => Boolean(value)
  );
  const sdkDir = sdkCandidates.find((dir) => probe.directoryExists(dir)) ?? "";
  if (sdkDir) {
    detected.ANDROID_HOME = sdkDir;
  } else {
    missing.push("ANDROID_HOME");
    remediation.push(
      'Install Android SDK (API 35) and export `ANDROID_HOME` (or `ANDROID_SDK_ROOT`), e.g. `export ANDROID_HOME="$HOME/Library/Android/sdk"`.'
    );
  }

  const ndk = resolveAndroidNdkDir(sdkDir, env, probe);
  if (ndk.path && ndk.hasToolchain) {
    detected.ANDROID_NDK_HOME = ndk.path;
  } else if (ndk.path && !ndk.hasToolchain) {
    missing.push("ANDROID_NDK_HOME (missing build/cmake/android.toolchain.cmake)");
    remediation.push(
      `ANDROID_NDK_HOME (${ndk.path}) is incomplete. Install NDK r26+ via sdkmanager: \`sdkmanager "ndk;27.2.12479018" "cmake;3.22.1"\`.`
    );
  } else {
    missing.push("ANDROID_NDK_HOME");
    remediation.push(
      'Install Android NDK r26+ and export `ANDROID_NDK_HOME`, e.g. `export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"`.'
    );
  }

  const gradlePath = probe.commandExists("gradle", env);
  if (gradlePath) {
    detected.gradle = gradlePath;
  } else {
    missing.push("gradle");
    remediation.push(
      "Install Gradle and ensure `gradle` is in PATH (or add an executable `./gradlew` wrapper to the project)."
    );
  }

  return {
    target: "android",
    ready: missing.length === 0,
    missing,
    detected,
    remediation
  };
}

export function checkServerToolchain(
  env: NodeJS.ProcessEnv = process.env,
  probe: ToolchainProbe = defaultToolchainProbe
): ToolchainCheckReport {
  const missing: string[] = [];
  const detected: Record<string, string> = {};
  const remediation: string[] = [];

  const dockerPath = probe.commandExists("docker", env);
  if (dockerPath) {
    detected.docker = dockerPath;
  } else {
    missing.push("docker");
    remediation.push("Install Docker to build and run the Linux dedicated server container image.");
  }

  const cmakePath = probe.commandExists("cmake", env);
  if (cmakePath) {
    detected.cmake = cmakePath;
  } else {
    missing.push("cmake");
    remediation.push("Install CMake 3.22+ to build `game-server` natively.");
  }

  return {
    target: "server",
    ready: missing.length === 0,
    missing,
    detected,
    remediation
  };
}

export function assertToolchainReady(report: ToolchainCheckReport): void {
  if (report.ready) {
    return;
  }
  const details = [
    `Missing required tools for ${report.target} export: ${report.missing.join(", ")}`,
    ...report.remediation.map((line) => `  - ${line}`)
  ].join("\n");
  throw new Error(details);
}
