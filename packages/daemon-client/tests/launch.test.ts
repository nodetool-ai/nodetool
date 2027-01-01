import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { windowsSystem32Binary } from "../src/endpoint.js";
import { ClientErrorCode, DaemonError } from "../src/errors.js";
import {
  buildWindowsWmiDaemonEnv,
  DAEMON_ALLOW_DEV_ENV_VAR,
  daemonBinary,
  daemonLaunchEnv,
  daemonPlatformPackageName,
  daemonResolutionError,
  defaultResolvePackageDirFrom,
  discoverOptionalNativeRuntime,
  executeWindowsBreakawayLaunch,
  filterDaemonColdStartEnv,
  hasDaemonBinaryOrThrow,
  isAllowedDaemonColdStartEnvVar,
  launchDaemon,
  processGone,
  quoteWindowsArgument,
  resolveDaemonService,
  WINDOWS_BREAKAWAY_LAUNCH_PS,
  WINDOWS_WMI_DAEMON_ENV_ALLOWLIST,
  type WindowsDaemonLaunchRequest,
  type WindowsLaunchHelperProcess
} from "../src/launch.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe("daemonBinary discovery", () => {
  it("formats platform package names consistently", () => {
    expect(daemonPlatformPackageName("darwin", "arm64")).toBe("@nodetool-ai/daemon-darwin-arm64");
    expect(daemonPlatformPackageName("linux", "x64")).toBe("@nodetool-ai/daemon-linux-x64");
    expect(daemonPlatformPackageName("win32", "x64")).toBe("@nodetool-ai/daemon-win32-x64");
  });

  it("prefers explicit daemonPath, then NODETOOL_DAEMON_PATH, then sibling, then Helpers, then platform package", () => {
    const existing = new Set<string>([
      "/custom/nodetool-daemon",
      "/env/daemon",
      "/app/Contents/MacOS/nodetool-daemon",
      "/app/Contents/Helpers/nodetool-daemon",
      "/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon"
    ]);
    const baseOptions = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/app/Contents/MacOS/node",
      env: {},
      exists: (path: string) => existing.has(path),
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? "/node_modules/@nodetool-ai/daemon-darwin-arm64" : null
    };

    // 1. Explicit daemonPath wins
    expect(daemonBinary("/custom/nodetool-daemon", { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "/env/daemon" } })).toBe(
      "/custom/nodetool-daemon"
    );

    // 2. NODETOOL_DAEMON_PATH wins over sibling
    expect(daemonBinary(undefined, { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "/env/daemon" } })).toBe("/env/daemon");

    // 2b. Missing, relative, or bare overrides fail closed (null) without falling through
    expect(daemonBinary("/missing/nodetool-daemon", baseOptions)).toBeNull();
    expect(daemonBinary("./nodetool-daemon", baseOptions)).toBeNull();
    expect(daemonBinary(undefined, { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "/missing/daemon" } })).toBeNull();
    expect(daemonBinary(undefined, { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "./nodetool-daemon" } })).toBeNull();
    expect(daemonBinary(undefined, { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "nodetool-daemon" } })).toBeNull();

    // 3. Sibling of execPath wins over Helpers and platform package
    expect(daemonBinary(undefined, baseOptions)).toBe("/app/Contents/MacOS/nodetool-daemon");

    // 4. macOS ../Helpers/nodetool-daemon wins over platform package
    existing.delete("/app/Contents/MacOS/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/app/Contents/Helpers/nodetool-daemon");

    // 5. Optional platform package bin/nodetool-daemon
    existing.delete("/app/Contents/Helpers/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon");

    // 6. Optional platform package root fallback
    existing.delete("/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon");
    existing.add("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");

    // 7. Installed macOS /Applications/Nodetool.app bundle fallback
    existing.delete("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");
    existing.add("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    expect(daemonBinary(undefined, { ...baseOptions, env: { HOME: "/Users/alice" } })).toBe(
      "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
    );

    // 8. Installed macOS ~/Applications/Nodetool.app bundle fallback
    existing.delete("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    existing.add("/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    expect(daemonBinary(undefined, { ...baseOptions, env: { HOME: "/Users/alice" } })).toBe(
      "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
    );

    // 9. None present -> null
    existing.clear();
    expect(daemonBinary(undefined, baseOptions)).toBeNull();
  });

  it("uses nodetool-daemon.exe and skips macOS Helpers on win32", () => {
    const probed: string[] = [];
    const winPkgBin = "C:\\repo\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe";
    const result = daemonBinary(undefined, {
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {},
      exists: (path: string) => {
        probed.push(path);
        return path === winPkgBin;
      },
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-win32-x64" ? "C:\\repo\\node_modules\\@nodetool-ai\\daemon-win32-x64" : null
    });
    expect(result).toBe(winPkgBin);
    expect(probed.some((p) => p.includes("Helpers"))).toBe(false);
    expect(probed).toContain("C:\\Program Files\\nodejs\\nodetool-daemon.exe");
  });
  it("F3/SOL-3: rejects relative or bare daemon overrides even when a decoy executable exists in process.cwd()", async () => {
    const decoyDir = await mkdtemp(join(tmpdir(), "daemon-decoy-cwd-"));
    tempDirs.push(decoyDir);
    const exeName = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const decoyBin = join(decoyDir, exeName);
    const migrateName = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
    await mkdir(join(decoyDir, "modules"), { recursive: true });
    await writeFile(decoyBin, "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(decoyDir, migrateName), "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(decoyDir, "modules", "descriptors.json"), "{}", "utf8");
    await writeFile(join(decoyDir, "modules", "migrate.bin"), "", "utf8");
    if (process.platform !== "win32") {
      await chmod(decoyBin, 0o755);
      await chmod(join(decoyDir, migrateName), 0o755);
    }

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      expect(daemonBinary(`./${exeName}`, { env: {} })).toBeNull();
      expect(daemonBinary(exeName, { env: {} })).toBeNull();
      expect(daemonBinary(undefined, { env: { NODETOOL_DAEMON_PATH: `./${exeName}` } })).toBeNull();
      expect(daemonBinary(undefined, { env: { NODETOOL_DAEMON_PATH: exeName } })).toBeNull();
      // Valid absolute path with all companions resolves cleanly.
      expect(daemonBinary(decoyBin, { env: {} })).toBe(decoyBin);
      expect(daemonBinary(undefined, { env: { NODETOOL_DAEMON_PATH: decoyBin } })).toBe(decoyBin);
      // Removing a required migration asset makes strict production daemonBinary fail closed.
      await rm(join(decoyDir, "modules", "migrate.bin"));
      expect(daemonBinary(decoyBin, { env: {} })).toBeNull();
      expect(daemonBinary(undefined, { env: { NODETOOL_DAEMON_PATH: decoyBin } })).toBeNull();
    } finally {
      process.chdir(prevCwd);
    }
  });
});

function makeNativeRuntimeFs(opts: {
  platform: NodeJS.Platform;
  arch: string;
  hostDir: string;
  platformDir: string;
  files: Set<string>;
  dirs: Set<string>;
  executables?: Set<string>;
  version?: string;
}) {
  const sep = opts.platform === "win32" ? "\\" : "/";
  const version = opts.version ?? "0.8.21";
  const hostManifest = `${opts.hostDir}${sep}package.json`;
  const platformPkgName = `@nodetool-ai/native-runtime-${opts.platform}-${opts.arch}`;
  const platformManifest = `${opts.platformDir}${sep}package.json`;
  opts.files.add(hostManifest);
  opts.files.add(platformManifest);
  const manifests: Record<string, string> = {
    [hostManifest]: JSON.stringify({ name: "@nodetool-ai/native-runtime", version }),
    [platformManifest]: JSON.stringify({ name: platformPkgName, version, protocolVersion: 2 })
  };
  return {
    platform: opts.platform,
    arch: opts.arch,
    isFile: (p: string): boolean => opts.files.has(p),
    isDirectory: (p: string): boolean => opts.dirs.has(p),
    isExecutable: (p: string): boolean => (opts.executables ?? opts.files).has(p),
    readFile: (p: string): string => {
      const content = manifests[p];
      if (content === undefined) {
        throw new Error(`ENOENT: ${p}`);
      }
      return content;
    },
    resolvePackageDir: (name: string): string | null => {
      if (name === "@nodetool-ai/native-runtime") return opts.hostDir;
      if (name === platformPkgName) return opts.platformDir;
      return null;
    }
  };
}

