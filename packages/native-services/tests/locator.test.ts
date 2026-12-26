import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateBackendSelection, selectServerDatabaseBackend } from "../src/backend-selection.js";
import {
  isEphemeralAppImagePath,
  isEphemeralCachePath,
  readConfiguredUserIdsReadOnly,
  resolveConfiguredUsersFilePath,
  resolveHostAnchorMetadata,
  resolveHostPackageVersion,
  resolvePackageDirFrom,
  resolveService,
  resolveSidecarNode
} from "../src/locator.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

interface MockFs {
  readonly files: Set<string>;
  readonly dirs: Set<string>;
  readonly executables: Set<string>;
  readonly contents: Map<string, string>;
  readonly isFile: (filePath: string) => boolean;
  readonly isDirectory: (filePath: string) => boolean;
  readonly isExecutable: (filePath: string) => boolean;
  readonly readFile: (filePath: string) => string;
}

function createMockFs(init?: {
  readonly files?: readonly string[];
  readonly dirs?: readonly string[];
  readonly executables?: readonly string[];
  readonly contents?: Readonly<Record<string, string>>;
}): MockFs {
  const files = new Set<string>(init?.files ?? []);
  const dirs = new Set<string>(init?.dirs ?? []);
  const executables = new Set<string>(init?.executables ?? []);
  const contents = new Map<string, string>(Object.entries(init?.contents ?? {}));
  for (const exe of executables) {
    files.add(exe);
  }
  for (const filePath of contents.keys()) {
    files.add(filePath);
  }
  return {
    files,
    dirs,
    executables,
    contents,
    isFile: (p: string): boolean => files.has(p),
    isDirectory: (p: string): boolean => dirs.has(p),
    isExecutable: (p: string): boolean => executables.has(p),
    readFile: (p: string): string => {
      const value = contents.get(p);
      if (value === undefined) {
        throw new Error(`ENOENT: ${p}`);
      }
      return value;
    }
  };
}

