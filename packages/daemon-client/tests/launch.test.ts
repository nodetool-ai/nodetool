import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ClientErrorCode, DaemonError } from "../src/errors.js";
import {
  daemonBinary,
  daemonLaunchEnv,
  daemonPlatformPackageName,
  daemonResolutionError,
  defaultResolvePackageDirFrom,
  discoverOptionalNativeRuntime,
  hasDaemonBinaryOrThrow,
  launchDaemon,
  resolveDaemonService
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
          '  customTag: process.env.NODETOOL_TEST_CALLER_TAG ?? null,',
          '  daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null',
          "});",
          'fs.writeSync(3, payload + "\\n");'
        ].join("\n"),
        { encoding: "utf8", mode: 0o755 }
      );
      await chmod(fakeDaemon, 0o755);

      const prevMasterKey = process.env.SECRETS_MASTER_KEY;
      const prevDaemonPath = process.env.NODETOOL_DAEMON_PATH;
      const prevCustomTag = process.env.NODETOOL_TEST_CALLER_TAG;
      const customEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SECRETS_MASTER_KEY: "isolated-per-call-master-key",
        NODETOOL_DAEMON_PATH: fakeDaemon,
        NODETOOL_TEST_CALLER_TAG: "caller-A"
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
        customTag: "caller-A",
        daemonPath: fakeDaemon
      });

      // Global process.env must remain completely untouched.
      expect(process.env.SECRETS_MASTER_KEY).toBe(prevMasterKey);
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
});