describe("optional @nodetool-ai/native-runtime daemon launch discovery", () => {
  it("locates nodetool-graph-runner, modules/guest.js, and modules/guest.assets/ as one strict compatibility unit", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const runner = `${platformDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const guestAssets = `${hostDir}/modules/guest.assets`;
    const linuxFs = makeNativeRuntimeFs({
      platform: "linux",
      arch: "x64",
      hostDir,
      platformDir,
      files: new Set([runner, guest]),
      dirs: new Set([guestAssets]),
      executables: new Set([runner])
    });

    expect(discoverOptionalNativeRuntime(linuxFs)).toEqual({
      graphRunner: runner,
      guestBundle: guest
    });

    // Missing guest.assets/ fails closed
    expect(
      discoverOptionalNativeRuntime({
        ...linuxFs,
        isDirectory: () => false
      })
    ).toEqual({ graphRunner: null, guestBundle: null });

    // Non-executable runner fails closed (no existence-only predicate)
    expect(
      discoverOptionalNativeRuntime({
        ...linuxFs,
        isExecutable: () => false
      })
    ).toEqual({ graphRunner: null, guestBundle: null });

    // Windows uses .exe suffix
    const winPlatformDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64";
    const winHostDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime";
    const winRunner = `${winPlatformDir}\\bin\\nodetool-graph-runner.exe`;
    const winGuest = `${winHostDir}\\modules\\guest.js`;
    const winAssets = `${winHostDir}\\modules\\guest.assets`;
    const winFs = makeNativeRuntimeFs({
      platform: "win32",
      arch: "x64",
      hostDir: winHostDir,
      platformDir: winPlatformDir,
      files: new Set([winRunner, winGuest]),
      dirs: new Set([winAssets]),
      executables: new Set([winRunner])
    });
    expect(discoverOptionalNativeRuntime(winFs)).toEqual({
      graphRunner: winRunner,
      guestBundle: winGuest
    });

    // Absent native-runtime packages return nulls cleanly
    expect(
      discoverOptionalNativeRuntime({
        platform: "linux",
        arch: "x64",
        isFile: () => false,
        isDirectory: () => false,
        isExecutable: () => false,
        resolvePackageDir: () => null
      })
    ).toEqual({ graphRunner: null, guestBundle: null });
  });

  it.skipIf(process.platform === "win32")(
    "F4/SOL-9: enforces real POSIX execute bits and guest.assets/ directory on disk in discoverOptionalNativeRuntime",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "daemon-native-rt-strict-"));
      tempDirs.push(root);
      const hostDir = join(root, "@nodetool-ai", "native-runtime");
      const platformPkg = `@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
      const platformDir = join(root, "@nodetool-ai", `native-runtime-${process.platform}-${process.arch}`);
      const runner = join(platformDir, "bin", "nodetool-graph-runner");
      const guest = join(hostDir, "modules", "guest.js");
      const guestAssets = join(hostDir, "modules", "guest.assets");
      await mkdir(join(platformDir, "bin"), { recursive: true });
      await mkdir(guestAssets, { recursive: true });
      await writeFile(join(hostDir, "package.json"), JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "0.8.21" }), "utf8");
      await writeFile(join(platformDir, "package.json"), JSON.stringify({ name: platformPkg, version: "0.8.21", protocolVersion: 2 }), "utf8");
      await writeFile(guest, "export {};\n", "utf8");
      await writeFile(runner, "#!/bin/sh\nexit 0\n", "utf8");
      await chmod(runner, 0o644);

      const resolvePackageDir = (name: string): string | null => {
        if (name === "@nodetool-ai/native-runtime") return hostDir;
        if (name === platformPkg) return platformDir;
        return null;
      };

      // Non-executable runner fails closed on real disk
      expect(discoverOptionalNativeRuntime({ resolvePackageDir })).toEqual({
        graphRunner: null,
        guestBundle: null
      });

      // Executable runner with guest + guest.assets/ succeeds
      await chmod(runner, 0o755);
      expect(discoverOptionalNativeRuntime({ resolvePackageDir })).toEqual({
        graphRunner: runner,
        guestBundle: guest
      });

      // Removing guest.assets/ fails closed
      await rm(guestAssets, { recursive: true, force: true });
      expect(discoverOptionalNativeRuntime({ resolvePackageDir })).toEqual({
        graphRunner: null,
        guestBundle: null
      });
    }
  );

  it("populates NODETOOL_GRAPH_RUNNER_PATH and NODETOOL_GUEST_BUNDLE without overriding explicit caller configuration", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-darwin-arm64";
    const runner = `${platformDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const guestAssets = `${hostDir}/modules/guest.assets`;
    const customGuest = "/custom-guest/guest.bin";
    const customGuestAssets = "/custom-guest/guest.assets";
    const customCompleteRunner = "/custom-complete/nodetool-graph-runner";
    const customCompleteGuest = "/custom-complete/guest.bin";
    const customCompleteAssets = "/custom-complete/guest.assets";
    const customBareRunner = "/custom/bare-runner";
    const files = new Set([
      runner,
      guest,
      customGuest,
      customCompleteRunner,
      customCompleteGuest,
      customBareRunner
    ]);
    const dirs = new Set([guestAssets, customGuestAssets, customCompleteAssets]);
    const executables = new Set([runner, customCompleteRunner, customBareRunner]);
    const opts = makeNativeRuntimeFs({
      platform: "darwin",
      arch: "arm64",
      hostDir,
      platformDir,
      files,
      dirs,
      executables
    });

    // 1. Auto-discovers both runner and guest bundle when unset
    expect(daemonLaunchEnv([], { ...opts, env: { PATH: "/usr/bin" } })).toEqual({
      PATH: "/usr/bin",
      NODETOOL_GRAPH_RUNNER_PATH: runner,
      NODETOOL_GUEST_BUNDLE: guest
    });

    // 2. Preserves explicit validated NODETOOL_GUEST_BUNDLE (with sibling .assets/) while still discovering runner
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GUEST_BUNDLE: customGuest } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: runner,
      NODETOOL_GUEST_BUNDLE: customGuest
    });

    // 2b. Rejects explicit NODETOOL_GUEST_BUNDLE when missing its file or sibling .assets/ directory
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GUEST_BUNDLE: "/missing/guest.bin" } })
    ).toEqual({});
    dirs.delete(customGuestAssets);
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GUEST_BUNDLE: customGuest } })
    ).toEqual({});
    dirs.add(customGuestAssets);

    // 3. ASTRA2-7: Incomplete legacy NODETOOL_GRAPH_RUNNER or NODETOOL_GRAPH_RUNNER_PATH without adjacent guest is NOT forwarded
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER: customBareRunner } })
    ).toEqual({});
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER_PATH: customBareRunner } })
    ).toEqual({});

    // 3b. Complete custom runner (adjacent guest + guest.assets/) IS validated and forwarded
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER: customCompleteRunner } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: customCompleteRunner,
      NODETOOL_GUEST_BUNDLE: customCompleteGuest
    });
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER_PATH: customCompleteRunner } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: customCompleteRunner,
      NODETOOL_GUEST_BUNDLE: customCompleteGuest
    });

    // 3c. Bare custom runner paired with an explicit validated NODETOOL_GUEST_BUNDLE (+ .assets/) IS allowed
    expect(
      daemonLaunchEnv([], {
        ...opts,
        env: {
          NODETOOL_GRAPH_RUNNER_PATH: customBareRunner,
          NODETOOL_GUEST_BUNDLE: customGuest
        }
      })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: customBareRunner,
      NODETOOL_GUEST_BUNDLE: customGuest
    });

    // 4. Pairs explicit NODETOOL_GRAPH_RUNNER_PATH with discovered guest.js when pointing to the discovered npm package runner
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER_PATH: runner } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: runner,
      NODETOOL_GUEST_BUNDLE: guest
    });

    // 5. Does not inject env vars when --graph-runner, --disable-triggers, or NODETOOL_DISABLE_TRIGGERS=1 is set
    expect(
      daemonLaunchEnv(["--graph-runner", "/explicit/runner"], { ...opts, env: {} })
    ).toEqual({});
    expect(
      daemonLaunchEnv(["--disable-triggers"], { ...opts, env: {} })
    ).toEqual({});
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_DISABLE_TRIGGERS: "1" } })
    ).toEqual({ NODETOOL_DISABLE_TRIGGERS: "1" });

    // 6. Never injects orphaned guest.js when platform runner binary is missing (--omit=optional)
    files.delete(runner);
    executables.delete(runner);
    expect(daemonLaunchEnv([], { ...opts, env: {} })).toEqual({});
  });

  it("ASTRA2-7: rejects incomplete explicit or adjacent graph-runner units missing adjacent guest or guest.assets/ and allows independent guest only via validated NODETOOL_GUEST_BUNDLE", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const npmRunner = `${platformDir}/bin/nodetool-graph-runner`;
    const npmGuest = `${hostDir}/modules/guest.bin`;
    const npmAssets = `${hostDir}/modules/guest.assets`;

    const adjacentDaemon = "/opt/custom/nodetool-daemon";
    const adjacentRunner = "/opt/custom/nodetool-graph-runner";
    const adjacentGuest = "/opt/custom/guest.js";
    const adjacentAssets = "/opt/custom/guest.assets";
    const overrideGuest = "/opt/override/custom.bin";
    const overrideAssets = "/opt/override/custom.assets";

    const files = new Set([npmRunner, npmGuest, adjacentDaemon, adjacentRunner, overrideGuest]);
    const dirs = new Set([npmAssets, overrideAssets]);
    const executables = new Set([npmRunner, adjacentDaemon, adjacentRunner]);
    const baseFs = makeNativeRuntimeFs({
      platform: "linux",
      arch: "x64",
      hostDir,
      platformDir,
      files,
      dirs,
      executables
    });

    // 1. Adjacent runner without adjacent guest -> neither adjacent nor npm runner forwarded
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        daemonPath: adjacentDaemon,
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // 2. Adjacent runner with adjacent guest.js MISSING guest.assets/ -> not forwarded
    files.add(adjacentGuest);
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        daemonPath: adjacentDaemon,
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({ PATH: "/usr/bin" });
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        env: { PATH: "/usr/bin", NODETOOL_GRAPH_RUNNER_PATH: adjacentRunner }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // 3. Adjacent runner with adjacent guest.js AND guest.assets/ -> complete unit validated & forwarded
    dirs.add(adjacentAssets);
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        daemonPath: adjacentDaemon,
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({
      PATH: "/usr/bin",
      NODETOOL_GRAPH_RUNNER_PATH: adjacentRunner,
      NODETOOL_GUEST_BUNDLE: adjacentGuest
    });

    // 4. Independent guest without adjacent guest works ONLY with explicit validated NODETOOL_GUEST_BUNDLE (+ .assets/)
    files.delete(adjacentGuest);
    dirs.delete(adjacentAssets);
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        daemonPath: adjacentDaemon,
        env: { PATH: "/usr/bin", NODETOOL_GUEST_BUNDLE: overrideGuest }
      })
    ).toEqual({
      PATH: "/usr/bin",
      NODETOOL_GRAPH_RUNNER_PATH: adjacentRunner,
      NODETOOL_GUEST_BUNDLE: overrideGuest
    });

    // Removing override's .assets/ directory makes the independent guest invalid -> fails closed
    dirs.delete(overrideAssets);
    expect(
      daemonLaunchEnv([], {
        ...baseFs,
        daemonPath: adjacentDaemon,
        env: { PATH: "/usr/bin", NODETOOL_GUEST_BUNDLE: overrideGuest }
      })
    ).toEqual({ PATH: "/usr/bin" });
  });

  it("ASTRA2-18: rejects leading/trailing whitespace consistently on runtime path overrides", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const npmRunner = `${platformDir}/bin/nodetool-graph-runner`;
    const npmGuest = `${hostDir}/modules/guest.bin`;
    const npmAssets = `${hostDir}/modules/guest.assets`;
    const customRunner = "/opt/custom/nodetool-graph-runner";
    const customGuest = "/opt/custom/guest.bin";
    const customAssets = "/opt/custom/guest.assets";
    const daemonExe = "/opt/custom/nodetool-daemon";
    const migrateExe = "/opt/custom/nodetool-migrate";
    const files = new Set([
      npmRunner,
      npmGuest,
      customRunner,
      customGuest,
      daemonExe,
      migrateExe,
      "/opt/custom/modules/descriptors.json",
      "/opt/custom/modules/migrate.bin"
    ]);
    const dirs = new Set([npmAssets, customAssets]);
    const executables = new Set([npmRunner, customRunner, daemonExe, migrateExe]);
    const fsOpts = makeNativeRuntimeFs({
      platform: "linux",
      arch: "x64",
      hostDir,
      platformDir,
      files,
      dirs,
      executables
    });

    // Leading/trailing whitespace on NODETOOL_SCHEDULER_PATH and NODETOOL_DAEMON_PATH stripped from launch env
    expect(
      daemonLaunchEnv(["--disable-triggers"], {
        ...fsOpts,
        env: {
          PATH: "/usr/bin",
          NODETOOL_SCHEDULER_PATH: " /opt/custom/nodetool-scheduler",
          NODETOOL_DAEMON_PATH: `${daemonExe} `,
          NODETOOL_GRAPH_RUNNER_PATH: ` ${customRunner} `,
          NODETOOL_GUEST_BUNDLE: `\t${customGuest}`
        }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // Whitespace-padded NODETOOL_GRAPH_RUNNER_PATH fails closed (not forwarded and no npm fallback)
    expect(
      daemonLaunchEnv([], {
        ...fsOpts,
        env: { PATH: "/usr/bin", NODETOOL_GRAPH_RUNNER_PATH: ` ${customRunner}` }
      })
    ).toEqual({ PATH: "/usr/bin" });
    expect(
      daemonLaunchEnv([], {
        ...fsOpts,
        env: { PATH: "/usr/bin", NODETOOL_GRAPH_RUNNER_PATH: `${customRunner} ` }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // Whitespace-padded NODETOOL_GUEST_BUNDLE fails closed
    expect(
      daemonLaunchEnv([], {
        ...fsOpts,
        env: { PATH: "/usr/bin", NODETOOL_GUEST_BUNDLE: ` ${customGuest} ` }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // Whitespace-padded NODETOOL_DAEMON_PATH / explicit daemonPath rejected by resolveDaemonService and daemonBinary
    expect(
      resolveDaemonService(` ${daemonExe}`, {
        platform: "linux",
        arch: "x64",
        env: {},
        isFile: (p) => files.has(p),
        isExecutable: (p) => executables.has(p)
      })
    ).toMatchObject({ status: "invalid", source: "explicit", reason: "invalid_override" });
    expect(
      resolveDaemonService(undefined, {
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_DAEMON_PATH: `${daemonExe} ` },
        isFile: (p) => files.has(p),
        isExecutable: (p) => executables.has(p)
      })
    ).toMatchObject({ status: "invalid", source: "env", reason: "invalid_override" });
    expect(
      daemonBinary(` ${daemonExe}`, {
        platform: "linux",
        arch: "x64",
        env: {},
        exists: (p) => files.has(p)
      })
    ).toBeNull();
    expect(
      daemonBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_DAEMON_PATH: ` ${daemonExe} ` },
        exists: (p) => files.has(p)
      })
    ).toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "ASTRA2-3: threads custom env to launchDaemon and resolveDaemonService without mutating process.env",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "daemon-launch-custom-env-"));
      tempDirs.push(dir);
      const fakeDaemon = join(dir, "nodetool-daemon");
      const fakeMigrate = join(dir, "nodetool-migrate");
      await mkdir(join(dir, "modules"), { recursive: true });
      await writeFile(join(dir, "modules", "descriptors.json"), "{}", "utf8");
      await writeFile(join(dir, "modules", "migrate.bin"), "", "utf8");
      await writeFile(fakeMigrate, "#!/bin/sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });
      await chmod(fakeMigrate, 0o755);
      await writeFile(
        fakeDaemon,
        [
          `#!${process.execPath}`,
          'const fs = require("node:fs");',
          'const payload = JSON.stringify({',
          '  result: "serving",',
          '  masterKey: process.env.SECRETS_MASTER_KEY ?? null,',
          '  projectsDir: process.env.PROJECTS_DIR ?? null,',
          '  customTag: process.env.NODETOOL_TEST_CALLER_TAG ?? null,',
          '  daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null',
          "});",
          'fs.writeSync(3, payload + "\\n");'
        ].join("\n"),
        { encoding: "utf8", mode: 0o755 }
      );
      await chmod(fakeDaemon, 0o755);

      const prevMasterKey = process.env.SECRETS_MASTER_KEY;
      const prevProjectsDir = process.env.PROJECTS_DIR;
      const prevDaemonPath = process.env.NODETOOL_DAEMON_PATH;
      const prevCustomTag = process.env.NODETOOL_TEST_CALLER_TAG;
      const customEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SECRETS_MASTER_KEY: "isolated-per-call-master-key",
        PROJECTS_DIR: "/tmp/isolated-caller-a-projects",
        NODETOOL_DAEMON_PATH: fakeDaemon,
        NODETOOL_TEST_CALLER_TAG: "caller-A-stripped-in-prod"
      };

      const resolved = resolveDaemonService(undefined, { env: customEnv });
      expect(resolved).toMatchObject({
        status: "found",
        source: "env",
        executable: fakeDaemon
      });

      const launchResult = await launchDaemon(
        fakeDaemon,
        join(dir, "nodetool.sqlite3"),
        ["--disable-triggers"],
        performance.now() + 5_000,
        undefined,
        { env: customEnv }
      );
      expect(launchResult).toEqual({
        result: "serving",
        masterKey: "isolated-per-call-master-key",
        projectsDir: "/tmp/isolated-caller-a-projects",
        customTag: null,
        daemonPath: fakeDaemon
      });

      // Global process.env must remain completely untouched.
      expect(process.env.SECRETS_MASTER_KEY).toBe(prevMasterKey);
      expect(process.env.PROJECTS_DIR).toBe(prevProjectsDir);
      expect(process.env.NODETOOL_DAEMON_PATH).toBe(prevDaemonPath);
      expect(process.env.NODETOOL_TEST_CALLER_TAG).toBe(prevCustomTag);
    }
  );

  it.skipIf(process.platform === "win32")(
    "passes discovered native-runtime env vars to spawned nodetool-daemon",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "daemon-launch-env-"));
      tempDirs.push(dir);
      const fakeDaemon = join(dir, "fake-daemon");
      const script = [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        'const payload = JSON.stringify({',
        '  result: "serving",',
        '  runner: process.env.NODETOOL_GRAPH_RUNNER_PATH ?? null,',
        '  guest: process.env.NODETOOL_GUEST_BUNDLE ?? null',
        '});',
        'fs.writeSync(3, payload + "\\n");'
      ].join("\n");
      await writeFile(fakeDaemon, script, { encoding: "utf8", mode: 0o755 });
      await chmod(fakeDaemon, 0o755);

      const hostDir = "/opt/@nodetool-ai/native-runtime";
      const platformDir = `/opt/@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
      const runner = `${platformDir}/bin/nodetool-graph-runner`;
      const guest = `${hostDir}/modules/guest.js`;
      const guestAssets = `${hostDir}/modules/guest.assets`;
      const fsOpts = makeNativeRuntimeFs({
        platform: process.platform,
        arch: process.arch,
        hostDir,
        platformDir,
        files: new Set([runner, guest]),
        dirs: new Set([guestAssets]),
        executables: new Set([runner])
      });

      const launchResult = await launchDaemon(
        fakeDaemon,
        join(dir, "nodetool.sqlite3"),
        [],
        performance.now() + 5_000,
        undefined,
        {
          ...fsOpts,
          env: { PATH: process.env.PATH }
        }
      );

      expect(launchResult).toEqual({
        result: "serving",
        runner,
        guest
      });
    }
  );

  it("never returns an orphan guest bundle from real @nodetool-ai/native-runtime when platform runner is absent", () => {
    const guestSuffix = join("modules", "guest.js");
    const discovered = discoverOptionalNativeRuntime({
      isFile: (p) => p.endsWith(guestSuffix) || p.endsWith("package.json"),
      isDirectory: (p) => p.endsWith(join("modules", "guest.assets")),
      isExecutable: () => false
    });
    expect(discovered).toEqual({ graphRunner: null, guestBundle: null });
  });

  it("falls back to walking up from package main when exports omits ./package.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "daemon-resolve-fallback-"));
    tempDirs.push(dir);
    const pkgRoot = join(dir, "node_modules", "@nodetool-ai", "native-runtime");
    const distDir = join(pkgRoot, "dist");
    await mkdir(distDir, { recursive: true });
    await writeFile(
      join(pkgRoot, "package.json"),
      JSON.stringify({
        name: "@nodetool-ai/native-runtime",
        version: "0.0.1",
        type: "module",
        exports: {
          ".": {
            default: "./dist/index.js"
          }
        }
      }),
      "utf8"
    );
    await writeFile(join(distDir, "index.js"), "export {};\n", "utf8");
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "consumer", private: true }), "utf8");

    expect(defaultResolvePackageDirFrom(join(dir, "package.json"), "@nodetool-ai/native-runtime")).toBe(
      await realpath(pkgRoot)
    );
    expect(defaultResolvePackageDirFrom(join(dir, "package.json"), "@nodetool-ai/does-not-exist-pkg")).toBeNull();
  });

  it("OP24: prefers guest.bin over guest.js and does not inject npm runner for app-bundled or adjacent-runner daemons", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-darwin-arm64";
    const npmRunner = `${platformDir}/bin/nodetool-graph-runner`;
    const hostGuestJs = `${hostDir}/modules/guest.js`;
    const hostGuestBin = `${hostDir}/modules/guest.bin`;
    const hostGuestAssets = `${hostDir}/modules/guest.assets`;
    const fsOpts = makeNativeRuntimeFs({
      platform: "darwin",
      arch: "arm64",
      hostDir,
      platformDir,
      files: new Set([npmRunner, hostGuestJs, hostGuestBin]),
      dirs: new Set([hostGuestAssets]),
      executables: new Set([npmRunner])
    });

    expect(discoverOptionalNativeRuntime(fsOpts)).toEqual({
      graphRunner: npmRunner,
      guestBundle: hostGuestBin
    });

    // Platform package fallback also prefers guest.bin over guest.js
    const pkgGuestBin = `${platformDir}/bin/guest.bin`;
    const pkgGuestJs = `${platformDir}/bin/guest.js`;
    const pkgGuestAssets = `${platformDir}/bin/guest.assets`;
    const pkgFsOpts = makeNativeRuntimeFs({
      platform: "darwin",
      arch: "arm64",
      hostDir,
      platformDir,
      files: new Set([npmRunner, pkgGuestBin, pkgGuestJs]),
      dirs: new Set([pkgGuestAssets]),
      executables: new Set([npmRunner])
    });
    expect(discoverOptionalNativeRuntime(pkgFsOpts)).toEqual({
      graphRunner: npmRunner,
      guestBundle: pkgGuestBin
    });

    // App-bundled daemon must not receive npm NODETOOL_GRAPH_RUNNER_PATH
    expect(
      daemonLaunchEnv([], {
        ...fsOpts,
        daemonPath: "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({ PATH: "/usr/bin" });

    // Daemon with an adjacent nodetool-graph-runner must not receive npm NODETOOL_GRAPH_RUNNER_PATH
    const adjacentFiles = new Set([npmRunner, hostGuestJs, hostGuestBin, "/opt/custom/nodetool-graph-runner"]);
    const adjacentFsOpts = makeNativeRuntimeFs({
      platform: "darwin",
      arch: "arm64",
      hostDir,
      platformDir,
      files: adjacentFiles,
      dirs: new Set([hostGuestAssets]),
      executables: new Set([npmRunner, "/opt/custom/nodetool-graph-runner"])
    });
    expect(
      daemonLaunchEnv([], {
        ...adjacentFsOpts,
        daemonPath: "/opt/custom/nodetool-daemon",
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({ PATH: "/usr/bin" });
  });

  it("CA2-1: strips NODETOOL_SIDECAR_TOKEN and NODETOOL_SIDECAR_URL from daemon launch env", () => {
    const baseEnv = {
      PATH: "/usr/bin",
      NODETOOL_SIDECAR_TOKEN: "job-secret-token",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234"
    };
    const launched = daemonLaunchEnv([], {
      platform: "linux",
      arch: "x64",
      env: baseEnv,
      isFile: () => false,
      isDirectory: () => false,
      isExecutable: () => false,
      resolvePackageDir: () => null
    });
    expect(launched).toEqual({ PATH: "/usr/bin" });
    expect(
      daemonLaunchEnv(["--disable-triggers"], {
        platform: "linux",
        arch: "x64",
        env: baseEnv,
        isFile: () => false,
        isDirectory: () => false,
        isExecutable: () => false,
        resolvePackageDir: () => null
      })
    ).toEqual({ PATH: "/usr/bin" });
  });

  it("OP2-14/CB2-19: canonicalizes symlinked daemonPath, falls back to NODETOOL_DAEMON_PATH, and detects C++ dev-build and Electron resources/daemon layouts", async () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = `/app/node_modules/@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
    const npmRunner = `${platformDir}/bin/${process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner"}`;
    const hostGuest = `${hostDir}/modules/guest.bin`;
    const hostGuestAssets = `${hostDir}/modules/guest.assets`;

    // 1. Canonicalizes symlinked daemonPath via realpathSync before checking adjacency
    if (process.platform !== "win32") {
      const root = await mkdtemp(join(tmpdir(), "daemon-launch-symlink-"));
      tempDirs.push(root);
      const realDir = join(root, "real");
      const linkDir = join(root, "link");
      await mkdir(realDir, { recursive: true });
      await mkdir(linkDir, { recursive: true });
      const realDaemon = join(realDir, "nodetool-daemon");
      const realRunner = join(realDir, "nodetool-graph-runner");
      const linkDaemon = join(linkDir, "nodetool-daemon");
      await writeFile(realDaemon, "#!/bin/sh\n", "utf8");
      await writeFile(realRunner, "#!/bin/sh\n", "utf8");
      await symlink(realDaemon, linkDaemon);
      const canonicalRunner = await realpath(realRunner);

      const symlinkFs = makeNativeRuntimeFs({
        platform: process.platform,
        arch: process.arch,
        hostDir,
        platformDir,
        files: new Set([npmRunner, hostGuest, canonicalRunner]),
        dirs: new Set([hostGuestAssets]),
        executables: new Set([npmRunner, canonicalRunner])
      });

      expect(
        daemonLaunchEnv([], {
          ...symlinkFs,
          daemonPath: linkDaemon,
          env: { PATH: "/usr/bin" }
        })
      ).toEqual({ PATH: "/usr/bin" });
    }

    // 2. Falls back to baseEnv.NODETOOL_DAEMON_PATH when options.daemonPath is omitted
    const linuxPlatformDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const linuxNpmRunner = `${linuxPlatformDir}/bin/nodetool-graph-runner`;
    const envFallbackFs = makeNativeRuntimeFs({
      platform: "linux",
      arch: "x64",
      hostDir,
      platformDir: linuxPlatformDir,
      files: new Set([linuxNpmRunner, hostGuest, "/opt/custom/nodetool-graph-runner"]),
      dirs: new Set([hostGuestAssets]),
      executables: new Set([linuxNpmRunner, "/opt/custom/nodetool-graph-runner"])
    });
    expect(
      daemonLaunchEnv([], {
        ...envFallbackFs,
        env: { PATH: "/usr/bin", NODETOOL_DAEMON_PATH: "/opt/custom/nodetool-daemon" }
      })
    ).toEqual({ PATH: "/usr/bin", NODETOOL_DAEMON_PATH: "/opt/custom/nodetool-daemon" });

    // 3. Mirrors C++ dev-build sibling runner candidates
    const devCases: Array<[string, string]> = [
      ["/repo/native/daemon/build-release/nodetool-daemon", "/repo/native/graph-runner/build/nodetool-graph-runner"],
      ["/repo/native/daemon/build-release/server/nodetool-daemon", "/repo/native/graph-runner/build/nodetool-graph-runner"],
      [
        "/repo/native/daemon/build-release/nodetool-daemon",
        "/repo/native/node-editor/build-release/graph-runner/nodetool-graph-runner"
      ]
    ];
    for (const [devDaemon, devRunner] of devCases) {
      const devFs = makeNativeRuntimeFs({
        platform: "linux",
        arch: "x64",
        hostDir,
        platformDir: linuxPlatformDir,
        files: new Set([linuxNpmRunner, hostGuest, devRunner]),
        dirs: new Set([hostGuestAssets]),
        executables: new Set([linuxNpmRunner, devRunner])
      });
      expect(
        daemonLaunchEnv([], {
          ...devFs,
          daemonPath: devDaemon,
          env: { PATH: "/usr/bin" }
        })
      ).toEqual({ PATH: "/usr/bin" });
    }

    // 4. Detects packaged Windows and Linux Electron resources/daemon/ layouts
    const linuxElectronFs = makeNativeRuntimeFs({
      platform: "linux",
      arch: "x64",
      hostDir,
      platformDir: linuxPlatformDir,
      files: new Set([linuxNpmRunner, hostGuest]),
      dirs: new Set([hostGuestAssets]),
      executables: new Set([linuxNpmRunner])
    });
    expect(
      daemonLaunchEnv([], {
        ...linuxElectronFs,
        daemonPath: "/opt/Nodetool/resources/daemon/nodetool-daemon",
        env: { PATH: "/usr/bin" }
      })
    ).toEqual({ PATH: "/usr/bin" });

    const winHostDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime";
    const winPlatformDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64";
    const winNpmRunner = `${winPlatformDir}\\bin\\nodetool-graph-runner.exe`;
    const winHostGuest = `${winHostDir}\\modules\\guest.bin`;
    const winHostGuestAssets = `${winHostDir}\\modules\\guest.assets`;
    const winElectronFs = makeNativeRuntimeFs({
      platform: "win32",
      arch: "x64",
      hostDir: winHostDir,
      platformDir: winPlatformDir,
      files: new Set([winNpmRunner, winHostGuest]),
      dirs: new Set([winHostGuestAssets]),
      executables: new Set([winNpmRunner])
    });
    expect(
      daemonLaunchEnv([], {
        ...winElectronFs,
        daemonPath: "C:\\Program Files\\Nodetool\\resources\\daemon\\nodetool-daemon.exe",
        env: { PATH: "C:\\Windows\\System32" }
      })
    ).toEqual({ PATH: "C:\\Windows\\System32" });
  });
});

