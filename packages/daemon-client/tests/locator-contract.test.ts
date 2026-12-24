// PR1 locator contract characterization fixture for @nodetool-ai/daemon-client.
// Freezes current behavior of daemonBinary(), daemonBundledBinary(),
// daemonPackageDir(), daemonPlatformPackageName(), discoverOptionalNativeRuntime(),
// and companion-asset coupling before PR2 migrates locator internals onto
// @nodetool-ai/native-services/locator (OP-ARCH-1, OP-ARCH-9, OP-ARCH-27, CA-ARCH-3).

import { describe, expect, it } from "vitest";

import {
  daemonBinary,
  daemonBundledBinary,
  daemonLaunchEnv,
  daemonPackageDir,
  daemonPlatformPackageName,
  discoverOptionalNativeRuntime,
  type DaemonBinaryOptions
} from "../src/launch.js";

describe("PR1 daemon-client locator contract fixture", () => {
  it.each([
    ["darwin", "arm64", "@nodetool-ai/daemon-darwin-arm64"],
    ["darwin", "x64", "@nodetool-ai/daemon-darwin-x64"],
    ["linux", "arm64", "@nodetool-ai/daemon-linux-arm64"],
    ["linux", "x64", "@nodetool-ai/daemon-linux-x64"],
    ["win32", "x64", "@nodetool-ai/daemon-win32-x64"]
  ] as const)("maps published target %s-%s to %s", (platform, arch, expected) => {
    expect(daemonPlatformPackageName(platform, arch)).toBe(expected);
  });

  it("daemonPackageDir delegates to platform package resolution and returns null when absent", () => {
    const resolved = daemonPackageDir("linux", "arm64", (name) =>
      name === "@nodetool-ai/daemon-linux-arm64" ? "/opt/nm/@nodetool-ai/daemon-linux-arm64" : null
    );
    expect(resolved).toBe("/opt/nm/@nodetool-ai/daemon-linux-arm64");
    expect(daemonPackageDir("linux", "arm64", () => null)).toBeNull();
  });

  describe("daemonBinary() candidate precedence and override contract", () => {
    interface BinaryContractCase {
      readonly name: string;
      readonly daemonPath?: string;
      readonly platform: NodeJS.Platform;
      readonly arch: string;
      readonly execPath: string;
      readonly env: NodeJS.ProcessEnv;
      readonly existingFiles: readonly string[];
      readonly packageDirs?: Readonly<Record<string, string>>;
      readonly expected: string | null;
    }

    const cases: readonly BinaryContractCase[] = [
      {
        name: "existing explicit daemonPath wins over env, sibling, Helpers, npm, and installed app",
        daemonPath: "/explicit/nodetool-daemon",
        platform: "darwin",
        arch: "arm64",
        execPath: "/app/Contents/MacOS/node",
        env: { NODETOOL_DAEMON_PATH: "/env/nodetool-daemon", HOME: "/Users/alice" },
        existingFiles: [
          "/explicit/nodetool-daemon",
          "/env/nodetool-daemon",
          "/app/Contents/MacOS/nodetool-daemon",
          "/app/Contents/Helpers/nodetool-daemon",
          "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/explicit/nodetool-daemon"
      },
      {
        name: "existing NODETOOL_DAEMON_PATH env override wins over sibling, Helpers, npm, and installed app",
        platform: "darwin",
        arch: "arm64",
        execPath: "/app/Contents/MacOS/node",
        env: { NODETOOL_DAEMON_PATH: "/env/custom-daemon", HOME: "/Users/alice" },
        existingFiles: [
          "/env/custom-daemon",
          "/app/Contents/MacOS/nodetool-daemon",
          "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/env/custom-daemon"
      },
      {
        name: "empty NODETOOL_DAEMON_PATH falls through to candidate search",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/local/bin/node",
        env: { NODETOOL_DAEMON_PATH: "" },
        existingFiles: ["/nm/@nodetool-ai/daemon-linux-x64/bin/nodetool-daemon"],
        packageDirs: { "@nodetool-ai/daemon-linux-x64": "/nm/@nodetool-ai/daemon-linux-x64" },
        expected: "/nm/@nodetool-ai/daemon-linux-x64/bin/nodetool-daemon"
      },
      {
        name: "sibling next to execPath wins over macOS Helpers, npm package, and installed app",
        platform: "darwin",
        arch: "arm64",
        execPath: "/app/Contents/MacOS/nodetool",
        env: { HOME: "/Users/alice" },
        existingFiles: [
          "/app/Contents/MacOS/nodetool-daemon",
          "/app/Contents/Helpers/nodetool-daemon",
          "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/app/Contents/MacOS/nodetool-daemon"
      },
      {
        name: "macOS ../Helpers beats npm package and installed /Applications/Nodetool.app",
        platform: "darwin",
        arch: "arm64",
        execPath: "/app/Contents/MacOS/nodetool",
        env: { HOME: "/Users/alice" },
        existingFiles: [
          "/app/Contents/Helpers/nodetool-daemon",
          "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/app/Contents/Helpers/nodetool-daemon"
      },
      {
        name: "npm platform package bin/ beats installed /Applications/Nodetool.app and ~/Applications/Nodetool.app (npm-first order)",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: { HOME: "/Users/alice" },
        existingFiles: [
          "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
          "/nm/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
          "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon"
      },
      {
        name: "npm platform package root fallback beats installed /Applications/Nodetool.app",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: { HOME: "/Users/alice" },
        existingFiles: [
          "/nm/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/nm/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon"
      },
      {
        name: "installed /Applications/Nodetool.app beats ~/Applications/Nodetool.app when npm package is absent",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: { HOME: "/Users/alice" },
        existingFiles: [
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
          "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        expected: "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
      },
      {
        name: "installed ~/Applications/Nodetool.app is used when /Applications is absent and HOME is set",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: { HOME: "/Users/alice" },
        existingFiles: ["/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"],
        expected: "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
      },
      {
        name: "macOS ~/Applications fallback is skipped when HOME is unset",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: {},
        existingFiles: ["/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"],
        expected: null
      },
      {
        name: "NODETOOL_DAEMON=0 does NOT suppress daemonBinary() (backend selection is separate from discovery)",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/local/bin/node",
        env: { NODETOOL_DAEMON: "0", HOME: "/Users/alice" },
        existingFiles: ["/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon"],
        packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
        expected: "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon"
      },
      {
        name: "linux skips macOS Helpers and /Applications candidates",
        platform: "linux",
        arch: "x64",
        execPath: "/app/Contents/MacOS/node",
        env: { HOME: "/home/alice" },
        existingFiles: [
          "/app/Contents/Helpers/nodetool-daemon",
          "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon",
          "/home/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
        ],
        expected: null
      },
      {
        name: "linux-arm64 resolves published @nodetool-ai/daemon-linux-arm64 package",
        platform: "linux",
        arch: "arm64",
        execPath: "/usr/bin/node",
        env: {},
        existingFiles: ["/nm/@nodetool-ai/daemon-linux-arm64/bin/nodetool-daemon"],
        packageDirs: { "@nodetool-ai/daemon-linux-arm64": "/nm/@nodetool-ai/daemon-linux-arm64" },
        expected: "/nm/@nodetool-ai/daemon-linux-arm64/bin/nodetool-daemon"
      },
      {
        name: "win32 resolves .exe sibling before npm package and skips macOS Helpers",
        platform: "win32",
        arch: "x64",
        execPath: "C:\\Program Files\\NodeTool\\node.exe",
        env: {},
        existingFiles: [
          "C:\\Program Files\\NodeTool\\nodetool-daemon.exe",
          "C:\\nm\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe"
        ],
        packageDirs: { "@nodetool-ai/daemon-win32-x64": "C:\\nm\\@nodetool-ai\\daemon-win32-x64" },
        expected: "C:\\Program Files\\NodeTool\\nodetool-daemon.exe"
      },
      {
        name: "win32 resolves npm package bin/nodetool-daemon.exe when sibling is absent",
        platform: "win32",
        arch: "x64",
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        env: {},
        existingFiles: ["C:\\nm\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe"],
        packageDirs: { "@nodetool-ai/daemon-win32-x64": "C:\\nm\\@nodetool-ai\\daemon-win32-x64" },
        expected: "C:\\nm\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe"
      }
    ];

    it.each(cases)("$name", (tc) => {
      const files = new Set(tc.existingFiles);
      const opts: DaemonBinaryOptions = {
        platform: tc.platform,
        arch: tc.arch,
        execPath: tc.execPath,
        env: tc.env,
        exists: (path) => files.has(path),
        resolvePackageDir: (name) => tc.packageDirs?.[name] ?? null
      };
      expect(daemonBinary(tc.daemonPath, opts)).toBe(tc.expected);
    });

    // Legacy unchecked-override baseline: PR2 replaces ONLY this describe block with strict fail-closed validation.
    describe("legacy PR1 override behavior (superseded by strict locator in PR2)", () => {
      const legacyCases: readonly BinaryContractCase[] = [
        {
          name: "explicit daemonPath wins without checking existence",
          daemonPath: "/explicit/nonexistent/nodetool-daemon",
          platform: "darwin",
          arch: "arm64",
          execPath: "/app/Contents/MacOS/node",
          env: { NODETOOL_DAEMON_PATH: "/env/nodetool-daemon", HOME: "/Users/alice" },
          existingFiles: [
            "/app/Contents/MacOS/nodetool-daemon",
            "/app/Contents/Helpers/nodetool-daemon",
            "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
            "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
          ],
          packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
          expected: "/explicit/nonexistent/nodetool-daemon"
        },
        {
          name: "NODETOOL_DAEMON_PATH env override wins over sibling, Helpers, npm, and installed app without existence check",
          platform: "darwin",
          arch: "arm64",
          execPath: "/app/Contents/MacOS/node",
          env: { NODETOOL_DAEMON_PATH: "/env/custom-daemon", HOME: "/Users/alice" },
          existingFiles: [
            "/app/Contents/MacOS/nodetool-daemon",
            "/nm/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon",
            "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
          ],
          packageDirs: { "@nodetool-ai/daemon-darwin-arm64": "/nm/@nodetool-ai/daemon-darwin-arm64" },
          expected: "/env/custom-daemon"
        }
      ];

      it.each(legacyCases)("$name", (tc) => {
        const files = new Set(tc.existingFiles);
        const opts: DaemonBinaryOptions = {
          platform: tc.platform,
          arch: tc.arch,
          execPath: tc.execPath,
          env: tc.env,
          exists: (path) => files.has(path),
          resolvePackageDir: (name) => tc.packageDirs?.[name] ?? null
        };
        expect(daemonBinary(tc.daemonPath, opts)).toBe(tc.expected);
      });
    });
  });

  describe("daemonBundledBinary() companion executables", () => {
    it.each([
      ["nodetool-daemon", "darwin", "arm64", "nodetool-daemon"],
      ["nodetool-scheduler", "linux", "x64", "nodetool-scheduler"],
      ["nodetool-migrate", "linux", "arm64", "nodetool-migrate"],
      ["nodetool-realtime", "win32", "x64", "nodetool-realtime.exe"],
      ["nodetool-mcp-relay", "win32", "x64", "nodetool-mcp-relay.exe"]
    ] as const)("locates %s in bin/ before package root on %s-%s", (baseName, platform, arch, exeName) => {
      const sep = platform === "win32" ? "\\" : "/";
      const pkgDir = platform === "win32"
        ? `C:\\nm\\@nodetool-ai\\daemon-${platform}-${arch}`
        : `/nm/@nodetool-ai/daemon-${platform}-${arch}`;
      const inBin = `${pkgDir}${sep}bin${sep}${exeName}`;
      const atRoot = `${pkgDir}${sep}${exeName}`;
      const files = new Set([inBin, atRoot]);

      const resolvePackageDir = (name: string): string | null =>
        name === `@nodetool-ai/daemon-${platform}-${arch}` ? pkgDir : null;

      expect(
        daemonBundledBinary(baseName, { platform, arch, exists: (p) => files.has(p), resolvePackageDir })
      ).toBe(inBin);

      files.delete(inBin);
      expect(
        daemonBundledBinary(baseName, { platform, arch, exists: (p) => files.has(p), resolvePackageDir })
      ).toBe(atRoot);

      files.delete(atRoot);
      expect(
        daemonBundledBinary(baseName, { platform, arch, exists: (p) => files.has(p), resolvePackageDir })
      ).toBeNull();
    });
  });

  describe("discoverOptionalNativeRuntime() companion assets and per-family linux-arm64 contract", () => {
    it("prefers host modules/guest.bin -> host modules/guest.js -> platform bin/guest.{bin,js} -> platform bin/modules/guest.{bin,js}", () => {
      const hostDir = "/nm/@nodetool-ai/native-runtime";
      const platformDir = "/nm/@nodetool-ai/native-runtime-linux-x64";
      const runner = `${platformDir}/bin/nodetool-graph-runner`;
      const guestOrder = [
        `${hostDir}/modules/guest.bin`,
        `${hostDir}/modules/guest.js`,
        `${platformDir}/bin/guest.bin`,
        `${platformDir}/bin/guest.js`,
        `${platformDir}/bin/modules/guest.bin`,
        `${platformDir}/bin/modules/guest.js`
      ];
      const files = new Set([runner, ...guestOrder]);
      const resolvePackageDir = (name: string): string | null => {
        if (name === "@nodetool-ai/native-runtime") return hostDir;
        if (name === "@nodetool-ai/native-runtime-linux-x64") return platformDir;
        return null;
      };

      for (const expectedGuest of guestOrder) {
        expect(
          discoverOptionalNativeRuntime({
            platform: "linux",
            arch: "x64",
            exists: (p) => files.has(p),
            resolvePackageDir
          })
        ).toEqual({ graphRunner: runner, guestBundle: expectedGuest });
        files.delete(expectedGuest);
      }

      // Runner present without any companion guest bundle returns graphRunner + null guestBundle.
      expect(
        discoverOptionalNativeRuntime({
          platform: "linux",
          arch: "x64",
          exists: (p) => files.has(p),
          resolvePackageDir
        })
      ).toEqual({ graphRunner: runner, guestBundle: null });
    });

    it("falls back to platform package root for nodetool-graph-runner when bin/ is absent", () => {
      const platformDir = "/nm/@nodetool-ai/native-runtime-darwin-x64";
      const rootRunner = `${platformDir}/nodetool-graph-runner`;
      expect(
        discoverOptionalNativeRuntime({
          platform: "darwin",
          arch: "x64",
          exists: (p) => p === rootRunner,
          resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-darwin-x64" ? platformDir : null)
        })
      ).toEqual({ graphRunner: rootRunner, guestBundle: null });
    });

    it("on linux-arm64: daemon resolves while native-runtime runner is unavailable and daemonLaunchEnv injects no orphaned guest bundle", () => {
      const daemonPkgDir = "/nm/@nodetool-ai/daemon-linux-arm64";
      const daemonBin = `${daemonPkgDir}/bin/nodetool-daemon`;
      const hostNativeDir = "/nm/@nodetool-ai/native-runtime";
      const hostGuestJs = `${hostNativeDir}/modules/guest.js`;
      const files = new Set([daemonBin, hostGuestJs]);
      const resolvePackageDir = (name: string): string | null => {
        if (name === "@nodetool-ai/daemon-linux-arm64") return daemonPkgDir;
        if (name === "@nodetool-ai/native-runtime") return hostNativeDir;
        // @nodetool-ai/native-runtime-linux-arm64 is unpublished
        return null;
      };

      expect(
        daemonBinary(undefined, {
          platform: "linux",
          arch: "arm64",
          execPath: "/usr/bin/node",
          env: {},
          exists: (p) => files.has(p),
          resolvePackageDir
        })
      ).toBe(daemonBin);

      expect(
        discoverOptionalNativeRuntime({
          platform: "linux",
          arch: "arm64",
          exists: (p) => files.has(p),
          resolvePackageDir
        })
      ).toEqual({ graphRunner: null, guestBundle: hostGuestJs });

      // Never inject orphaned NODETOOL_GUEST_BUNDLE when platform graph-runner is absent.
      expect(
        daemonLaunchEnv([], {
          platform: "linux",
          arch: "arm64",
          daemonPath: daemonBin,
          env: { PATH: "/usr/bin" },
          exists: (p) => files.has(p),
          resolvePackageDir
        })
      ).toEqual({ PATH: "/usr/bin" });
    });
  });
});
