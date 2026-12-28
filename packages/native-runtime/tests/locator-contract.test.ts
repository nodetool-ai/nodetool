import { describe, expect, it } from "vitest";
import {
  graphRunnerBinary,
  graphRunnerGuestBundle,
  isGraphRunnerAvailable,
  isSupportedNativeRuntimePlatform,
  nativeRuntimePlatformPackageName,
  resolveGraphRunnerRuntime,
  SUPPORTED_NATIVE_RUNTIME_PLATFORMS,
  type NativeRuntimeBinaryOptions
} from "../src/index.js";

describe("native-runtime locator contract fixture", () => {
  describe("platform support matrix", () => {
    it.each([
      {
        platform: "darwin" as const,
        arch: "arm64",
        supported: true,
        packageName: "@nodetool-ai/native-runtime-darwin-arm64"
      },
      {
        platform: "darwin" as const,
        arch: "x64",
        supported: true,
        packageName: "@nodetool-ai/native-runtime-darwin-x64"
      },
      {
        platform: "linux" as const,
        arch: "x64",
        supported: true,
        packageName: "@nodetool-ai/native-runtime-linux-x64"
      },
      {
        platform: "win32" as const,
        arch: "x64",
        supported: true,
        packageName: "@nodetool-ai/native-runtime-win32-x64"
      },
      {
        platform: "linux" as const,
        arch: "arm64",
        supported: false,
        packageName: "@nodetool-ai/native-runtime-linux-arm64"
      },
      {
        platform: "win32" as const,
        arch: "arm64",
        supported: false,
        packageName: "@nodetool-ai/native-runtime-win32-arm64"
      },
      {
        platform: "linux" as const,
        arch: "ia32",
        supported: false,
        packageName: "@nodetool-ai/native-runtime-linux-ia32"
      },
      {
        platform: "freebsd" as const,
        arch: "x64",
        supported: false,
        packageName: "@nodetool-ai/native-runtime-freebsd-x64"
      }
    ])(
      "$platform-$arch -> supported=$supported ($packageName)",
      ({ platform, arch, supported, packageName }) => {
        expect(isSupportedNativeRuntimePlatform(platform, arch)).toBe(supported);
        expect(nativeRuntimePlatformPackageName(platform, arch)).toBe(packageName);
      }
    );

    it("freezes the exact four supported native-runtime targets excluding linux-arm64", () => {
      expect(SUPPORTED_NATIVE_RUNTIME_PLATFORMS).toEqual([
        "darwin-arm64",
        "darwin-x64",
        "linux-x64",
        "win32-x64"
      ]);
      expect(SUPPORTED_NATIVE_RUNTIME_PLATFORMS).not.toContain("linux-arm64");
    });
  });

  describe("graphRunnerBinary() precedence and env overrides", () => {
    const pkgLinuxX64 = "/nm/@nodetool-ai/native-runtime-linux-x64";
    const pkgDarwinArm64 = "/nm/@nodetool-ai/native-runtime-darwin-arm64";
    const pkgWin32X64 = "C:\\nm\\@nodetool-ai\\native-runtime-win32-x64";

    it.each<{
      name: string;
      explicitPath?: string;
      platform: NodeJS.Platform;
      arch: string;
      execPath: string;
      env?: NodeJS.ProcessEnv;
      files: readonly string[];
      packages?: Readonly<Record<string, string>>;
      expected: string | null;
    }>([
      {
        name: "existing explicit path beats env and installed binaries",
        explicitPath: "  /explicit/nodetool-graph-runner  ",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        env: {
          NODETOOL_GRAPH_RUNNER_PATH: "/env/primary",
          NODETOOL_GRAPH_RUNNER: "/env/legacy"
        },
        files: [
          "/explicit/nodetool-graph-runner",
          "/env/primary",
          "/env/legacy",
          `${pkgLinuxX64}/bin/nodetool-graph-runner`
        ],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: "/explicit/nodetool-graph-runner"
      },
      {
        name: "existing NODETOOL_GRAPH_RUNNER_PATH beats legacy NODETOOL_GRAPH_RUNNER",
        explicitPath: "   ",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        env: {
          NODETOOL_GRAPH_RUNNER_PATH: " /env/primary ",
          NODETOOL_GRAPH_RUNNER: "/env/legacy"
        },
        files: ["/env/primary", "/env/legacy"],
        expected: "/env/primary"
      },
      {
        name: "falls back to existing legacy NODETOOL_GRAPH_RUNNER when primary env is blank",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        env: {
          NODETOOL_GRAPH_RUNNER_PATH: "   ",
          NODETOOL_GRAPH_RUNNER: " /env/legacy "
        },
        files: ["/env/legacy"],
        expected: "/env/legacy"
      },
      {
        name: "finds runner beside execPath before macOS Helpers and npm package",
        platform: "darwin",
        arch: "arm64",
        execPath: "/Applications/Nodetool.app/Contents/MacOS/node",
        files: [
          "/Applications/Nodetool.app/Contents/MacOS/nodetool-graph-runner",
          "/Applications/Nodetool.app/Contents/Helpers/nodetool-graph-runner",
          `${pkgDarwinArm64}/bin/nodetool-graph-runner`
        ],
        packages: { "@nodetool-ai/native-runtime-darwin-arm64": pkgDarwinArm64 },
        expected: "/Applications/Nodetool.app/Contents/MacOS/nodetool-graph-runner"
      },
      {
        name: "finds macOS ../Helpers runner before npm package when absent beside execPath",
        platform: "darwin",
        arch: "arm64",
        execPath: "/Applications/Nodetool.app/Contents/MacOS/node",
        files: [
          "/Applications/Nodetool.app/Contents/Helpers/nodetool-graph-runner",
          `${pkgDarwinArm64}/bin/nodetool-graph-runner`
        ],
        packages: { "@nodetool-ai/native-runtime-darwin-arm64": pkgDarwinArm64 },
        expected: "/Applications/Nodetool.app/Contents/Helpers/nodetool-graph-runner"
      },
      {
        name: "skips ../Helpers on linux and resolves npm package bin/",
        platform: "linux",
        arch: "x64",
        execPath: "/opt/app/bin/node",
        files: [
          "/opt/app/Helpers/nodetool-graph-runner",
          `${pkgLinuxX64}/bin/nodetool-graph-runner`
        ],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: `${pkgLinuxX64}/bin/nodetool-graph-runner`
      },
      {
        name: "falls back to npm package root when bin/ executable is missing",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        files: [`${pkgLinuxX64}/nodetool-graph-runner`],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: `${pkgLinuxX64}/nodetool-graph-runner`
      },
      {
        name: "uses .exe suffix on win32-x64",
        platform: "win32",
        arch: "x64",
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        files: [`${pkgWin32X64}\\bin\\nodetool-graph-runner.exe`],
        packages: { "@nodetool-ai/native-runtime-win32-x64": pkgWin32X64 },
        expected: `${pkgWin32X64}\\bin\\nodetool-graph-runner.exe`
      },
      {
        name: "returns null on unsupported linux-arm64 when no package or override exists",
        platform: "linux",
        arch: "arm64",
        execPath: "/usr/bin/node",
        files: [],
        expected: null
      },
      {
        name: "still honors existing env override on unsupported linux-arm64",
        platform: "linux",
        arch: "arm64",
        execPath: "/usr/bin/node",
        env: { NODETOOL_GRAPH_RUNNER_PATH: "/custom/arm64/nodetool-graph-runner" },
        files: ["/custom/arm64/nodetool-graph-runner"],
        expected: "/custom/arm64/nodetool-graph-runner"
      }
    ])("$name", ({ explicitPath, platform, arch, execPath, env, files, packages, expected }) => {
      const fileSet = new Set(files);
      const options: NativeRuntimeBinaryOptions = {
        platform,
        arch,
        execPath,
        env: env ?? {},
        exists: (p) => fileSet.has(p),
        resolvePackageDir: (name) => packages?.[name] ?? null
      };
      expect(graphRunnerBinary(explicitPath, options)).toBe(expected);
    });
  });

  describe("graphRunnerGuestBundle() precedence, companion assets, and env overrides", () => {
    const hostRoot = "/nm/@nodetool-ai/native-runtime";
    const pkgLinuxX64 = "/nm/@nodetool-ai/native-runtime-linux-x64";

    it.each<{
      name: string;
      explicitPath?: string;
      platform: NodeJS.Platform;
      arch: string;
      execPath: string;
      runnerPath?: string;
      packageRoot?: string;
      env?: NodeJS.ProcessEnv;
      files: readonly string[];
      packages?: Readonly<Record<string, string>>;
      expected: string | null;
    }>([
      {
        name: "existing explicit guest path beats NODETOOL_GUEST_BUNDLE and host package",
        explicitPath: " /explicit/guest.bin ",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        env: { NODETOOL_GUEST_BUNDLE: "/env/guest.js" },
        files: ["/explicit/guest.bin", "/env/guest.js", `${hostRoot}/modules/guest.bin`],
        expected: "/explicit/guest.bin"
      },
      {
        name: "existing NODETOOL_GUEST_BUNDLE beats adjacent and host package assets",
        explicitPath: "  ",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: "/custom/nodetool-graph-runner",
        env: { NODETOOL_GUEST_BUNDLE: " /env/guest.js " },
        files: ["/env/guest.js", "/custom/guest.bin", `${hostRoot}/modules/guest.bin`],
        expected: "/env/guest.js"
      },
      {
        name: "custom runner outside npm package prefers adjacent guest.bin before host modules/",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: "/dev/build/nodetool-graph-runner",
        files: [
          "/dev/build/guest.bin",
          "/dev/build/guest.js",
          `${hostRoot}/modules/guest.bin`
        ],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: "/dev/build/guest.bin"
      },
      {
        name: "custom macOS app runner checks ../Resources/guest.bin and guest.js",
        platform: "darwin",
        arch: "arm64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: "/Applications/Nodetool.app/Contents/Helpers/nodetool-graph-runner",
        files: [
          "/Applications/Nodetool.app/Contents/Resources/guest.js",
          `${hostRoot}/modules/guest.js`
        ],
        expected: "/Applications/Nodetool.app/Contents/Resources/guest.js"
      },
      {
        name: "npm platform package runner prefers host @nodetool-ai/native-runtime/modules/ over platform bin/",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: `${pkgLinuxX64}/bin/nodetool-graph-runner`,
        files: [
          `${pkgLinuxX64}/bin/guest.bin`,
          `${hostRoot}/modules/guest.js`
        ],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: `${hostRoot}/modules/guest.js`
      },
      {
        name: "falls back to platform package bin/guest.bin then bin/modules/guest.js when host guest is missing",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: "/missing-host",
        files: [`${pkgLinuxX64}/bin/modules/guest.js`],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: `${pkgLinuxX64}/bin/modules/guest.js`
      },
      {
        name: "falls back to execPath sibling modules/guest.js when packages have no guest",
        platform: "linux",
        arch: "x64",
        execPath: "/opt/nodetool/node",
        packageRoot: "/missing-host",
        files: ["/opt/nodetool/modules/guest.js"],
        expected: "/opt/nodetool/modules/guest.js"
      },
      {
        name: "returns null when all guest assets are missing",
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: `${pkgLinuxX64}/bin/nodetool-graph-runner`,
        files: [`${pkgLinuxX64}/bin/nodetool-graph-runner`],
        packages: { "@nodetool-ai/native-runtime-linux-x64": pkgLinuxX64 },
        expected: null
      }
    ])(
      "$name",
      ({
        explicitPath,
        platform,
        arch,
        execPath,
        runnerPath,
        packageRoot,
        env,
        files,
        packages,
        expected
      }) => {
        const fileSet = new Set(files);
        const options: NativeRuntimeBinaryOptions = {
          platform,
          arch,
          execPath,
          runnerPath,
          packageRoot,
          env: env ?? {},
          exists: (p) => fileSet.has(p),
          resolvePackageDir: (name) => packages?.[name] ?? null
        };
        expect(graphRunnerGuestBundle(explicitPath, options)).toBe(expected);
      }
    );

    it("marks runtime unavailable when either runner binary or companion guest bundle is missing", () => {
      const files = new Set<string>([`${pkgLinuxX64}/bin/nodetool-graph-runner`]);
      const locatorOptions: NativeRuntimeBinaryOptions = {
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        env: {},
        exists: (p) => files.has(p),
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/native-runtime-linux-x64" ? pkgLinuxX64 : null
      };

      expect(resolveGraphRunnerRuntime({ locatorOptions })).toEqual({
        binary: `${pkgLinuxX64}/bin/nodetool-graph-runner`,
        guestBundle: null
      });
      expect(isGraphRunnerAvailable({ locatorOptions })).toBe(false);

      files.clear();
      files.add(`${hostRoot}/modules/guest.js`);
      expect(resolveGraphRunnerRuntime({ locatorOptions })).toEqual({
        binary: null,
        guestBundle: `${hostRoot}/modules/guest.js`
      });
      expect(isGraphRunnerAvailable({ locatorOptions })).toBe(false);
    });
  });

  // Strict fail-closed override validation (PR2 D1/F3/ASTRA-2/SOL-3).
  describe("legacy PR1 override behavior (superseded by strict locator in PR2)", () => {
    const hostRoot = "/nm/@nodetool-ai/native-runtime";
    const pkgLinuxX64 = "/nm/@nodetool-ai/native-runtime-linux-x64";

    it("graphRunnerBinary() fails closed on nonexistent, relative, bare, and non-executable overrides", () => {
      const baseOptions: NativeRuntimeBinaryOptions = {
        platform: "linux",
        arch: "x64",
        execPath: "/usr/bin/node",
        env: {},
        exists: (p) => p === `${pkgLinuxX64}/bin/nodetool-graph-runner`,
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/native-runtime-linux-x64" ? pkgLinuxX64 : null
      };

      expect(
        graphRunnerBinary("  /explicit/missing-runner  ", {
          ...baseOptions,
          env: {
            NODETOOL_GRAPH_RUNNER_PATH: "/env/primary",
            NODETOOL_GRAPH_RUNNER: "/env/legacy"
          }
        })
      ).toBeNull();

      expect(
        graphRunnerBinary("./relative-runner", {
          ...baseOptions,
          exists: () => true
        })
      ).toBeNull();

      expect(
        graphRunnerBinary("nodetool-graph-runner", {
          ...baseOptions,
          exists: () => true
        })
      ).toBeNull();

      expect(
        graphRunnerBinary("   ", {
          ...baseOptions,
          env: {
            NODETOOL_GRAPH_RUNNER_PATH: " /env/missing-primary ",
            NODETOOL_GRAPH_RUNNER: "/env/legacy"
          }
        })
      ).toBeNull();

      expect(
        graphRunnerBinary(undefined, {
          ...baseOptions,
          exists: (p) => p === "./decoy-runner" || p === `${pkgLinuxX64}/bin/nodetool-graph-runner`,
          env: {
            NODETOOL_GRAPH_RUNNER_PATH: "./decoy-runner"
          }
        })
      ).toBeNull();

      expect(
        graphRunnerBinary(undefined, {
          ...baseOptions,
          exists: (p) => p === "nodetool-graph-runner" || p === `${pkgLinuxX64}/bin/nodetool-graph-runner`,
          env: {
            NODETOOL_GRAPH_RUNNER_PATH: "   ",
            NODETOOL_GRAPH_RUNNER: "nodetool-graph-runner"
          }
        })
      ).toBeNull();

      expect(
        graphRunnerBinary(undefined, {
          ...baseOptions,
          arch: "arm64",
          exists: () => false,
          resolvePackageDir: () => null,
          env: { NODETOOL_GRAPH_RUNNER_PATH: "/custom/arm64/nodetool-graph-runner" }
        })
      ).toBeNull();
    });

    it("graphRunnerGuestBundle() fails closed on nonexistent, relative, and bare overrides", () => {
      expect(
        graphRunnerGuestBundle(" /explicit/missing-guest.bin ", {
          platform: "linux",
          arch: "x64",
          execPath: "/usr/bin/node",
          packageRoot: hostRoot,
          env: { NODETOOL_GUEST_BUNDLE: "/env/guest.js" },
          exists: (p) => p === "/env/guest.js" || p === `${hostRoot}/modules/guest.bin`,
          resolvePackageDir: () => null
        })
      ).toBeNull();

      expect(
        graphRunnerGuestBundle("./relative-guest.js", {
          platform: "linux",
          arch: "x64",
          execPath: "/usr/bin/node",
          packageRoot: hostRoot,
          exists: () => true,
          resolvePackageDir: () => null
        })
      ).toBeNull();

      expect(
        graphRunnerGuestBundle("  ", {
          platform: "linux",
          arch: "x64",
          execPath: "/usr/bin/node",
          packageRoot: hostRoot,
          runnerPath: "/custom/nodetool-graph-runner",
          env: { NODETOOL_GUEST_BUNDLE: " /env/missing-guest.js " },
          exists: (p) => p === "/custom/guest.bin" || p === `${hostRoot}/modules/guest.bin`,
          resolvePackageDir: () => null
        })
      ).toBeNull();

      expect(
        graphRunnerGuestBundle(undefined, {
          platform: "linux",
          arch: "x64",
          execPath: "/usr/bin/node",
          packageRoot: hostRoot,
          env: { NODETOOL_GUEST_BUNDLE: "./relative-env-guest.js" },
          exists: () => true,
          resolvePackageDir: () => null
        })
      ).toBeNull();

      expect(
        graphRunnerGuestBundle(undefined, {
          platform: "linux",
          arch: "x64",
          execPath: "/usr/bin/node",
          packageRoot: hostRoot,
          env: { NODETOOL_GUEST_BUNDLE: "guest.js" },
          exists: () => true,
          resolvePackageDir: () => null
        })
      ).toBeNull();
    });
  });
});