describe("resolveDaemonService typed locator adapter", () => {
  it("validates companion assets, expectedVersion, and fail-closed overrides via @nodetool-ai/native-services/locator", () => {
    const pkgDir = "/nm/@nodetool-ai/daemon-darwin-arm64";
    const files = new Set<string>([
      `${pkgDir}/package.json`,
      `${pkgDir}/bin/nodetool-daemon`,
      `${pkgDir}/bin/nodetool-migrate`,
      `${pkgDir}/bin/modules/descriptors.json`,
      `${pkgDir}/bin/modules/migrate.bin`,
      "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
      "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-migrate",
      "/Applications/Nodetool.app/Contents/Resources/daemon/modules/descriptors.json",
      "/Applications/Nodetool.app/Contents/Resources/daemon/modules/migrate.bin"
    ]);
    let manifestText = JSON.stringify({
      name: "@nodetool-ai/daemon-darwin-arm64",
      version: "0.8.21"
    });
    const baseOpts = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/usr/local/bin/node",
      env: {},
      expectedVersion: "0.8.21",
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? pkgDir : null,
      isFile: (p: string) => files.has(p),
      isExecutable: (p: string) => files.has(p),
      readFile: (p: string) => {
        if (p === `${pkgDir}/package.json`) {
          return manifestText;
        }
        throw new Error(`ENOENT: ${p}`);
      }
    };

    expect(resolveDaemonService(undefined, baseOpts)).toMatchObject({
      status: "found",
      service: "nodetool-daemon",
      source: "npm-package",
      executable: `${pkgDir}/bin/nodetool-daemon`,
      version: "0.8.21",
      assets: {
        descriptors: `${pkgDir}/bin/modules/descriptors.json`,
        migrateBundle: `${pkgDir}/bin/modules/migrate.bin`,
        migrateBinary: `${pkgDir}/bin/nodetool-migrate`
      }
    });

    // Version mismatch returns invalid (never silently falls through to /Applications/Nodetool.app)
    manifestText = JSON.stringify({
      name: "@nodetool-ai/daemon-darwin-arm64",
      version: "0.8.20"
    });
    expect(resolveDaemonService(undefined, baseOpts)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });

    // Missing explicit override fails closed without falling through
    expect(resolveDaemonService("/missing/nodetool-daemon", baseOpts)).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });

    // Missing companion migrate.bin fails closed
    manifestText = JSON.stringify({
      name: "@nodetool-ai/daemon-darwin-arm64",
      version: "0.8.21"
    });
    files.delete(`${pkgDir}/bin/modules/migrate.bin`);
    expect(resolveDaemonService(undefined, baseOpts)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "missing_asset"
    });
  });

  it("OPUS-3: hasDaemonBinaryOrThrow returns true on found, false on unavailable or NODETOOL_DAEMON=0, and throws DaemonError on invalid", () => {
    const pkgDir = "/nm/@nodetool-ai/daemon-linux-x64";
    const files = new Set<string>([
      `${pkgDir}/package.json`,
      `${pkgDir}/bin/nodetool-daemon`,
      `${pkgDir}/bin/nodetool-migrate`,
      `${pkgDir}/bin/modules/descriptors.json`,
      `${pkgDir}/bin/modules/migrate.bin`
    ]);
    const manifestText = JSON.stringify({
      name: "@nodetool-ai/daemon-linux-x64",
      version: "0.8.21"
    });
    const baseOpts = {
      platform: "linux" as const,
      arch: "x64",
      execPath: "/nonexistent/node",
      env: {} as NodeJS.ProcessEnv,
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-linux-x64" ? pkgDir : null,
      isFile: (p: string) => files.has(p),
      isExecutable: (p: string) => files.has(p),
      readFile: (p: string) => {
        if (p === `${pkgDir}/package.json`) {
          return manifestText;
        }
        throw new Error(`ENOENT: ${p}`);
      }
    };

    // 1. Found -> true
    expect(hasDaemonBinaryOrThrow(undefined, baseOpts)).toBe(true);

    // 2. Unavailable (no installed binary, no override) -> false
    expect(
      hasDaemonBinaryOrThrow(undefined, {
        ...baseOpts,
        resolvePackageDir: () => null
      })
    ).toBe(false);

    // 3. Invalid explicit override -> throws DaemonError (fail closed)
    let explicitErr: unknown;
    try {
      hasDaemonBinaryOrThrow("/missing/nodetool-daemon", baseOpts);
    } catch (error) {
      explicitErr = error;
    }
    expect(explicitErr).toBeInstanceOf(DaemonError);
    expect(explicitErr).toMatchObject({
      code: ClientErrorCode.daemonNotFound,
      details: expect.objectContaining({
        subject: "invalid_daemon_installation",
        source: "explicit",
        reason: "invalid_override"
      })
    });

    // 4. Invalid NODETOOL_DAEMON_PATH env override -> throws DaemonError
    expect(() =>
      hasDaemonBinaryOrThrow(undefined, {
        ...baseOpts,
        env: { NODETOOL_DAEMON_PATH: "./relative-daemon" }
      })
    ).toThrow(DaemonError);

    // 5. Incomplete npm package (missing companion asset) -> throws DaemonError
    files.delete(`${pkgDir}/bin/modules/migrate.bin`);
    expect(() => hasDaemonBinaryOrThrow(undefined, baseOpts)).toThrow(DaemonError);

    // 6. NODETOOL_DAEMON=0 bypasses discovery and returns false WITHOUT throwing even on invalid overrides
    expect(
      hasDaemonBinaryOrThrow("/missing/nodetool-daemon", {
        ...baseOpts,
        env: {
          NODETOOL_DAEMON: "0",
          NODETOOL_DAEMON_PATH: "./broken-daemon"
        }
      })
    ).toBe(false);

    // Windows case-insensitive NODETOOL_DAEMON=0 also bypasses discovery without throwing
    expect(
      hasDaemonBinaryOrThrow("C:\\missing\\nodetool-daemon.exe", {
        ...baseOpts,
        platform: "win32",
        env: {
          nodetool_daemon: "0",
          NODETOOL_DAEMON_PATH: "relative.exe"
        }
      })
    ).toBe(false);

    // Direct daemonResolutionError formatting for unavailable status
    const unavailableErr = daemonResolutionError({
      status: "unavailable",
      service: "nodetool-daemon",
      reason: "not_installed",
      detail: "not installed"
    });
    expect(unavailableErr).toBeInstanceOf(DaemonError);
    expect(unavailableErr).toMatchObject({
      code: ClientErrorCode.daemonNotFound,
      details: {
        subject: "daemon_unavailable",
        service: "nodetool-daemon",
        reason: "not_installed"
      }
    });
  });

  it("discovers source-checkout build-release/server/nodetool-daemon (and win32 .exe) via resolveDaemonService and hasDaemonBinaryOrThrow", () => {
    const repoRoot = "/workspace/nodetool";
    const moduleDir = `${repoRoot}/packages/daemon-client/dist`;
    const releaseBin = `${repoRoot}/native/daemon/build-release/server/nodetool-daemon`;
    const manifestJson = JSON.stringify({
      name: "nodetool",
      workspaces: ["packages/native-services", "packages/daemon-client"]
    });
    const files = new Set<string>([
      `${repoRoot}/package.json`,
      releaseBin,
      `${repoRoot}/native/daemon/build-release/server/nodetool-migrate`,
      `${repoRoot}/native/daemon/build-release/server/modules/descriptors.json`,
      `${repoRoot}/native/daemon/build-release/server/modules/migrate.bin`
    ]);
    const dirs = new Set<string>([`${repoRoot}/native/daemon`]);

    const opts = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/nonexistent/node",
      env: {},
      home: "",
      moduleDir,
      resolvePackageDir: () => null,
      isFile: (p: string) => files.has(p),
      isDirectory: (p: string) => dirs.has(p),
      isExecutable: (p: string) => files.has(p),
      readFile: (p: string) => (p === `${repoRoot}/package.json` ? manifestJson : "{}")
    };

    expect(resolveDaemonService(undefined, opts)).toMatchObject({
      status: "found",
      source: "dev-build",
      executable: releaseBin
    });
    expect(hasDaemonBinaryOrThrow(undefined, opts)).toBe(true);

    // Windows .exe equivalent
    const winRoot = "C:\\workspace\\nodetool";
    const winReleaseBin = `${winRoot}\\native\\daemon\\build-release\\server\\nodetool-daemon.exe`;
    const winFiles = new Set<string>([
      `${winRoot}\\package.json`,
      winReleaseBin,
      `${winRoot}\\native\\daemon\\build-release\\server\\nodetool-migrate.exe`,
      `${winRoot}\\native\\daemon\\build-release\\server\\modules\\descriptors.json`,
      `${winRoot}\\native\\daemon\\build-release\\server\\modules\\migrate.bin`
    ]);
    const winDirs = new Set<string>([`${winRoot}\\native\\daemon`]);
    const winOpts = {
      platform: "win32" as const,
      arch: "x64",
      execPath: "C:\\nonexistent\\node.exe",
      env: {},
      home: "",
      moduleDir: `${winRoot}\\packages\\daemon-client\\dist`,
      resolvePackageDir: () => null,
      isFile: (p: string) => winFiles.has(p),
      isDirectory: (p: string) => winDirs.has(p),
      isExecutable: (p: string) => winFiles.has(p),
      readFile: (p: string) => (p === `${winRoot}\\package.json` ? manifestJson : "{}")
    };
    expect(resolveDaemonService(undefined, winOpts)).toMatchObject({
      status: "found",
      source: "dev-build",
      executable: winReleaseBin
    });
    expect(hasDaemonBinaryOrThrow(undefined, winOpts)).toBe(true);
  });
});