describe("resolveService — per-service order, companion units, and failure semantics", () => {
  it("resolves nodetool-daemon in canonical order (explicit -> env -> managed-host -> adjacent -> Helpers -> npm-package -> installed-app)", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/daemon-darwin-arm64";
    const installDirs = [
      "/explicit",
      "/env",
      "/managed",
      "/app/Contents/MacOS",
      "/app/Contents/Helpers",
      `${pkgDir}/bin`,
      "/Applications/Nodetool.app/Contents/Resources/daemon",
      "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon"
    ];
    const fs = createMockFs({
      contents: {
        [`${pkgDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/daemon-darwin-arm64",
          version: "0.8.21"
        })
      }
    });
    const addDaemonUnit = (dir: string, macResourcesDir?: string): void => {
      fs.executables.add(`${dir}/nodetool-daemon`);
      fs.files.add(`${dir}/nodetool-daemon`);
      fs.executables.add(`${dir}/nodetool-migrate`);
      fs.files.add(`${dir}/nodetool-migrate`);
      const modulesDir = macResourcesDir ? `${macResourcesDir}/modules` : `${dir}/modules`;
      fs.files.add(`${modulesDir}/descriptors.json`);
      fs.files.add(`${modulesDir}/migrate.bin`);
    };
    for (const dir of installDirs) {
      if (dir === "/app/Contents/Helpers") {
        addDaemonUnit(dir, "/app/Contents/Resources");
      } else {
        addDaemonUnit(dir);
      }
    }

    const baseOpts = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/app/Contents/MacOS/node",
      home: "/Users/alice",
      env: {} as Record<string, string>,
      expectedVersion: "0.8.21",
      resolvePackageDir: (name: string): string | null =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? pkgDir : null,
      isFile: fs.isFile,
      isDirectory: fs.isDirectory,
      isExecutable: fs.isExecutable,
      readFile: fs.readFile
    };

    // 1. explicit
    const r1 = resolveService("nodetool-daemon", {
      ...baseOpts,
      explicitPath: "/explicit/nodetool-daemon",
      env: { NODETOOL_DAEMON_PATH: "/env/nodetool-daemon" },
      managedHostRoot: "/managed"
    });
    expect(r1).toMatchObject({
      status: "found",
      source: "explicit",
      executable: "/explicit/nodetool-daemon",
      assets: {
        descriptors: "/explicit/modules/descriptors.json",
        migrateBundle: "/explicit/modules/migrate.bin",
        migrateBinary: "/explicit/nodetool-migrate"
      }
    });

    // 2. env
    const r2 = resolveService("nodetool-daemon", {
      ...baseOpts,
      env: { NODETOOL_DAEMON_PATH: "/env/nodetool-daemon" },
      managedHostRoot: "/managed"
    });
    expect(r2).toMatchObject({
      status: "found",
      source: "env",
      executable: "/env/nodetool-daemon"
    });

    // 3. managed-host
    const r3 = resolveService("nodetool-daemon", {
      ...baseOpts,
      managedHostRoot: "/managed"
    });
    expect(r3).toMatchObject({
      status: "found",
      source: "managed-host",
      executable: "/managed/nodetool-daemon",
      installationRoot: "/managed"
    });

    // 4. adjacent beside execPath
    const r4 = resolveService("nodetool-daemon", baseOpts);
    expect(r4).toMatchObject({
      status: "found",
      source: "adjacent",
      executable: "/app/Contents/MacOS/nodetool-daemon"
    });

    // 5. macOS ../Helpers with ../Resources/modules/ companion assets
    fs.files.delete("/app/Contents/MacOS/nodetool-daemon");
    fs.executables.delete("/app/Contents/MacOS/nodetool-daemon");
    const r5 = resolveService("nodetool-daemon", baseOpts);
    expect(r5).toMatchObject({
      status: "found",
      source: "adjacent",
      executable: "/app/Contents/Helpers/nodetool-daemon",
      assets: {
        descriptors: "/app/Contents/Resources/modules/descriptors.json",
        migrateBundle: "/app/Contents/Resources/modules/migrate.bin",
        migrateBinary: "/app/Contents/Helpers/nodetool-migrate"
      }
    });

    // 6. npm-package (before installed macOS app!)
    fs.files.delete("/app/Contents/Helpers/nodetool-daemon");
    fs.executables.delete("/app/Contents/Helpers/nodetool-daemon");
    const r6 = resolveService("nodetool-daemon", baseOpts);
    expect(r6).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${pkgDir}/bin/nodetool-daemon`,
      installationRoot: pkgDir,
      version: "0.8.21"
    });

    // 7. installed-app (/Applications before ~/Applications)
    const r7 = resolveService("nodetool-daemon", {
      ...baseOpts,
      resolvePackageDir: () => null
    });
    expect(r7).toMatchObject({
      status: "found",
      source: "installed-app",
      executable: "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
      installationRoot: "/Applications/Nodetool.app"
    });

    // 8. installed-app (~/Applications)
    fs.files.delete("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    fs.executables.delete("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    const r8 = resolveService("nodetool-daemon", {
      ...baseOpts,
      resolvePackageDir: () => null
    });
    expect(r8).toMatchObject({
      status: "found",
      source: "installed-app",
      executable: "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
      installationRoot: "/Users/alice/Applications/Nodetool.app"
    });
  });

  it("never silently falls through on invalid overrides, non-executable binaries, or missing companion assets", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/daemon-linux-x64";
    const fs = createMockFs({
      executables: [
        `${pkgDir}/bin/nodetool-daemon`,
        `${pkgDir}/bin/nodetool-migrate`,
        "/partial/nodetool-daemon"
      ],
      files: [
        `${pkgDir}/bin/modules/descriptors.json`,
        `${pkgDir}/bin/modules/migrate.bin`,
        "/nonexec/nodetool-daemon",
        "/partial/modules/descriptors.json",
        "/partial/nodetool-migrate"
      ],
      contents: {
        [`${pkgDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/daemon-linux-x64",
          version: "0.8.21"
        })
      }
    });
    const base = {
      platform: "linux" as const,
      arch: "x64",
      libc: "glibc" as const,
      execPath: "/usr/bin/node",
      resolvePackageDir: (name: string): string | null =>
        name === "@nodetool-ai/daemon-linux-x64" ? pkgDir : null,
      isFile: fs.isFile,
      isDirectory: fs.isDirectory,
      isExecutable: fs.isExecutable,
      readFile: fs.readFile
    };

    // Missing env override -> invalid_override (no fallback to npm-package)
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        env: { NODETOOL_DAEMON_PATH: "/missing/nodetool-daemon" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });

    // Relative env override -> invalid_override
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        env: { NODETOOL_DAEMON_PATH: "./relative/nodetool-daemon" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });

    // Relative explicit override without invocationDir -> invalid_override
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "./nodetool-daemon",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });

    // Bare command name in env override -> invalid_override (no PATH or CWD fallback)
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        env: { NODETOOL_DAEMON_PATH: "nodetool-daemon" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });

    // Relative invocationDir with relative explicit override -> invalid_override
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "./nodetool-daemon",
        invocationDir: "./relative-dir",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });

    // NUL byte in env override -> invalid_override
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        env: { NODETOOL_DAEMON_PATH: "/opt/nodetool\0daemon" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });

    // Relative explicit override WITH invocationDir -> resolves once cleanly
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "./bin/nodetool-daemon",
        invocationDir: pkgDir,
        env: {}
      })
    ).toMatchObject({
      status: "found",
      source: "explicit",
      executable: `${pkgDir}/bin/nodetool-daemon`
    });

    // Non-executable override -> not_executable (no fallback)
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "/nonexec/nodetool-daemon",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "not_executable"
    });

    // Missing companion asset (migrate.bin) -> missing_asset (no fallback)
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "/partial/nodetool-daemon",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "missing_asset",
      assets: { descriptors: "/partial/modules/descriptors.json" }
    });

    // Non-executable nodetool-migrate companion -> not_executable
    fs.files.add("/partial/modules/migrate.bin");
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        explicitPath: "/partial/nodetool-daemon",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "not_executable"
    });

    // Broken managedHostRoot -> invalid (no fallback to npm-package)
    expect(
      resolveService("nodetool-daemon", {
        ...base,
        managedHostRoot: "/empty-managed",
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "managed-host",
      reason: "missing_asset"
    });
  });

  it("validates nodetool-graph-runner + guest.bin/guest.js + guest.assets/ as one compatibility unit", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const fs = createMockFs({
      executables: [
        `${pkgDir}/bin/nodetool-graph-runner`,
        "/custom/nodetool-graph-runner"
      ],
      files: [
        `${hostDir}/modules/guest.js`,
        `${hostDir}/modules/guest.bin`
      ],
      dirs: [
        `${hostDir}/modules/guest.assets`
      ],
      contents: {
        [`${hostDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/native-runtime",
          version: "0.8.21"
        }),
        [`${pkgDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/native-runtime-linux-x64",
          version: "0.8.21",
          protocolVersion: 2
        })
      }
    });
    const base = {
      platform: "linux" as const,
      arch: "x64",
      libc: "glibc" as const,
      execPath: "/usr/bin/node",
      env: {} as Record<string, string>,
      hostPackageDir: hostDir,
      expectedVersion: "0.8.21",
      resolvePackageDir: (name: string): string | null =>
        name === "@nodetool-ai/native-runtime-linux-x64"
          ? pkgDir
          : name === "@nodetool-ai/native-runtime"
            ? hostDir
            : null,
      isFile: fs.isFile,
      isDirectory: fs.isDirectory,
      isExecutable: fs.isExecutable,
      readFile: fs.readFile
    };

    // 1. npm-package pairs runner with host modules/guest.bin (preferred over guest.js) + guest.assets/
    expect(resolveService("nodetool-graph-runner", base)).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${pkgDir}/bin/nodetool-graph-runner`,
      version: "0.8.21",
      protocolVersion: 2,
      assets: {
        guestBundle: `${hostDir}/modules/guest.bin`,
        guestAssets: `${hostDir}/modules/guest.assets`
      }
    });

    // 2. Falls back from guest.bin to guest.js inside the same host package
    fs.files.delete(`${hostDir}/modules/guest.bin`);
    expect(resolveService("nodetool-graph-runner", base)).toMatchObject({
      status: "found",
      assets: {
        guestBundle: `${hostDir}/modules/guest.js`,
        guestAssets: `${hostDir}/modules/guest.assets`
      }
    });

    // 3. Missing guest.assets/ directory -> invalid missing_asset
    fs.dirs.delete(`${hostDir}/modules/guest.assets`);
    expect(resolveService("nodetool-graph-runner", base)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "missing_asset",
      assets: { guestBundle: `${hostDir}/modules/guest.js` }
    });
    fs.dirs.add(`${hostDir}/modules/guest.assets`);

    // 4. Host package version mismatch -> invalid version_mismatch
    fs.contents.set(
      `${hostDir}/package.json`,
      JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "0.8.20" })
    );
    expect(resolveService("nodetool-graph-runner", base)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
    fs.contents.set(
      `${hostDir}/package.json`,
      JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "0.8.21" })
    );

    // 5. Custom runner NEVER silently pairs with unrelated npm host guest bundle!
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        explicitPath: "/custom/nodetool-graph-runner"
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "missing_asset"
    });

    // 6. Custom runner WITH adjacent guest.js + guest.assets/ resolves cleanly
    fs.files.add("/custom/guest.js");
    fs.dirs.add("/custom/guest.assets");
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        explicitPath: "/custom/nodetool-graph-runner"
      })
    ).toMatchObject({
      status: "found",
      source: "explicit",
      executable: "/custom/nodetool-graph-runner",
      assets: {
        guestBundle: "/custom/guest.js",
        guestAssets: "/custom/guest.assets"
      }
    });

    // 7. Legacy NODETOOL_GRAPH_RUNNER env override honored after NODETOOL_GRAPH_RUNNER_PATH
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        env: { NODETOOL_GRAPH_RUNNER: "/custom/nodetool-graph-runner" }
      })
    ).toMatchObject({
      status: "found",
      source: "env",
      executable: "/custom/nodetool-graph-runner"
    });

    // 8. Explicit / env NODETOOL_GUEST_BUNDLE validation (relative fails, missing assets fails, valid succeeds)
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        explicitPath: "/custom/nodetool-graph-runner",
        env: { NODETOOL_GUEST_BUNDLE: "relative/guest.js" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });

    fs.files.add("/override/my-guest.bin");
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        explicitPath: "/custom/nodetool-graph-runner",
        env: { NODETOOL_GUEST_BUNDLE: "/override/my-guest.bin" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "missing_asset",
      assets: { guestBundle: "/override/my-guest.bin" }
    });

    fs.dirs.add("/override/my-guest.assets");
    expect(
      resolveService("nodetool-graph-runner", {
        ...base,
        explicitPath: "/custom/nodetool-graph-runner",
        env: { NODETOOL_GUEST_BUNDLE: "/override/my-guest.bin" }
      })
    ).toMatchObject({
      status: "found",
      source: "explicit",
      assets: {
        guestBundle: "/override/my-guest.bin",
        guestAssets: "/override/my-guest.assets"
      }
    });
  });

  it("validates nodetool-migrate companion migrate.bin and Windows installed-app nodetool-mcp-relay paths", () => {
    const fs = createMockFs({
      executables: [
        "/opt/daemon/nodetool-migrate",
        "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool Node Editor\\nodetool-mcp-relay.exe"
      ],
      files: []
    });

    // nodetool-migrate requires modules/migrate.bin
    expect(
      resolveService("nodetool-migrate", {
        platform: "linux",
        arch: "x64",
        explicitPath: "/opt/daemon/nodetool-migrate",
        env: {},
        isFile: fs.isFile,
        isDirectory: fs.isDirectory,
        isExecutable: fs.isExecutable,
        readFile: fs.readFile
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "missing_asset"
    });

    fs.files.add("/opt/daemon/modules/migrate.bin");
    expect(
      resolveService("nodetool-migrate", {
        platform: "linux",
        arch: "x64",
        explicitPath: "/opt/daemon/nodetool-migrate",
        env: {},
        isFile: fs.isFile,
        isDirectory: fs.isDirectory,
        isExecutable: fs.isExecutable,
        readFile: fs.readFile
      })
    ).toMatchObject({
      status: "found",
      source: "explicit",
      assets: { migrateBundle: "/opt/daemon/modules/migrate.bin" }
    });

    // Windows installed-app lookup for node-editor target
    expect(
      resolveService("nodetool-mcp-relay", {
        platform: "win32",
        arch: "x64",
        appTarget: "node-editor",
        env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        resolvePackageDir: () => null,
        isFile: fs.isFile,
        isDirectory: fs.isDirectory,
        isExecutable: fs.isExecutable,
        readFile: fs.readFile
      })
    ).toMatchObject({
      status: "found",
      source: "installed-app",
      executable: "C:\\Users\\alice\\AppData\\Local\\Programs\\NodeTool Node Editor\\nodetool-mcp-relay.exe"
    });
  });

  it("enforces protocolVersion === 2 and expectedVersion for timeline-document-service", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-darwin-arm64";
    const fs = createMockFs({
      executables: [`${pkgDir}/bin/timeline-document-service`],
      contents: {
        [`${pkgDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/native-runtime-darwin-arm64",
          version: "0.8.21",
          protocolVersion: 2
        })
      }
    });
    const base = {
      platform: "darwin" as const,
      arch: "arm64",
      env: {},
      expectedVersion: "0.8.21",
      resolvePackageDir: (): string | null => pkgDir,
      isFile: fs.isFile,
      isDirectory: fs.isDirectory,
      isExecutable: fs.isExecutable,
      readFile: fs.readFile
    };

    expect(resolveService("timeline-document-service", base)).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${pkgDir}/bin/timeline-document-service`,
      version: "0.8.21",
      protocolVersion: 2
    });

    // protocol mismatch -> invalid protocol_mismatch
    fs.contents.set(
      `${pkgDir}/package.json`,
      JSON.stringify({
        name: "@nodetool-ai/native-runtime-darwin-arm64",
        version: "0.8.21",
        protocolVersion: 1
      })
    );
    expect(resolveService("timeline-document-service", base)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "protocol_mismatch"
    });

    // version mismatch -> invalid version_mismatch
    fs.contents.set(
      `${pkgDir}/package.json`,
      JSON.stringify({
        name: "@nodetool-ai/native-runtime-darwin-arm64",
        version: "0.8.19",
        protocolVersion: 2
      })
    );
    expect(resolveService("timeline-document-service", base)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
  });

  it("resolves nodetool-mcp-relay installed-app-first, excludes ephemeral runner caches, and supports verified dev-build", () => {
    const installedApp = "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay";
    const npmPkgDir = "/usr/local/lib/node_modules/@nodetool-ai/daemon-darwin-arm64";
    const fs = createMockFs({
      executables: [installedApp, `${npmPkgDir}/bin/nodetool-mcp-relay`],
      contents: {
        [`${npmPkgDir}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/daemon-darwin-arm64",
          version: "0.8.21"
        })
      }
    });

    // Installed app wins before npm package for nodetool-mcp-relay
    expect(
      resolveService("nodetool-mcp-relay", {
        platform: "darwin",
        arch: "arm64",
        home: "/Users/alice",
        env: {},
        resolvePackageDir: () => npmPkgDir,
        isFile: fs.isFile,
        isDirectory: fs.isDirectory,
        isExecutable: fs.isExecutable,
        readFile: fs.readFile
      })
    ).toMatchObject({
      status: "found",
      source: "installed-app",
      executable: installedApp
    });

    // Ephemeral caches (_npx, pnpm dlx, bunx, yarn dlx) are excluded
    const ephemeralDirs = [
      "/Users/alice/.npm/_npx/1234abcd/node_modules/@nodetool-ai/daemon-darwin-arm64",
      "/Users/alice/Library/Caches/pnpm/dlx/abcd1234/node_modules/@nodetool-ai/daemon-darwin-arm64",
      "/tmp/bunx-501-nodetool@0.8.21/node_modules/@nodetool-ai/daemon-darwin-arm64",
      "/tmp/xfs-deadbeef/dlx-1234/node_modules/@nodetool-ai/daemon-darwin-arm64",
      "/Users/alice/.cache/yarn/dlx/abcd/node_modules/@nodetool-ai/daemon-darwin-arm64"
    ];
    for (const cacheDir of ephemeralDirs) {
      expect(isEphemeralCachePath(cacheDir), cacheDir).toBe(true);
      const cacheFs = createMockFs({
        executables: [`${cacheDir}/bin/nodetool-mcp-relay`],
        contents: {
          [`${cacheDir}/package.json`]: JSON.stringify({
            name: "@nodetool-ai/daemon-darwin-arm64",
            version: "0.8.21"
          })
        }
      });
      expect(
        resolveService("nodetool-mcp-relay", {
          platform: "darwin",
          arch: "arm64",
          home: "/Users/alice",
          env: {},
          resolvePackageDir: () => cacheDir,
          isFile: cacheFs.isFile,
          isDirectory: cacheFs.isDirectory,
          isExecutable: cacheFs.isExecutable,
          readFile: cacheFs.readFile
        })
      ).toMatchObject({
        status: "unavailable",
        reason: "ephemeral_cache_excluded"
      });
    }

    // Verified checkout dev-build fallback (ignored when moduleDir is inside node_modules)
    const devRelay = "/repo/native/timeline/build-release/nodetool-mcp-relay";
    const devFs = createMockFs({
      executables: [devRelay],
      dirs: ["/repo/native/timeline"],
      contents: {
        "/repo/package.json": JSON.stringify({
          name: "nodetool",
          workspaces: ["packages/cli-mcp", "packages/native-services"]
        })
      }
    });
    expect(
      resolveService("nodetool-mcp-relay", {
        platform: "darwin",
        arch: "arm64",
        home: "/Users/alice",
        env: {},
        moduleDir: "/repo/packages/cli-mcp/src/commands",
        resolvePackageDir: () => null,
        isFile: devFs.isFile,
        isDirectory: devFs.isDirectory,
        isExecutable: devFs.isExecutable,
        readFile: devFs.readFile
      })
    ).toMatchObject({
      status: "found",
      source: "dev-build",
      executable: devRelay
    });

    // Dev-build never triggers when moduleDir is inside node_modules
    expect(
      resolveService("nodetool-mcp-relay", {
        platform: "darwin",
        arch: "arm64",
        home: "/Users/alice",
        env: {},
        moduleDir: "/repo/node_modules/@nodetool-ai/cli-mcp/dist",
        resolvePackageDir: () => null,
        isFile: devFs.isFile,
        isDirectory: devFs.isDirectory,
        isExecutable: devFs.isExecutable,
        readFile: devFs.readFile
      })
    ).toMatchObject({
      status: "unavailable",
      reason: "not_installed"
    });
  });

  it("reports per-service linux-arm64 availability split and musl incompatible_platform, while allowing explicit overrides", () => {
    const daemonPkg = "/app/node_modules/@nodetool-ai/daemon-linux-arm64";
    const fs = createMockFs({
      executables: [
        `${daemonPkg}/bin/nodetool-daemon`,
        `${daemonPkg}/bin/nodetool-migrate`,
        `${daemonPkg}/bin/nodetool-realtime`,
        "/custom/nodetool-graph-runner"
      ],
      files: [
        `${daemonPkg}/bin/modules/descriptors.json`,
        `${daemonPkg}/bin/modules/migrate.bin`,
        "/custom/guest.js"
      ],
      dirs: ["/custom/guest.assets"],
      contents: {
        [`${daemonPkg}/package.json`]: JSON.stringify({
          name: "@nodetool-ai/daemon-linux-arm64",
          version: "0.8.21"
        })
      }
    });
    const arm64Opts = {
      platform: "linux" as const,
      arch: "arm64",
      libc: "glibc" as const,
      execPath: "/usr/bin/node",
      env: {},
      resolvePackageDir: (name: string): string | null =>
        name === "@nodetool-ai/daemon-linux-arm64" ? daemonPkg : null,
      isFile: fs.isFile,
      isDirectory: fs.isDirectory,
      isExecutable: fs.isExecutable,
      readFile: fs.readFile
    };

    // Daemon & realtime available on linux-arm64 glibc
    expect(resolveService("nodetool-daemon", arm64Opts)).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${daemonPkg}/bin/nodetool-daemon`
    });
    expect(resolveService("nodetool-realtime", arm64Opts)).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${daemonPkg}/bin/nodetool-realtime`
    });

    // native-runtime services report unsupported_target on linux-arm64
    expect(resolveService("nodetool-graph-runner", arm64Opts)).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
    expect(resolveService("timeline-document-service", arm64Opts)).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });

    // Explicit validated override still works on unpublished linux-arm64
    expect(
      resolveService("nodetool-graph-runner", {
        ...arm64Opts,
        explicitPath: "/custom/nodetool-graph-runner"
      })
    ).toMatchObject({
      status: "found",
      source: "explicit",
      executable: "/custom/nodetool-graph-runner"
    });

    // Linux musl reports incompatible_platform
    expect(
      resolveService("nodetool-daemon", {
        ...arm64Opts,
        arch: "x64",
        libc: "musl"
      })
    ).toMatchObject({
      status: "unavailable",
      reason: "incompatible_platform"
    });
  });

  it("resolves host-anchored nested npm packages via resolveFrom and handles ERR_PACKAGE_PATH_NOT_EXPORTED", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-services-anchor-"));
    tempDirs.push(root);
    const hostPkg = join(root, "node_modules", "@nodetool-ai", "daemon-client");
    const targetPkg = join(
      hostPkg,
      "node_modules",
      "@nodetool-ai",
      `daemon-${process.platform}-${process.arch}`
    );
    await mkdir(join(targetPkg, "bin"), { recursive: true });
    await writeFile(
      join(hostPkg, "package.json"),
      JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" }),
      "utf8"
    );
    await writeFile(
      join(targetPkg, "package.json"),
      JSON.stringify({
        name: `@nodetool-ai/daemon-${process.platform}-${process.arch}`,
        version: "0.8.21"
      }),
      "utf8"
    );
    const exeName = process.platform === "win32" ? "nodetool-realtime.exe" : "nodetool-realtime";
    const realtimeBin = join(targetPkg, "bin", exeName);
    await writeFile(realtimeBin, "#!/bin/sh\n", { encoding: "utf8", mode: 0o755 });
    if (process.platform !== "win32") {
      await chmod(realtimeBin, 0o755);
    }

    const resolved = resolveService("nodetool-realtime", {
      resolveFrom: join(hostPkg, "package.json"),
      expectedVersion: "0.8.21",
      env: {}
    });
    expect(resolved.status).toBe("found");
    if (resolved.status === "found") {
      expect(resolved.source).toBe("npm-package");
      expect(await realpath(resolved.executable)).toBe(await realpath(realtimeBin));
      expect(resolved.version).toBe("0.8.21");
    }

    // Also test resolveHostPackageVersion and resolveHostAnchorMetadata across nested installs (F18)
    expect(resolveHostPackageVersion(join(hostPkg, "package.json"))).toBe("0.8.21");
    expect(
      resolveHostPackageVersion(join(root, "package.json"), {
        packageName: "@nodetool-ai/daemon-client"
      })
    ).toBe("0.8.21");

    const hostMeta = resolveHostAnchorMetadata("daemon", {
      resolveFrom: join(root, "package.json")
    });
    expect(hostMeta.family).toBe("daemon");
    expect(hostMeta.hostPackage).toBe("@nodetool-ai/daemon-client");
    expect(hostMeta.expectedVersion).toBe("0.8.21");
    expect(hostMeta.hostPackageDir).not.toBeNull();
    if (hostMeta.hostPackageDir !== null) {
      expect(await realpath(hostMeta.hostPackageDir)).toBe(await realpath(hostPkg));
    }

    // Without explicit expectedVersion, resolveService derives expectedVersion from owning host manifest
    await writeFile(
      join(targetPkg, "package.json"),
      JSON.stringify({
        name: `@nodetool-ai/daemon-${process.platform}-${process.arch}`,
        version: "0.8.20"
      }),
      "utf8"
    );
    expect(
      resolveService("nodetool-realtime", {
        resolveFrom: join(root, "package.json"),
        env: {}
      })
    ).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });

    // Also test ERR_PACKAGE_PATH_NOT_EXPORTED fallback walking up from entry
    const strictPkg = join(root, "node_modules", "@nodetool-ai", "strict-exports-pkg");
    await mkdir(join(strictPkg, "dist"), { recursive: true });
    await writeFile(
      join(strictPkg, "package.json"),
      JSON.stringify({
        name: "@nodetool-ai/strict-exports-pkg",
        version: "1.0.0",
        type: "module",
        exports: { ".": { default: "./dist/index.js" } }
      }),
      "utf8"
    );
    await writeFile(join(strictPkg, "dist", "index.js"), "export {};\n", "utf8");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "consumer", private: true }), "utf8");
    const foundStrict = resolvePackageDirFrom(
      join(root, "package.json"),
      "@nodetool-ai/strict-exports-pkg"
    );
    expect(foundStrict).not.toBeNull();
    if (foundStrict !== null) {
      expect(await realpath(foundStrict)).toBe(await realpath(strictPkg));
    }

    // Backslash-normalized POSIX paths (from win32Path.join on a POSIX host when
    // targeting platform: "win32") and synthetic Windows drive paths must not throw
    // ERR_INVALID_ARG_VALUE from createRequire on POSIX hosts.
    if (process.platform !== "win32") {
      const backslashAnchor = join(root, "package.json").replaceAll("/", "\\");
      const foundFromBackslash = resolvePackageDirFrom(
        backslashAnchor,
        "@nodetool-ai/strict-exports-pkg"
      );
      expect(foundFromBackslash).not.toBeNull();
      if (foundFromBackslash !== null) {
        expect(await realpath(foundFromBackslash)).toBe(await realpath(strictPkg));
      }
      expect(
        resolvePackageDirFrom("C:\\nonexistent\\package.json", "@nodetool-ai/strict-exports-pkg")
      ).toBeNull();
    }
  });

  it("detects ephemeral AppImage mount paths", () => {
    expect(isEphemeralAppImagePath("/tmp/.mount_NodetoolAbCd/usr/bin/nodetool-daemon", {})).toBe(true);
    expect(
      isEphemeralAppImagePath("/custom/mount/usr/bin/nodetool-daemon", { APPDIR: "/custom/mount" })
    ).toBe(true);
    expect(isEphemeralAppImagePath("/usr/local/bin/nodetool-daemon", {})).toBe(false);
  });
});

describe("resolveSidecarNode", () => {
  it("uses NODETOOL_NODE, bundled runtime, or process.execPath under Node, refuses Electron without ELECTRON_RUN_AS_NODE, and gates ambient PATH", () => {
    const fs = createMockFs({
      executables: [
        "/custom/node",
        "/bundle/runtime/node",
        "/usr/local/bin/node",
        "/Applications/Nodetool.app/Contents/MacOS/Electron",
        "/path/bin/node"
      ],
      files: ["/nonexec/node"]
    });
    const common = {
      platform: "darwin" as const,
      isFile: fs.isFile,
      isExecutable: fs.isExecutable
    };

    // 1. NODETOOL_NODE env override wins
    expect(
      resolveSidecarNode({
        ...common,
        env: { NODETOOL_NODE: "/custom/node" },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toEqual({
      status: "found",
      source: "env",
      executable: "/custom/node",
      requiresRunAsNode: false
    });

    // 2. Relative or missing NODETOOL_NODE returns invalid (no fallthrough to process.execPath)
    expect(
      resolveSidecarNode({
        ...common,
        env: { NODETOOL_NODE: "node" },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });
    expect(
      resolveSidecarNode({
        ...common,
        env: { NODETOOL_NODE: "/nonexec/node" },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "not_executable"
    });

    // 3. Running under Node uses process.execPath when NODETOOL_NODE is unset
    expect(
      resolveSidecarNode({
        ...common,
        env: {},
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toEqual({
      status: "found",
      source: "process",
      executable: "/usr/local/bin/node",
      requiresRunAsNode: false
    });

    // 4. Running under Electron WITHOUT ELECTRON_RUN_AS_NODE refuses process.execPath and ignores ambient PATH by default
    expect(
      resolveSidecarNode({
        ...common,
        env: { PATH: "/path/bin" },
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Electron",
        versions: { node: "24.22.1", electron: "35.0.0" }
      })
    ).toMatchObject({
      status: "unavailable",
      reason: "electron_without_run_as_node"
    });

    // 5. Running under Electron WITH bundled runtime uses bundled Node
    expect(
      resolveSidecarNode({
        ...common,
        bundledBackendDir: "/bundle",
        env: {},
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Electron",
        versions: { node: "24.22.1", electron: "35.0.0" }
      })
    ).toEqual({
      status: "found",
      source: "managed-host",
      executable: "/bundle/runtime/node",
      requiresRunAsNode: false
    });

    // 6. Running under Electron WITH ELECTRON_RUN_AS_NODE=1 returns execPath with requiresRunAsNode: true
    expect(
      resolveSidecarNode({
        ...common,
        env: { ELECTRON_RUN_AS_NODE: "1" },
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Electron",
        versions: { node: "24.22.1", electron: "35.0.0" }
      })
    ).toEqual({
      status: "found",
      source: "process",
      executable: "/Applications/Nodetool.app/Contents/MacOS/Electron",
      requiresRunAsNode: true
    });

    // 7. Ambient PATH fallback works ONLY when allowPathFallback: true
    expect(
      resolveSidecarNode({
        ...common,
        env: { PATH: "/path/bin" },
        execPath: "/missing/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "unavailable",
      reason: "not_installed"
    });
    // 8. Rejects Electron executables passed via NODETOOL_NODE or explicitPath without ELECTRON_RUN_AS_NODE=1
    expect(
      resolveSidecarNode({
        ...common,
        env: { NODETOOL_NODE: "/Applications/Nodetool.app/Contents/MacOS/Electron" },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "env",
      reason: "invalid_override"
    });
    expect(
      resolveSidecarNode({
        ...common,
        explicitPath: "/Applications/Nodetool.app/Contents/MacOS/Electron",
        env: {},
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });
    expect(
      resolveSidecarNode({
        ...common,
        env: {
          NODETOOL_NODE: "/Applications/Nodetool.app/Contents/MacOS/Electron",
          ELECTRON_RUN_AS_NODE: "1"
        },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toEqual({
      status: "found",
      source: "env",
      executable: "/Applications/Nodetool.app/Contents/MacOS/Electron",
      requiresRunAsNode: true
    });

    // 9. Rejects relative NT_BUNDLED_BACKEND_DIR
    expect(
      resolveSidecarNode({
        ...common,
        env: { NT_BUNDLED_BACKEND_DIR: "./relative-bundle" },
        execPath: "/usr/local/bin/node",
        versions: { node: "24.22.1" }
      })
    ).toMatchObject({
      status: "invalid",
      source: "managed-host",
      reason: "invalid_override"
    });
  });
});

describe("ASTRA2-14: readConfiguredUserIdsReadOnly", () => {
  it("matches FileUserManager path precedence for configDir, usersFile, USERS_FILE, POSIX, and Windows defaults", () => {
    expect(resolveConfiguredUsersFilePath("/srv/nodetool-config")).toBe(
      join("/srv/nodetool-config", "users.json")
    );
    expect(resolveConfiguredUsersFilePath("")).toBeNull();
    expect(resolveConfiguredUsersFilePath("   ")).toBeNull();
    expect(resolveConfiguredUsersFilePath("/srv/bad\0dir")).toBeNull();

    expect(
      resolveConfiguredUsersFilePath({
        usersFile: "/custom/explicit-users.json",
        configDir: "/ignored/config",
        env: { USERS_FILE: "/ignored/env-users.json" }
      })
    ).toBe("/custom/explicit-users.json");

    expect(
      resolveConfiguredUsersFilePath({
        env: { USERS_FILE: "/data/users.json" },
        platform: "linux",
        home: "/home/alice"
      })
    ).toBe("/data/users.json");

    expect(
      resolveConfiguredUsersFilePath({
        env: {},
        platform: "darwin",
        home: "/Users/alice"
      })
    ).toBe("/Users/alice/.config/nodetool/users.json");

    expect(
      resolveConfiguredUsersFilePath({
        env: { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" },
        platform: "win32",
        home: "C:\\Users\\alice"
      })
    ).toBe("C:\\Users\\alice\\AppData\\Roaming\\nodetool\\users.json");

    expect(
      resolveConfiguredUsersFilePath({
        env: {},
        platform: "win32",
        home: "C:\\Users\\alice"
      })
    ).toBe("C:\\Users\\alice\\AppData\\Roaming\\nodetool\\users.json");
  });

  it("reads 0, 1, and 2+ users without creating directories or files and pairs with backend selection", async () => {
    const workRoot = await mkdtemp(join(tmpdir(), "native-services-users-"));
    tempDirs.push(workRoot);

    // 1. Missing directory / missing users.json -> known [] and NEVER creates the directory
    const nonexistentConfigDir = join(workRoot, "missing-config-dir");
    const missingResult = readConfiguredUserIdsReadOnly(nonexistentConfigDir);
    expect(missingResult).toEqual({ status: "known", userIds: [] });
    expect(existsSync(nonexistentConfigDir)).toBe(false);

    // 2. Existing users.json with 0 users
    const zeroDir = join(workRoot, "zero-users");
    await mkdir(zeroDir, { recursive: true });
    await writeFile(
      join(zeroDir, "users.json"),
      JSON.stringify({ version: "1.0", users: {} }, null, 2),
      "utf8"
    );
    const zeroResult = readConfiguredUserIdsReadOnly(zeroDir);
    expect(zeroResult).toEqual({ status: "known", userIds: [] });
    expect(
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: zeroResult.status === "known" ? zeroResult.userIds : [],
        configuredUsersStatus: zeroResult.status,
        daemonEnv: undefined,
        hasDaemonBinary: true
      })
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    // 3a. 1 user matching local owner "1" -> single-user daemon eligible
    const oneLocalDir = join(workRoot, "one-local-user");
    await mkdir(oneLocalDir, { recursive: true });
    await writeFile(
      join(oneLocalDir, "users.json"),
      JSON.stringify({
        version: "1.0",
        users: {
          local: {
            id: "1",
            username: "local",
            role: "admin",
            tokenHash: "a".repeat(64),
            createdAt: "2026-01-01T00:00:00.000Z"
          }
        }
      }),
      "utf8"
    );
    const oneLocalResult = readConfiguredUserIdsReadOnly(oneLocalDir);
    expect(oneLocalResult).toEqual({ status: "known", userIds: ["1"] });
    expect(
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: oneLocalResult.status === "known" ? oneLocalResult.userIds : [],
        configuredUsersStatus: oneLocalResult.status,
        daemonEnv: undefined,
        hasDaemonBinary: true
      })
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    // 3b. 1 non-local API user (FileUserManager format) -> multi_tenant_api_users -> sqlite
    const oneApiDir = join(workRoot, "one-api-user");
    await mkdir(oneApiDir, { recursive: true });
    await writeFile(
      join(oneApiDir, "users.json"),
      JSON.stringify({
        version: "1.0",
        users: {
          alice: {
            id: "user_alice_deadbeef",
            username: "alice",
            role: "user",
            tokenHash: "b".repeat(64),
            createdAt: "2026-01-01T00:00:00.000Z"
          }
        }
      }),
      "utf8"
    );
    const oneApiResult = readConfiguredUserIdsReadOnly(oneApiDir);
    expect(oneApiResult).toEqual({ status: "known", userIds: ["user_alice_deadbeef"] });
    expect(
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: oneApiResult.status === "known" ? oneApiResult.userIds : [],
        configuredUsersStatus: oneApiResult.status,
        daemonEnv: undefined,
        hasDaemonBinary: true
      })
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_api_users" });

    // 4. 2+ users in users.json -> multi_tenant_api_users -> sqlite even when daemon is installed
    const multiDir = join(workRoot, "multi-users");
    await mkdir(multiDir, { recursive: true });
    await writeFile(
      join(multiDir, "users.json"),
      JSON.stringify({
        version: "1.0",
        users: {
          alice: {
            id: "user_alice_11111111",
            username: "alice",
            role: "admin",
            tokenHash: "c".repeat(64),
            createdAt: "2026-01-01T00:00:00.000Z"
          },
          bob: {
            id: "user_bob_22222222",
            username: "bob",
            role: "user",
            tokenHash: "d".repeat(64),
            createdAt: "2026-01-02T00:00:00.000Z"
          }
        }
      }),
      "utf8"
    );
    const multiResult = readConfiguredUserIdsReadOnly(multiDir);
    expect(multiResult).toEqual({
      status: "known",
      userIds: ["user_alice_11111111", "user_bob_22222222"]
    });
    const multiEval = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      apiUserIds: multiResult.status === "known" ? multiResult.userIds : [],
      configuredUsersStatus: multiResult.status,
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true
    });
    expect(multiEval.installedEligibility.database).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_api_users"
    });
  });

  it("returns unknown on unreadable, malformed JSON, or invalid schema users.json", async () => {
    const workRoot = await mkdtemp(join(tmpdir(), "native-services-users-bad-"));
    tempDirs.push(workRoot);

    // 1. Malformed JSON -> unknown (invalid_json)
    const badJsonDir = join(workRoot, "bad-json");
    await mkdir(badJsonDir, { recursive: true });
    await writeFile(join(badJsonDir, "users.json"), "{not-valid-json", "utf8");
    const badJsonResult = readConfiguredUserIdsReadOnly(badJsonDir);
    expect(badJsonResult).toEqual({ status: "unknown", reason: "invalid_json" });

    // Pair unknown read result with evaluateBackendSelection -> never falsely claims daemon
    const evalUnknown = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      apiUserIds: [],
      configuredUsersStatus: badJsonResult.status,
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true
    });
    expect(evalUnknown.installedEligibility.database).toEqual({
      backend: "unknown",
      reason: "configured_users_unknown"
    });

    // 2. Invalid schema shapes -> unknown (invalid_schema)
    for (const badSchemaText of [
      "null",
      "[]",
      "{}",
      JSON.stringify({ version: "1.0", users: [] }),
      JSON.stringify({ version: "1.0", users: null }),
      JSON.stringify({ version: "1.0", users: { alice: null } }),
      JSON.stringify({ version: "1.0", users: { alice: {} } }),
      JSON.stringify({ version: "1.0", users: { alice: { id: "" } } }),
      JSON.stringify({ version: "1.0", users: { alice: { id: 42 } } })
    ]) {
      const schemaResult = readConfiguredUserIdsReadOnly({
        configDir: "/virtual/config",
        readFile: () => badSchemaText
      });
      expect(schemaResult).toEqual({ status: "unknown", reason: "invalid_schema" });
    }

    // 3. Unreadable users.json (directory at users.json path -> EISDIR, and simulated EACCES)
    const dirAsFileRoot = join(workRoot, "dir-as-users-json");
    await mkdir(join(dirAsFileRoot, "users.json"), { recursive: true });
    expect(readConfiguredUserIdsReadOnly(dirAsFileRoot)).toEqual({
      status: "unknown",
      reason: "unreadable"
    });

    expect(
      readConfiguredUserIdsReadOnly({
        configDir: "/virtual/config",
        readFile: () => {
          const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
          err.code = "EACCES";
          throw err;
        }
      })
    ).toEqual({ status: "unknown", reason: "unreadable" });

    // 4. Invalid path -> unknown (invalid_path)
    expect(readConfiguredUserIdsReadOnly("")).toEqual({
      status: "unknown",
      reason: "invalid_path"
    });
  });
});
