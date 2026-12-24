import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  daemonBinary,
  daemonLaunchEnv,
  daemonPlatformPackageName,
  defaultResolvePackageDirFrom,
  discoverOptionalNativeRuntime,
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
});

describe("optional @nodetool-ai/native-runtime daemon launch discovery", () => {
  it("locates nodetool-graph-runner and modules/guest.js from installed native-runtime packages", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const runner = `${platformDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const existing = new Set([runner, guest]);

    const resolvePackageDir = (name: string): string | null => {
      if (name === "@nodetool-ai/native-runtime") return hostDir;
      if (name === "@nodetool-ai/native-runtime-linux-x64") return platformDir;
      return null;
    };

    expect(
      discoverOptionalNativeRuntime({
        platform: "linux",
        arch: "x64",
        exists: (p) => existing.has(p),
        resolvePackageDir
      })
    ).toEqual({ graphRunner: runner, guestBundle: guest });

    // Windows uses .exe suffix
    const winPlatformDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64";
    const winHostDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime";
    const winRunner = `${winPlatformDir}\\bin\\nodetool-graph-runner.exe`;
    const winGuest = `${winHostDir}\\modules\\guest.js`;
    expect(
      discoverOptionalNativeRuntime({
        platform: "win32",
        arch: "x64",
        exists: (p) => p === winRunner || p === winGuest,
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/native-runtime"
            ? winHostDir
            : name === "@nodetool-ai/native-runtime-win32-x64"
              ? winPlatformDir
              : null
      })
    ).toEqual({ graphRunner: winRunner, guestBundle: winGuest });

    // Absent native-runtime packages return nulls cleanly
    expect(
      discoverOptionalNativeRuntime({
        platform: "linux",
        arch: "x64",
        exists: () => false,
        resolvePackageDir: () => null
      })
    ).toEqual({ graphRunner: null, guestBundle: null });
  });

  it("populates NODETOOL_GRAPH_RUNNER_PATH and NODETOOL_GUEST_BUNDLE without overriding explicit caller configuration", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = "/app/node_modules/@nodetool-ai/native-runtime-darwin-arm64";
    const runner = `${platformDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const files = new Set([runner, guest]);
    const opts = {
      platform: "darwin" as const,
      arch: "arm64",
      exists: (p: string) => files.has(p),
      resolvePackageDir: (name: string) => {
        if (name === "@nodetool-ai/native-runtime") return hostDir;
        if (name === "@nodetool-ai/native-runtime-darwin-arm64") return platformDir;
        return null;
      }
    };

    // 1. Auto-discovers both runner and guest bundle when unset
    expect(daemonLaunchEnv([], { ...opts, env: { PATH: "/usr/bin" } })).toEqual({
      PATH: "/usr/bin",
      NODETOOL_GRAPH_RUNNER_PATH: runner,
      NODETOOL_GUEST_BUNDLE: guest
    });

    // 2. Preserves explicit NODETOOL_GUEST_BUNDLE while still discovering runner
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GUEST_BUNDLE: "/custom/guest.bin" } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: runner,
      NODETOOL_GUEST_BUNDLE: "/custom/guest.bin"
    });

    // 3. Bridges legacy NODETOOL_GRAPH_RUNNER to NODETOOL_GRAPH_RUNNER_PATH without injecting unrelated guest.js
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER: "/custom/bare-runner" } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER: "/custom/bare-runner",
      NODETOOL_GRAPH_RUNNER_PATH: "/custom/bare-runner"
    });

    // 4. Pairs explicit NODETOOL_GRAPH_RUNNER_PATH with discovered guest.js ONLY when pointing to the discovered package runner
    expect(
      daemonLaunchEnv([], { ...opts, env: { NODETOOL_GRAPH_RUNNER_PATH: "/custom/bare-runner" } })
    ).toEqual({
      NODETOOL_GRAPH_RUNNER_PATH: "/custom/bare-runner"
    });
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
    expect(daemonLaunchEnv([], { ...opts, env: {} })).toEqual({});
  });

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

      const launchResult = await launchDaemon(
        fakeDaemon,
        join(dir, "nodetool.sqlite3"),
        [],
        performance.now() + 5_000,
        undefined,
        {
          env: { PATH: process.env.PATH },
          exists: (p) => p === runner || p === guest,
          resolvePackageDir: (name) => {
            if (name === "@nodetool-ai/native-runtime") return hostDir;
            if (name === `@nodetool-ai/native-runtime-${process.platform}-${process.arch}`) {
              return platformDir;
            }
            return null;
          }
        }
      );

      expect(launchResult).toEqual({
        result: "serving",
        runner,
        guest
      });
    }
  );

  it("resolves real @nodetool-ai/native-runtime without mocking resolvePackageDir", () => {
    const guestSuffix = join("modules", "guest.js");
    const discovered = discoverOptionalNativeRuntime({
      exists: (p) => p.endsWith(guestSuffix)
    });
    expect(discovered.guestBundle).not.toBeNull();
    expect(discovered.guestBundle?.endsWith(join("native-runtime", "modules", "guest.js"))).toBe(true);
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
    const files = new Set([npmRunner, hostGuestJs, hostGuestBin]);

    const resolvePackageDir = (name: string): string | null => {
      if (name === "@nodetool-ai/native-runtime") return hostDir;
      if (name === "@nodetool-ai/native-runtime-darwin-arm64") return platformDir;
      return null;
    };

    expect(
      discoverOptionalNativeRuntime({
        platform: "darwin",
        arch: "arm64",
        exists: (p) => files.has(p),
        resolvePackageDir
      })
    ).toEqual({ graphRunner: npmRunner, guestBundle: hostGuestBin });

    // Platform package fallback also prefers guest.bin over guest.js
    const pkgGuestBin = `${platformDir}/bin/guest.bin`;
    const pkgGuestJs = `${platformDir}/bin/guest.js`;
    const pkgFiles = new Set([npmRunner, pkgGuestBin, pkgGuestJs]);
    expect(
      discoverOptionalNativeRuntime({
        platform: "darwin",
        arch: "arm64",
        exists: (p) => pkgFiles.has(p),
        resolvePackageDir
      })
    ).toEqual({ graphRunner: npmRunner, guestBundle: pkgGuestBin });

    // App-bundled daemon must not receive npm NODETOOL_GRAPH_RUNNER_PATH
    expect(
      daemonLaunchEnv([], {
        platform: "darwin",
        arch: "arm64",
        daemonPath: "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
        env: { PATH: "/usr/bin" },
        exists: (p) => files.has(p),
        resolvePackageDir
      })
    ).toEqual({ PATH: "/usr/bin" });

    // Daemon with an adjacent nodetool-graph-runner must not receive npm NODETOOL_GRAPH_RUNNER_PATH
    const adjacentFiles = new Set([...files, "/opt/custom/nodetool-graph-runner"]);
    expect(
      daemonLaunchEnv([], {
        platform: "darwin",
        arch: "arm64",
        daemonPath: "/opt/custom/nodetool-daemon",
        env: { PATH: "/usr/bin" },
        exists: (p) => adjacentFiles.has(p),
        resolvePackageDir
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
      exists: () => false,
      resolvePackageDir: () => null
    });
    expect(launched).toEqual({ PATH: "/usr/bin" });
    expect(
      daemonLaunchEnv(["--disable-triggers"], {
        platform: "linux",
        arch: "x64",
        env: baseEnv,
        exists: () => false,
        resolvePackageDir: () => null
      })
    ).toEqual({ PATH: "/usr/bin" });
  });

  it("OP2-14/CB2-19: canonicalizes symlinked daemonPath, falls back to NODETOOL_DAEMON_PATH, and detects C++ dev-build and Electron resources/daemon layouts", async () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const platformDir = `/app/node_modules/@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
    const npmRunner = `${platformDir}/bin/${process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner"}`;
    const hostGuest = `${hostDir}/modules/guest.bin`;
    const resolvePackageDir = (name: string): string | null => {
      if (name === "@nodetool-ai/native-runtime") return hostDir;
      if (name === `@nodetool-ai/native-runtime-${process.platform}-${process.arch}`) return platformDir;
      if (name === "@nodetool-ai/native-runtime-linux-x64") return "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
      if (name === "@nodetool-ai/native-runtime-win32-x64") return "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64";
      return null;
    };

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

      expect(
        daemonLaunchEnv([], {
          daemonPath: linkDaemon,
          env: { PATH: "/usr/bin" },
          exists: (p) => p === npmRunner || p === hostGuest || p === canonicalRunner,
          resolvePackageDir
        })
      ).toEqual({ PATH: "/usr/bin" });
    }

    // 2. Falls back to baseEnv.NODETOOL_DAEMON_PATH when options.daemonPath is omitted
    const linuxNpmRunner = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64/bin/nodetool-graph-runner";
    const envFallbackFiles = new Set([
      linuxNpmRunner,
      hostGuest,
      "/opt/custom/nodetool-graph-runner"
    ]);
    expect(
      daemonLaunchEnv([], {
        platform: "linux",
        arch: "x64",
        env: { PATH: "/usr/bin", NODETOOL_DAEMON_PATH: "/opt/custom/nodetool-daemon" },
        exists: (p) => envFallbackFiles.has(p),
        resolvePackageDir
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
      const devFiles = new Set([linuxNpmRunner, hostGuest, devRunner]);
      expect(
        daemonLaunchEnv([], {
          platform: "linux",
          arch: "x64",
          daemonPath: devDaemon,
          env: { PATH: "/usr/bin" },
          exists: (p) => devFiles.has(p),
          resolvePackageDir
        })
      ).toEqual({ PATH: "/usr/bin" });
    }

    // 4. Detects packaged Windows and Linux Electron resources/daemon/ layouts
    expect(
      daemonLaunchEnv([], {
        platform: "linux",
        arch: "x64",
        daemonPath: "/opt/Nodetool/resources/daemon/nodetool-daemon",
        env: { PATH: "/usr/bin" },
        exists: (p) => p === linuxNpmRunner || p === hostGuest,
        resolvePackageDir
      })
    ).toEqual({ PATH: "/usr/bin" });

    const winNpmRunner = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64\\bin\\nodetool-graph-runner.exe";
    const winHostGuest = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime\\modules\\guest.bin";
    expect(
      daemonLaunchEnv([], {
        platform: "win32",
        arch: "x64",
        daemonPath: "C:\\Program Files\\Nodetool\\resources\\daemon\\nodetool-daemon.exe",
        env: { PATH: "C:\\Windows\\System32" },
        exists: (p) => p === winNpmRunner || p === winHostGuest,
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/native-runtime"
            ? "C:\\app\\node_modules\\@nodetool-ai\\native-runtime"
            : name === "@nodetool-ai/native-runtime-win32-x64"
              ? "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64"
              : null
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
});