describe("unified production cold-start daemon environment contract (D3 / F16 / ASTRA-10 / ASTRA2-18)", () => {
  it("preserves SECRETS_MASTER_KEY, NODETOOL_DISABLE_TRIGGERS, absolute runtime overrides, and OS/user/locale vars while stripping NODETOOL_SIDECAR_*, provider keys, relative overrides, and gated dev/loader vars", () => {
    const parentEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/Users/alice",
      USER: "alice",
      TMPDIR: "/tmp",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      XDG_RUNTIME_DIR: "/run/user/1000",
      XDG_DATA_HOME: "/home/alice/.local/share",
      SECRETS_MASTER_KEY: "master-key-must-be-preserved",
      NODETOOL_DISABLE_TRIGGERS: "1",
      PROJECTS_DIR: "/Users/alice/Projects",
      VECTORSTORE_DB_PATH: "/Users/alice/.local/share/nodetool/vectorstore.db",
      NODETOOL_WORKSPACES_DIR: "/Users/alice/Workspaces",
      NODETOOL_SCHEDULER_PATH: "/opt/nodetool/nodetool-scheduler",
      NODETOOL_GRAPH_RUNNER_PATH: "/opt/nodetool/nodetool-graph-runner",
      NODETOOL_GUEST_BUNDLE: "/opt/nodetool/guest.bin",
      NODETOOL_NODE: "/usr/local/bin/node",
      NT_SIDECAR_SCRIPT: "/opt/nodetool/sidecar.mjs",
      // Gated dev/loader/sanitizer/test vars MUST be stripped in default production mode
      LD_LIBRARY_PATH: "/tmp/evil-libs",
      DYLD_LIBRARY_PATH: "/tmp/evil-dylibs",
      DYLD_FALLBACK_LIBRARY_PATH: "/tmp/evil-fallback",
      ASAN_OPTIONS: "detect_leaks=0",
      UBSAN_OPTIONS: "print_stacktrace=1",
      LSAN_OPTIONS: "exitcode=0",
      TSAN_OPTIONS: "halt_on_error=0",
      NODETOOL_DAEMON_TEST_KEY_STORE: "none",
      NODETOOL_DAEMON_CRASH_RECOVERY_MARKER: "/tmp/marker",
      // Sidecar credentials must NEVER enter the daemon or scheduler
      NODETOOL_SIDECAR_TOKEN: "sidecar-bearer-token-secret",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234",
      NODETOOL_SIDECAR_FAL_ORIGIN: "http://127.0.0.1:41235",
      NODETOOL_SIDECAR_EXTRA_SECRET: "extra-sidecar-secret",
      nodetool_sidecar_lower: "lower-sidecar-secret",
      // Unrelated provider/host secrets must also be stripped
      OPENAI_API_KEY: "sk-openai-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      CUSTOM_UNRELATED_VAR: "drop-me"
    };

    const filtered = daemonLaunchEnv([], {
      platform: "darwin",
      arch: "arm64",
      env: parentEnv,
      exists: () => false,
      resolvePackageDir: () => null
    });

    expect(filtered).toEqual({
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/Users/alice",
      USER: "alice",
      TMPDIR: "/tmp",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      XDG_RUNTIME_DIR: "/run/user/1000",
      XDG_DATA_HOME: "/home/alice/.local/share",
      SECRETS_MASTER_KEY: "master-key-must-be-preserved",
      NODETOOL_DISABLE_TRIGGERS: "1",
      PROJECTS_DIR: "/Users/alice/Projects",
      VECTORSTORE_DB_PATH: "/Users/alice/.local/share/nodetool/vectorstore.db",
      NODETOOL_WORKSPACES_DIR: "/Users/alice/Workspaces",
      NODETOOL_SCHEDULER_PATH: "/opt/nodetool/nodetool-scheduler",
      NODETOOL_GRAPH_RUNNER_PATH: "/opt/nodetool/nodetool-graph-runner",
      NODETOOL_GUEST_BUNDLE: "/opt/nodetool/guest.bin",
      NODETOOL_NODE: "/usr/local/bin/node",
      NT_SIDECAR_SCRIPT: "/opt/nodetool/sidecar.mjs"
    });
    expect(filtered.LD_LIBRARY_PATH).toBeUndefined();
    expect(filtered.DYLD_LIBRARY_PATH).toBeUndefined();
    expect(filtered.DYLD_FALLBACK_LIBRARY_PATH).toBeUndefined();
    expect(filtered.ASAN_OPTIONS).toBeUndefined();
    expect(filtered.UBSAN_OPTIONS).toBeUndefined();
    expect(filtered.LSAN_OPTIONS).toBeUndefined();
    expect(filtered.TSAN_OPTIONS).toBeUndefined();
    expect(filtered.NODETOOL_DAEMON_TEST_KEY_STORE).toBeUndefined();
    expect(filtered.NODETOOL_DAEMON_CRASH_RECOVERY_MARKER).toBeUndefined();

    // Explicit dev opt-in (option or NODETOOL_DAEMON_ALLOW_DEV_ENV=1) unlocks gated dev vars
    // while still stripping sidecar credentials and unrelated provider keys.
    const devFiltered = daemonLaunchEnv([], {
      platform: "darwin",
      arch: "arm64",
      env: parentEnv,
      allowDevLoaderEnv: true,
      exists: () => false,
      resolvePackageDir: () => null
    });
    expect(devFiltered.LD_LIBRARY_PATH).toBe("/tmp/evil-libs");
    expect(devFiltered.DYLD_LIBRARY_PATH).toBe("/tmp/evil-dylibs");
    expect(devFiltered.DYLD_FALLBACK_LIBRARY_PATH).toBe("/tmp/evil-fallback");
    expect(devFiltered.ASAN_OPTIONS).toBe("detect_leaks=0");
    expect(devFiltered.UBSAN_OPTIONS).toBe("print_stacktrace=1");
    expect(devFiltered.LSAN_OPTIONS).toBe("exitcode=0");
    expect(devFiltered.TSAN_OPTIONS).toBe("halt_on_error=0");
    expect(devFiltered.NODETOOL_DAEMON_TEST_KEY_STORE).toBe("none");
    expect(devFiltered.NODETOOL_DAEMON_CRASH_RECOVERY_MARKER).toBe("/tmp/marker");
    expect(devFiltered.NODETOOL_SIDECAR_TOKEN).toBeUndefined();
    expect(devFiltered.OPENAI_API_KEY).toBeUndefined();
  });

  it("drops relative, bare, and whitespace-padded runtime path overrides in both production and dev modes", () => {
    const badOverrides: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      NODETOOL_SCHEDULER_PATH: "./relative-scheduler",
      NODETOOL_GRAPH_RUNNER_PATH: "nodetool-graph-runner",
      NODETOOL_GUEST_BUNDLE: "modules/guest.bin",
      NODETOOL_DAEMON_PATH: "../daemon",
      NODETOOL_NODE: "node",
      NT_SIDECAR_SCRIPT: "./sidecar.mjs",
      NODETOOL_FFMPEG_PATH: " /usr/local/bin/ffmpeg",
      NT_BUNDLED_BACKEND_DIR: "/opt/backend "
    };
    const prod = filterDaemonColdStartEnv(badOverrides, "linux");
    const dev = filterDaemonColdStartEnv(
      { ...badOverrides, [DAEMON_ALLOW_DEV_ENV_VAR]: "1" },
      "linux"
    );
    expect(prod).toEqual({ PATH: "/usr/bin" });
    expect(dev).toEqual({ PATH: "/usr/bin" });
  });

  it("matches Windows allowlist case-insensitively while still stripping mixed-case NODETOOL_SIDECAR_* and gating dev vars", () => {
    const filtered = filterDaemonColdStartEnv(
      {
        Path: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        LocalAppData: "C:\\Users\\alice\\AppData\\Local",
        secrets_master_key: "win-master-key",
        NODETOOL_SCHEDULER_PATH: ".\\rel.exe",
        NODETOOL_FFMPEG_PATH: " C:\\Opt\\ffmpeg.exe",
        LD_LIBRARY_PATH: "C:\\dev\\libs",
        ASAN_OPTIONS: "detect_leaks=0",
        Nodetool_Sidecar_Token: "secret",
        NODETOOL_SIDECAR_CUSTOM: "secret2",
        OPENAI_API_KEY: "sk-win"
      },
      "win32"
    );
    expect(filtered).toEqual({
      Path: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      LocalAppData: "C:\\Users\\alice\\AppData\\Local",
      secrets_master_key: "win-master-key"
    });
    expect(isAllowedDaemonColdStartEnvVar("NODETOOL_SIDECAR_ANY", "win32")).toBe(false);
    expect(isAllowedDaemonColdStartEnvVar("nodetool_sidecar_any", "linux")).toBe(false);
    expect(isAllowedDaemonColdStartEnvVar("LD_LIBRARY_PATH", "linux")).toBe(false);
    expect(isAllowedDaemonColdStartEnvVar("LD_LIBRARY_PATH", "linux", { allowDevLoaderEnv: true })).toBe(true);
    expect(isAllowedDaemonColdStartEnvVar("ASAN_OPTIONS", "win32")).toBe(false);
    expect(isAllowedDaemonColdStartEnvVar("ASAN_OPTIONS", "win32", { allowDevLoaderEnv: true })).toBe(true);
    expect(isAllowedDaemonColdStartEnvVar("SECRETS_MASTER_KEY", "linux")).toBe(true);
    expect(isAllowedDaemonColdStartEnvVar("ELECTRON_RUN_AS_NODE", "linux")).toBe(true);
    expect(isAllowedDaemonColdStartEnvVar("ELECTRON_RUN_AS_NODE", "win32")).toBe(true);
    expect(
      filterDaemonColdStartEnv({ PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" }, "linux")
    ).toEqual({ PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" });
    expect(
      filterDaemonColdStartEnv({ Path: "C:\\Windows\\System32", electron_run_as_node: "1" }, "win32")
    ).toEqual({ Path: "C:\\Windows\\System32", electron_run_as_node: "1" });
  });

  it.skipIf(process.platform === "win32")(
    "spawns POSIX daemon with SECRETS_MASTER_KEY preserved and NODETOOL_SIDECAR_*, provider keys, relative overrides, and gated dev vars stripped",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "daemon-cold-env-posix-"));
      tempDirs.push(dir);
      const fakeDaemon = join(dir, "fake-daemon");
      const script = [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        'const payload = JSON.stringify({',
        '  result: "serving",',
        '  masterKey: process.env.SECRETS_MASTER_KEY ?? null,',
        '  home: process.env.HOME ?? null,',
        '  scheduler: process.env.NODETOOL_SCHEDULER_PATH ?? null,',
        '  ffmpeg: process.env.NODETOOL_FFMPEG_PATH ?? null,',
        '  ldLibraryPath: process.env.LD_LIBRARY_PATH ?? null,',
        '  asanOptions: process.env.ASAN_OPTIONS ?? null,',
        '  testKeyStore: process.env.NODETOOL_DAEMON_TEST_KEY_STORE ?? null,',
        '  sidecarToken: process.env.NODETOOL_SIDECAR_TOKEN ?? null,',
        '  sidecarUrl: process.env.NODETOOL_SIDECAR_URL ?? null,',
        '  sidecarExtra: process.env.NODETOOL_SIDECAR_EXTRA ?? null,',
        '  openaiKey: process.env.OPENAI_API_KEY ?? null',
        '});',
        'fs.writeSync(3, payload + "\\n");'
      ].join("\n");
      await writeFile(fakeDaemon, script, { encoding: "utf8", mode: 0o755 });
      await chmod(fakeDaemon, 0o755);

      const baseEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: "/tmp/test-home",
        SECRETS_MASTER_KEY: "preserved-posix-master-key",
        NODETOOL_SCHEDULER_PATH: "./relative-scheduler",
        NODETOOL_FFMPEG_PATH: " /opt/nodetool/ffmpeg",
        LD_LIBRARY_PATH: "/tmp/dev-libs",
        ASAN_OPTIONS: "detect_leaks=0",
        NODETOOL_DAEMON_TEST_KEY_STORE: "none",
        NODETOOL_SIDECAR_TOKEN: "stripped-token",
        NODETOOL_SIDECAR_URL: "http://127.0.0.1:9999",
        NODETOOL_SIDECAR_EXTRA: "stripped-extra",
        OPENAI_API_KEY: "stripped-openai"
      };

      const prodRes = await launchDaemon(
        fakeDaemon,
        join(dir, "nodetool.sqlite3"),
        [],
        performance.now() + 5_000,
        undefined,
        {
          env: baseEnv,
          exists: (p) => p === fakeDaemon,
          resolvePackageDir: () => null
        }
      );

      expect(prodRes).toEqual({
        result: "serving",
        masterKey: "preserved-posix-master-key",
        home: "/tmp/test-home",
        scheduler: null,
        ffmpeg: null,
        ldLibraryPath: null,
        asanOptions: null,
        testKeyStore: null,
        sidecarToken: null,
        sidecarUrl: null,
        sidecarExtra: null,
        openaiKey: null
      });

      const devRes = await launchDaemon(
        fakeDaemon,
        join(dir, "nodetool.sqlite3"),
        [],
        performance.now() + 5_000,
        undefined,
        {
          env: baseEnv,
          allowDevLoaderEnv: true,
          exists: (p) => p === fakeDaemon,
          resolvePackageDir: () => null
        }
      );

      expect(devRes).toEqual({
        result: "serving",
        masterKey: "preserved-posix-master-key",
        home: "/tmp/test-home",
        scheduler: null,
        ffmpeg: null,
        ldLibraryPath: "/tmp/dev-libs",
        asanOptions: "detect_leaks=0",
        testKeyStore: "none",
        sidecarToken: null,
        sidecarUrl: null,
        sidecarExtra: null,
        openaiKey: null
      });
    }
  );
});

describe("Windows job breakaway and WMI fallback parity (OP-ARCH-14 / ASTRA2-3 / ASTRA2-18)", () => {
  it("matches the exact 12-variable WMI allowlist in launch_win.cpp and rejects relative and whitespace-padded runtime overrides", () => {
    expect([...WINDOWS_WMI_DAEMON_ENV_ALLOWLIST]).toEqual([
      "PATH",
      "SYSTEMROOT",
      "TEMP",
      "TMP",
      "SECRETS_MASTER_KEY",
      "PROJECTS_DIR",
      "VECTORSTORE_DB_PATH",
      "NODETOOL_DISABLE_TRIGGERS",
      "NODETOOL_WORKSPACES_DIR",
      "NODETOOL_SCHEDULER_PATH",
      "NODETOOL_GRAPH_RUNNER_PATH",
      "NODETOOL_GUEST_BUNDLE"
    ]);
    expect(WINDOWS_WMI_DAEMON_ENV_ALLOWLIST).toHaveLength(12);

    const wmi = buildWindowsWmiDaemonEnv({
      Path: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      TMP: "C:\\Tmp",
      SECRETS_MASTER_KEY: "wmi-master-key",
      PROJECTS_DIR: "C:\\Projects",
      VECTORSTORE_DB_PATH: "C:\\Data\\vectorstore.db",
      NODETOOL_DISABLE_TRIGGERS: "0",
      NODETOOL_WORKSPACES_DIR: "C:\\Workspaces",
      NODETOOL_SCHEDULER_PATH: "C:\\Bin\\nodetool-scheduler.exe",
      NODETOOL_GRAPH_RUNNER_PATH: "C:\\Bin\\nodetool-graph-runner.exe",
      NODETOOL_GUEST_BUNDLE: "C:\\Bin\\guest.bin",
      // Non-allowlisted and sidecar variables must never enter WMI env
      APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      NODETOOL_SIDECAR_TOKEN: "secret-token",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:4000",
      OPENAI_API_KEY: "sk-secret"
    });

    expect(wmi).toEqual([
      "PATH=C:\\Windows\\System32",
      "SYSTEMROOT=C:\\Windows",
      "TEMP=C:\\Temp",
      "TMP=C:\\Tmp",
      "SECRETS_MASTER_KEY=wmi-master-key",
      "PROJECTS_DIR=C:\\Projects",
      "VECTORSTORE_DB_PATH=C:\\Data\\vectorstore.db",
      "NODETOOL_DISABLE_TRIGGERS=0",
      "NODETOOL_WORKSPACES_DIR=C:\\Workspaces",
      "NODETOOL_SCHEDULER_PATH=C:\\Bin\\nodetool-scheduler.exe",
      "NODETOOL_GRAPH_RUNNER_PATH=C:\\Bin\\nodetool-graph-runner.exe",
      "NODETOOL_GUEST_BUNDLE=C:\\Bin\\guest.bin"
    ]);

    // Relative and whitespace-padded runtime overrides are dropped on WMI env builder calls (ASTRA2-18)
    const wmiDroppedInvalid = buildWindowsWmiDaemonEnv({
      PATH: "C:\\Windows\\System32",
      NODETOOL_SCHEDULER_PATH: " C:\\Bin\\nodetool-scheduler.exe",
      NODETOOL_GRAPH_RUNNER_PATH: "C:\\Bin\\nodetool-graph-runner.exe ",
      NODETOOL_GUEST_BUNDLE: "\\\\server\\share\\guest.bin"
    });
    expect(wmiDroppedInvalid).toEqual([
      "PATH=C:\\Windows\\System32",
      "NODETOOL_GUEST_BUNDLE=\\\\server\\share\\guest.bin"
    ]);
  });

  it("quotes Windows command-line arguments identically to transport_win.cpp quoteArgument", () => {
    expect(quoteWindowsArgument("C:\\nodetool\\daemon.exe")).toBe("C:\\nodetool\\daemon.exe");
    expect(quoteWindowsArgument("C:\\Program Files\\NodeTool\\nodetool-daemon.exe")).toBe(
      '"C:\\Program Files\\NodeTool\\nodetool-daemon.exe"'
    );
    expect(quoteWindowsArgument('a"b')).toBe('"a\\"b"');
    expect(quoteWindowsArgument("dir with space\\")).toBe('"dir with space\\\\"');
    expect(quoteWindowsArgument('x\\"y')).toBe('"x\\\\\\"y"');
    expect(quoteWindowsArgument("")).toBe('""');
  });

  it("embeds CREATE_BREAKAWAY_FROM_JOB flags, ERROR_ACCESS_DENIED (5) WMI fallback, and console-safe stdin/stdout protocol", () => {
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("DETACHED_PROCESS = 0x00000008");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("CREATE_NEW_PROCESS_GROUP = 0x00000200");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("CREATE_UNICODE_ENVIRONMENT = 0x00000400");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("CREATE_BREAKAWAY_FROM_JOB = 0x01000000");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("if ($winErr -ne 5)");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("Win32_ProcessStartup");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("$startup.ShowWindow = 0");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("$startup.EnvironmentVariables = $wmiEnv");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("Win32_Process");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("sb.Append('\\0')");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("[Console]::OpenStandardInput()");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).toContain("[Console]::OpenStandardOutput()");
    expect(WINDOWS_BREAKAWAY_LAUNCH_PS).not.toContain("\0");
  });

  function makeFakeHelper(stdoutJson: string, stderrText = ""): {
    helper: WindowsLaunchHelperProcess;
    getStdin: () => string;
    killSpy: ReturnType<typeof vi.fn>;
  } {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let stdinData = "";
    stdin.on("data", (chunk: Buffer | string) => {
      stdinData += chunk.toString();
    });
    const killSpy = vi.fn();
    stdin.once("finish", () => {
      if (stderrText) {
        stderr.write(stderrText);
      }
      if (stdoutJson) {
        stdout.write(stdoutJson);
      }
      stdout.end();
      stderr.end();
      emitter.emit("close", 0);
    });
    const helper: WindowsLaunchHelperProcess = {
      stdin,
      stdout,
      stderr,
      kill: () => {
        killSpy();
        return true;
      },
      once: ((event: string, listener: (...args: unknown[]) => void) => {
        emitter.once(event, listener);
        return helper;
      }) as WindowsLaunchHelperProcess["once"],
      removeListener: ((event: string, listener: (...args: unknown[]) => void) => {
        emitter.removeListener(event, listener);
        return helper;
      }) as WindowsLaunchHelperProcess["removeListener"]
    };
    return { helper, getStdin: () => stdinData, killSpy };
  }

  it("executeWindowsBreakawayLaunch passes JSON payload over stdin (keeping secrets out of helper env/argv) and parses breakaway & WMI responses", async () => {
    const req: WindowsDaemonLaunchRequest = {
      binary: "C:\\Program Files\\NodeTool\\nodetool-daemon.exe",
      commandLine:
        '"C:\\Program Files\\NodeTool\\nodetool-daemon.exe" serve --database C:\\data\\nodetool.sqlite3 --status deadbeef',
      env: {
        PATH: "C:\\Windows\\System32",
        SYSTEMROOT: "C:\\Windows",
        SECRETS_MASTER_KEY: "top-secret-master-key"
      },
      wmiEnv: [
        "PATH=C:\\Windows\\System32",
        "SYSTEMROOT=C:\\Windows",
        "SECRETS_MASTER_KEY=top-secret-master-key"
      ]
    };

    // 1. Direct CREATE_BREAKAWAY_FROM_JOB success
    let seenCommand = "";
    let seenArgs: readonly string[] = [];
    let seenHelperEnv: NodeJS.ProcessEnv = {};
    const directMock = makeFakeHelper('{"ok":true,"method":"breakaway","pid":4242}\n');
    const directResult = await executeWindowsBreakawayLaunch(req, {
      baseEnv: {
        SystemRoot: "D:\\Windows",
        PATH: "D:\\Windows\\System32",
        SECRETS_MASTER_KEY: "top-secret-master-key",
        NODETOOL_SIDECAR_TOKEN: "must-not-reach-helper",
        PSModulePath: "C:\\Injected"
      },
      spawnHelper: (cmd, args, env) => {
        seenCommand = cmd;
        seenArgs = args;
        seenHelperEnv = env;
        return directMock.helper;
      }
    });
    expect(directResult).toEqual({ ok: true, method: "breakaway", pid: 4242 });
    expect(seenCommand).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(seenArgs.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const decodedScript = Buffer.from(seenArgs[3] ?? "", "base64").toString("utf16le");
    expect(decodedScript).toBe(WINDOWS_BREAKAWAY_LAUNCH_PS);
    expect(decodedScript).not.toContain("top-secret-master-key");
    expect(seenArgs.join(" ")).not.toContain("top-secret-master-key");
    expect(seenHelperEnv.PSModulePath).toBe("");
    expect(seenHelperEnv.SECRETS_MASTER_KEY).toBeUndefined();
    expect(seenHelperEnv.NODETOOL_SIDECAR_TOKEN).toBeUndefined();
    const sentPayload = JSON.parse(directMock.getStdin()) as {
      binary: string;
      commandLine: string;
      envEntries: string[];
      wmiEnv: string[];
    };
    expect(sentPayload.binary).toBe(req.binary);
    expect(sentPayload.commandLine).toBe(req.commandLine);
    expect(sentPayload.envEntries).toContain("SECRETS_MASTER_KEY=top-secret-master-key");
    expect(sentPayload.wmiEnv).toEqual(req.wmiEnv);

    // 2. WMI fallback success after ERROR_ACCESS_DENIED
    const wmiMock = makeFakeHelper('{"ok":true,"method":"wmi","pid":8888}\n');
    const wmiResult = await executeWindowsBreakawayLaunch(req, {
      spawnHelper: () => wmiMock.helper
    });
    expect(wmiResult).toEqual({ ok: true, method: "wmi", pid: 8888 });
  });

  it("launchDaemon() on win32 exercises direct breakaway and WMI fallback paths using passed env (never ambient process.env) with validated trigger unit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "daemon-win-launch-"));
    tempDirs.push(dir);
    const statusPipePrefix = join(dir, "st-");

    const prevAmbientKey = process.env.SECRETS_MASTER_KEY;
    vi.stubEnv("SECRETS_MASTER_KEY", "ambient-process-env-key-must-never-leak");
    try {
      const daemonExe = "C:\\Program Files\\NodeTool\\nodetool-daemon.exe";
      const runnerExe = "C:\\App\\nodetool-graph-runner.exe";
      const guestFile = "C:\\App\\guest.bin";
      const guestAssetsDir = "C:\\App\\guest.assets";
      const files = new Set([daemonExe, runnerExe, guestFile]);
      const dirs = new Set([guestAssetsDir]);
      const executables = new Set([daemonExe, runnerExe]);

      const baseEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze({
        PATH: "C:\\Windows\\System32",
        SYSTEMROOT: "C:\\Windows",
        TEMP: "C:\\Temp",
        TMP: "C:\\Tmp",
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        SECRETS_MASTER_KEY: "win-daemon-master-key",
        PROJECTS_DIR: "C:\\Users\\alice\\Projects",
        VECTORSTORE_DB_PATH: "C:\\Users\\alice\\Data\\vectorstore.db",
        NODETOOL_WORKSPACES_DIR: "C:\\Users\\alice\\Workspaces",
        NODETOOL_SCHEDULER_PATH: "C:\\App\\nodetool-scheduler.exe",
        NODETOOL_GRAPH_RUNNER_PATH: runnerExe,
        NODETOOL_GUEST_BUNDLE: guestFile,
        ASAN_OPTIONS: "detect_leaks=0",
        NODETOOL_SIDECAR_TOKEN: "sidecar-secret-token",
        NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234",
        NODETOOL_SIDECAR_EXTRA: "sidecar-extra",
        OPENAI_API_KEY: "sk-must-be-stripped"
      });

      const runCase = async (method: "breakaway" | "wmi") => {
        let capturedRequest: WindowsDaemonLaunchRequest | null = null;
        const result = await launchDaemon(
          daemonExe,
          "C:\\Users\\alice\\Data\\nodetool.sqlite3",
          ["--idle-timeout-ms", "5000"],
          performance.now() + 5_000,
          undefined,
          {
            platform: "win32",
            arch: "x64",
            env: baseEnv,
            exists: (p) => files.has(p) || dirs.has(p),
            isFile: (p) => files.has(p),
            isDirectory: (p) => dirs.has(p),
            isExecutable: (p) => executables.has(p),
            resolvePackageDir: () => null,
            statusPipePrefix,
            isProcessGone: () => false,
            launchWindows: async (request) => {
              capturedRequest = request;
              const match = /--status ([0-9a-f]{32})/.exec(request.commandLine);
              expect(match).not.toBeNull();
              const token = match![1];
              const sock = createConnection({ path: `${statusPipePrefix}${token}` });
              sock.once("connect", () => {
                sock.end(`${JSON.stringify({ result: "serving", method })}\n`);
              });
              return { ok: true, method, pid: method === "breakaway" ? 5001 : 5002 };
            }
          }
        );
        return { result, capturedRequest: capturedRequest! };
      };

      // Direct CREATE_BREAKAWAY_FROM_JOB path
      const direct = await runCase("breakaway");
      expect(direct.result).toEqual({ result: "serving", method: "breakaway" });
      expect(direct.capturedRequest.commandLine).toContain(
        '"C:\\Program Files\\NodeTool\\nodetool-daemon.exe" serve --database C:\\Users\\alice\\Data\\nodetool.sqlite3 --status '
      );
      expect(direct.capturedRequest.env.SECRETS_MASTER_KEY).toBe("win-daemon-master-key");
      expect(direct.capturedRequest.env.LOCALAPPDATA).toBe("C:\\Users\\alice\\AppData\\Local");
      expect(direct.capturedRequest.env.ASAN_OPTIONS).toBeUndefined();
      expect(direct.capturedRequest.env.NODETOOL_SIDECAR_TOKEN).toBeUndefined();
      expect(direct.capturedRequest.env.NODETOOL_SIDECAR_URL).toBeUndefined();
      expect(direct.capturedRequest.env.NODETOOL_SIDECAR_EXTRA).toBeUndefined();
      expect(direct.capturedRequest.env.OPENAI_API_KEY).toBeUndefined();

      // WMI fallback path: receives exact 12-var allowlist (excluding LOCALAPPDATA and all sidecar/provider/dev vars)
      const wmi = await runCase("wmi");
      expect(wmi.result).toEqual({ result: "serving", method: "wmi" });
      expect(wmi.capturedRequest.wmiEnv).toEqual([
        "PATH=C:\\Windows\\System32",
        "SYSTEMROOT=C:\\Windows",
        "TEMP=C:\\Temp",
        "TMP=C:\\Tmp",
        "SECRETS_MASTER_KEY=win-daemon-master-key",
        "PROJECTS_DIR=C:\\Users\\alice\\Projects",
        "VECTORSTORE_DB_PATH=C:\\Users\\alice\\Data\\vectorstore.db",
        "NODETOOL_WORKSPACES_DIR=C:\\Users\\alice\\Workspaces",
        "NODETOOL_SCHEDULER_PATH=C:\\App\\nodetool-scheduler.exe",
        "NODETOOL_GRAPH_RUNNER_PATH=C:\\App\\nodetool-graph-runner.exe",
        "NODETOOL_GUEST_BUNDLE=C:\\App\\guest.bin"
      ]);

      // Missing executable error (ERROR_FILE_NOT_FOUND = 2) maps to daemon_not_found
      await expect(
        launchDaemon(
          daemonExe,
          "C:\\Users\\alice\\Data\\nodetool.sqlite3",
          [],
          performance.now() + 5_000,
          undefined,
          {
            platform: "win32",
            arch: "x64",
            env: baseEnv,
            exists: () => true,
            resolvePackageDir: () => null,
            statusPipePrefix,
            launchWindows: async () => ({
              ok: false,
              method: "breakaway",
              errorCode: 2,
              message: "CreateProcessW failed with Win32 error 2"
            })
          }
        )
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof DaemonError && err.code === ClientErrorCode.daemonNotFound
      );

      // WMI failure maps to start_failed
      await expect(
        launchDaemon(
          daemonExe,
          "C:\\Users\\alice\\Data\\nodetool.sqlite3",
          [],
          performance.now() + 5_000,
          undefined,
          {
            platform: "win32",
            arch: "x64",
            env: baseEnv,
            exists: () => true,
            resolvePackageDir: () => null,
            statusPipePrefix,
            launchWindows: async () => ({
              ok: false,
              method: "wmi",
              errorCode: 2,
              message: "Win32_Process.Create returned 2"
            })
          }
        )
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof DaemonError && err.code === ClientErrorCode.startFailed
      );
    } finally {
      vi.unstubAllEnvs();
      if (prevAmbientKey !== undefined) {
        process.env.SECRETS_MASTER_KEY = prevAmbientKey;
      }
    }
  });
});

describe.runIf(process.platform === "win32")(
  "F20/ASTRA-13: real Windows PowerShell CreateProcessW breakaway and WMI kill-on-close Job Object integration",
  () => {
    const WINDOWS_PROBE_CSHARP = String.raw`
using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;

public static class NodetoolWinProbe {
  static string EscapeJson(string s) {
    if (s == null) return "null";
    var sb = new StringBuilder(s.Length + 8);
    sb.Append('"');
    foreach (char c in s) {
      if (c == '\\') sb.Append("\\\\");
      else if (c == '"') sb.Append("\\\"");
      else if (c == '\b') sb.Append("\\b");
      else if (c == '\f') sb.Append("\\f");
      else if (c == '\n') sb.Append("\\n");
      else if (c == '\r') sb.Append("\\r");
      else if (c == '\t') sb.Append("\\t");
      else if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c);
      else sb.Append(c);
    }
    sb.Append('"');
    return sb.ToString();
  }

  public static int Main(string[] args) {
    string statusToken = null;
    string envOut = null;
    string stopFile = null;
    int stayAliveMs = 0;
    for (int i = 0; i + 1 < args.Length; i++) {
      if (args[i] == "--status") statusToken = args[i + 1];
      else if (args[i] == "--env-out") envOut = args[i + 1];
      else if (args[i] == "--stop-file") stopFile = args[i + 1];
      else if (args[i] == "--stay-alive-ms") int.TryParse(args[i + 1], out stayAliveMs);
    }
    int pid = Process.GetCurrentProcess().Id;
    if (!string.IsNullOrEmpty(envOut)) {
      var sb = new StringBuilder();
      sb.Append("{\"pid\":").Append(pid).Append(",\"args\":[");
      for (int i = 0; i < args.Length; i++) {
        if (i > 0) sb.Append(',');
        sb.Append(EscapeJson(args[i]));
      }
      sb.Append("],\"env\":{");
      bool first = true;
      foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables()) {
        string k = Convert.ToString(entry.Key);
        string v = Convert.ToString(entry.Value);
        if (string.IsNullOrEmpty(k)) continue;
        if (!first) sb.Append(',');
        first = false;
        sb.Append(EscapeJson(k.ToUpperInvariant())).Append(':').Append(EscapeJson(v));
      }
      sb.Append("}}");
      File.WriteAllText(envOut, sb.ToString(), new UTF8Encoding(false));
    }
    if (!string.IsNullOrEmpty(statusToken)) {
      using (var pipe = new NamedPipeClientStream(".", "nodetool-daemon-status-" + statusToken, PipeDirection.Out)) {
        pipe.Connect(10000);
        byte[] line = new UTF8Encoding(false).GetBytes("{\"result\":\"serving\",\"pid\":" + pid + "}\n");
        pipe.Write(line, 0, line.Length);
        pipe.Flush();
      }
    }
    if (stayAliveMs > 0) {
      var sw = Stopwatch.StartNew();
      while (sw.ElapsedMilliseconds < stayAliveMs) {
        if (!string.IsNullOrEmpty(stopFile) && File.Exists(stopFile)) break;
        Thread.Sleep(50);
      }
    }
    return 0;
  }
}
`.trim();

    function compileWindowsProbeExe(outputExePath: string): void {
      const powershell = windowsSystem32Binary("WindowsPowerShell\\v1.0\\powershell.exe");
      const compileScript = [
        "$utf8 = [System.Text.UTF8Encoding]::new($false)",
        "$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)",
        "$src = $reader.ReadToEnd()",
        "$reader.Dispose()",
        "Add-Type -OutputAssembly $env:NODETOOL_PROBE_OUT -OutputType ConsoleApplication -ReferencedAssemblies System.Core -TypeDefinition $src"
      ].join("\n");
      const encoded = Buffer.from(compileScript, "utf16le").toString("base64");
      const compiled = spawnSync(
        powershell,
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        {
          input: WINDOWS_PROBE_CSHARP,
          encoding: "utf8",
          windowsHide: true,
          timeout: 30_000,
          env: {
            ...process.env,
            PSModulePath: "",
            NODETOOL_PROBE_OUT: outputExePath
          }
        }
      );
      if (compiled.error || compiled.status !== 0) {
        throw new Error(
          `Failed to compile Windows probe exe: ${compiled.error?.message ?? compiled.stderr ?? compiled.stdout}`
        );
      }
    }

    it("executes real PowerShell CreateProcessW breakaway with spaces, Unicode paths, argument escaping, and production env filtering", async () => {
      const root = await mkdtemp(join(tmpdir(), "daemon-win-real-"));
      tempDirs.push(root);
      const unicodeDir = join(root, "space dir ümlaut");
      await mkdir(unicodeDir, { recursive: true });
      const probeExe = join(unicodeDir, "nodetool probe ü.exe");
      compileWindowsProbeExe(probeExe);

      const dbPath = join(unicodeDir, "my data ü.sqlite3");
      const envOut = join(unicodeDir, "observed-direct.json");

      const testEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot ?? "C:\\Windows",
        TEMP: process.env.TEMP ?? tmpdir(),
        TMP: process.env.TMP ?? tmpdir(),
        SECRETS_MASTER_KEY: "win-real-breakaway-master-key",
        PROJECTS_DIR: join(unicodeDir, "projects"),
        NODETOOL_DISABLE_TRIGGERS: "1",
        NODETOOL_SCHEDULER_PATH: "C:\\Opt\\NodeTool\\nodetool-scheduler.exe",
        NODETOOL_GRAPH_RUNNER_PATH: ".\\relative-runner.exe",
        NODETOOL_FFMPEG_PATH: " C:\\Opt\\NodeTool\\ffmpeg.exe",
        LD_LIBRARY_PATH: "C:\\dev\\libs",
        ASAN_OPTIONS: "detect_leaks=0",
        NODETOOL_DAEMON_TEST_KEY_STORE: "none",
        NODETOOL_SIDECAR_TOKEN: "sidecar-must-not-leak",
        NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234",
        OPENAI_API_KEY: "sk-must-not-leak"
      };

      const res = await launchDaemon(
        probeExe,
        dbPath,
        [
          "--arg-quote",
          'a"b',
          "--arg-slash",
          "dir with space\\",
          "--arg-unicode",
          "hello world ü",
          "--env-out",
          envOut
        ],
        performance.now() + 25_000,
        undefined,
        { env: testEnv }
      );

      expect(res).toMatchObject({ result: "serving" });
      expect(typeof res?.pid).toBe("number");

      const observed = JSON.parse(await readFile(envOut, "utf8")) as {
        pid: number;
        args: string[];
        env: Record<string, string>;
      };
      expect(observed.pid).toBe(res?.pid);
      expect(observed.args.slice(0, 4)).toEqual(["serve", "--database", dbPath, "--status"]);
      expect(observed.args[4]).toMatch(/^[0-9a-f]{32}$/);
      expect(observed.args.slice(5)).toEqual([
        "--arg-quote",
        'a"b',
        "--arg-slash",
        "dir with space\\",
        "--arg-unicode",
        "hello world ü",
        "--env-out",
        envOut
      ]);
      expect(observed.env.SECRETS_MASTER_KEY).toBe("win-real-breakaway-master-key");
      expect(observed.env.PROJECTS_DIR).toBe(join(unicodeDir, "projects"));
      expect(observed.env.NODETOOL_DISABLE_TRIGGERS).toBe("1");
      expect(observed.env.NODETOOL_SCHEDULER_PATH).toBe("C:\\Opt\\NodeTool\\nodetool-scheduler.exe");
      expect(observed.env.NODETOOL_GRAPH_RUNNER_PATH).toBeUndefined();
      expect(observed.env.NODETOOL_FFMPEG_PATH).toBeUndefined();
      expect(observed.env.LD_LIBRARY_PATH).toBeUndefined();
      expect(observed.env.ASAN_OPTIONS).toBeUndefined();
      expect(observed.env.NODETOOL_DAEMON_TEST_KEY_STORE).toBeUndefined();
      expect(observed.env.NODETOOL_SIDECAR_TOKEN).toBeUndefined();
      expect(observed.env.NODETOOL_SIDECAR_URL).toBeUndefined();
      expect(observed.env.OPENAI_API_KEY).toBeUndefined();
    }, 45_000);

    it("falls back to real WMI Win32_Process.Create inside a restrictive kill-on-close Job Object and survives launcher exit", async () => {
      const distLaunch = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/launch.js");
      expect(existsSync(distLaunch)).toBe(true);

      const root = await mkdtemp(join(tmpdir(), "daemon-win-wmi-job-"));
      tempDirs.push(root);
      const unicodeDir = join(root, "wmi job ü");
      await mkdir(unicodeDir, { recursive: true });
      const probeExe = join(unicodeDir, "nodetool wmi probe ü.exe");
      compileWindowsProbeExe(probeExe);

      const dbPath = join(unicodeDir, "job data ü.sqlite3");
      const envOut = join(unicodeDir, "observed-wmi.json");
      const resultOut = join(unicodeDir, "launch-result.json");
      const stopFile = join(unicodeDir, "stop.flag");
      const runnerScript = join(root, "run-wmi-launcher.mjs");

      await writeFile(
        runnerScript,
        [
          `import { writeFileSync } from "node:fs";`,
          `import { launchDaemon } from ${JSON.stringify(pathToFileURL(distLaunch).href)};`,
          `const cfg = JSON.parse(process.env.NODETOOL_WIN_WMI_TEST_CFG);`,
          `const res = await launchDaemon(cfg.probeExe, cfg.dbPath, ["--env-out", cfg.envOut, "--stop-file", cfg.stopFile, "--stay-alive-ms", "20000"], performance.now() + 25000, undefined, { env: cfg.childEnv });`,
          `writeFileSync(cfg.resultOut, JSON.stringify(res), "utf8");`
        ].join("\n"),
        "utf8"
      );

      const cfg = {
        probeExe,
        dbPath,
        envOut,
        resultOut,
        stopFile,
        childEnv: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot ?? "C:\\Windows",
          TEMP: process.env.TEMP ?? tmpdir(),
          TMP: process.env.TMP ?? tmpdir(),
          LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
          SECRETS_MASTER_KEY: "win-real-wmi-master-key",
          PROJECTS_DIR: join(unicodeDir, "wmi-projects"),
          NODETOOL_DISABLE_TRIGGERS: "1",
          NODETOOL_GRAPH_RUNNER_PATH: "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe",
          NODETOOL_SCHEDULER_PATH: " C:\\Opt\\NodeTool\\nodetool-scheduler.exe",
          ASAN_OPTIONS: "detect_leaks=0",
          NODETOOL_SIDECAR_TOKEN: "wmi-sidecar-secret",
          OPENAI_API_KEY: "sk-wmi-secret"
        }
      };

      const jobRunnerPs = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class NodetoolRestrictiveJobRunner {
  const uint CREATE_SUSPENDED = 0x00000004;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
  const int JobObjectExtendedLimitInformation = 9;

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFOW {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint len);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOW si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr hThread);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);

  public static int RunInKillOnCloseJob(string exe, string cmdLine) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return 101;
    try {
      var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) {
        return 102;
      }
      var si = new STARTUPINFOW();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
      PROCESS_INFORMATION pi;
      var sb = new StringBuilder(cmdLine, cmdLine.Length + 16);
      if (!CreateProcessW(exe, sb, IntPtr.Zero, IntPtr.Zero, false, CREATE_SUSPENDED, IntPtr.Zero, null, ref si, out pi)) {
        return 103;
      }
      try {
        if (!AssignProcessToJobObject(job, pi.hProcess)) return 104;
        ResumeThread(pi.hThread);
        if (WaitForSingleObject(pi.hProcess, 35000) != 0) return 105;
        uint exitCode = 1;
        GetExitCodeProcess(pi.hProcess, out exitCode);
        return (int)exitCode;
      } finally {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
      }
    } finally {
      CloseHandle(job);
    }
  }
}
'@
$rc = [NodetoolRestrictiveJobRunner]::RunInKillOnCloseJob($env:NODETOOL_JOB_EXE, $env:NODETOOL_JOB_CMD)
exit $rc
`.trim();

      let probePid = 0;
      try {
        const powershell = windowsSystem32Binary("WindowsPowerShell\\v1.0\\powershell.exe");
        const encoded = Buffer.from(jobRunnerPs, "utf16le").toString("base64");
        const jobCmd = `${quoteWindowsArgument(process.execPath)} ${quoteWindowsArgument(runnerScript)}`;
        const run = spawnSync(
          powershell,
          ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
          {
            encoding: "utf8",
            windowsHide: true,
            timeout: 45_000,
            env: {
              ...process.env,
              PSModulePath: "",
              NODETOOL_JOB_EXE: process.execPath,
              NODETOOL_JOB_CMD: jobCmd,
              NODETOOL_WIN_WMI_TEST_CFG: JSON.stringify(cfg)
            }
          }
        );
        expect(run.error).toBeUndefined();
        expect(run.status, `job runner stderr: ${run.stderr}`).toBe(0);

        const launchRes = JSON.parse(await readFile(resultOut, "utf8")) as {
          result: string;
          pid: number;
        };
        expect(launchRes.result).toBe("serving");
        expect(launchRes.pid).toBeGreaterThan(0);
        probePid = launchRes.pid;

        // Wait briefly after the launcher exited and its kill-on-close Job Object closed;
        // the WMI-spawned daemon probe must still be alive.
        await new Promise((resolveSleep) => setTimeout(resolveSleep, 300));
        expect(processGone(probePid)).toBe(false);

        const observed = JSON.parse(await readFile(envOut, "utf8")) as {
          pid: number;
          env: Record<string, string>;
        };
        expect(observed.pid).toBe(probePid);
        expect(observed.env.SECRETS_MASTER_KEY).toBe("win-real-wmi-master-key");
        expect(observed.env.PROJECTS_DIR).toBe(join(unicodeDir, "wmi-projects"));
        expect(observed.env.NODETOOL_DISABLE_TRIGGERS).toBe("1");
        expect(observed.env.NODETOOL_GRAPH_RUNNER_PATH).toBe(
          "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe"
        );
        // WMI 12-var allowlist excludes LOCALAPPDATA, whitespace-padded/relative overrides, dev vars, sidecar/provider keys
        expect(observed.env.LOCALAPPDATA).toBeUndefined();
        expect(observed.env.NODETOOL_SCHEDULER_PATH).toBeUndefined();
        expect(observed.env.ASAN_OPTIONS).toBeUndefined();
        expect(observed.env.NODETOOL_SIDECAR_TOKEN).toBeUndefined();
        expect(observed.env.OPENAI_API_KEY).toBeUndefined();
      } finally {
        await writeFile(stopFile, "stop", "utf8").catch(() => undefined);
        if (probePid > 0 && !processGone(probePid)) {
          try {
            process.kill(probePid);
          } catch {
            // Already exited.
          }
        }
      }
    }, 60_000);
  }
);
