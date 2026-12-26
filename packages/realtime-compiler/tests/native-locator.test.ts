import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  REALTIME_EXECUTABLE_NAME,
  RealtimeBinaryInvalidError,
  RealtimeBinaryNotFoundError,
  realtimeBinary,
  realtimePlatformPackageName,
  requireRealtimeBinary,
  resolveRealtimeService
} from "../src/native.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("realtimeBinary", () => {
  it("computes the platform package name", () => {
    expect(realtimePlatformPackageName("darwin", "arm64")).toBe("@nodetool-ai/daemon-darwin-arm64");
    expect(realtimePlatformPackageName("darwin", "x64")).toBe("@nodetool-ai/daemon-darwin-x64");
    expect(realtimePlatformPackageName("linux", "x64")).toBe("@nodetool-ai/daemon-linux-x64");
    expect(realtimePlatformPackageName("linux", "arm64")).toBe("@nodetool-ai/daemon-linux-arm64");
    expect(realtimePlatformPackageName("win32", "x64")).toBe("@nodetool-ai/daemon-win32-x64");
    expect(REALTIME_EXECUTABLE_NAME).toBe(
      process.platform === "win32" ? "nodetool-realtime.exe" : "nodetool-realtime"
    );
  });

  it("resolves explicit, env, sibling, macOS Helpers, and platform package paths in order and fails closed on invalid overrides", () => {
    const existing = new Set<string>([
      "/explicit/rt",
      "/env/rt",
      "/app/Contents/MacOS/nodetool-realtime",
      "/app/Contents/Helpers/nodetool-realtime",
      "/pkg/package.json",
      "/pkg/bin/nodetool-realtime"
    ]);
    const baseOptions = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/app/Contents/MacOS/node",
      env: {},
      exists: (p: string) => existing.has(p),
      readFile: (p: string) => {
        if (p === "/pkg/package.json") {
          return JSON.stringify({ name: "@nodetool-ai/daemon-darwin-arm64", version: "0.8.21" });
        }
        throw new Error(`ENOENT: ${p}`);
      },
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? "/pkg" : null
    };

    expect(
      realtimeBinary("/explicit/rt", {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: "/env/rt" }
      })
    ).toBe("/explicit/rt");
    expect(
      realtimeBinary("   ", {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: " /env/rt " }
      })
    ).toBe("/env/rt");
    expect(realtimeBinary(undefined, baseOptions)).toBe("/app/Contents/MacOS/nodetool-realtime");

    existing.delete("/app/Contents/MacOS/nodetool-realtime");
    expect(realtimeBinary(undefined, baseOptions)).toBe("/app/Contents/Helpers/nodetool-realtime");

    existing.delete("/app/Contents/Helpers/nodetool-realtime");
    expect(realtimeBinary(undefined, baseOptions)).toBe("/pkg/bin/nodetool-realtime");

    // Missing, relative, or bare overrides fail closed instead of falling through or reaching PATH.
    expect(realtimeBinary("/missing/rt", baseOptions)).toBeNull();
    expect(realtimeBinary("./nodetool-realtime", baseOptions)).toBeNull();
    expect(realtimeBinary("custom-realtime", baseOptions)).toBeNull();
    expect(
      realtimeBinary(undefined, {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: "/missing/rt" }
      })
    ).toBeNull();
    expect(
      realtimeBinary(undefined, {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: "./nodetool-realtime" }
      })
    ).toBeNull();
    expect(
      realtimeBinary(undefined, {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: "custom-realtime" }
      })
    ).toBeNull();

    expect(() =>
      requireRealtimeBinary(undefined, {
        ...baseOptions,
        env: { NODETOOL_REALTIME_PATH: "custom-realtime" }
      })
    ).toThrow(RealtimeBinaryInvalidError);

    existing.clear();
    expect(realtimeBinary(undefined, baseOptions)).toBeNull();
  });

  it("uses nodetool-realtime.exe and skips macOS Helpers on win32", () => {
    const probed: string[] = [];
    const winBin = "C:\\pkg\\bin\\nodetool-realtime.exe";
    const winManifest = "C:\\pkg\\package.json";
    const resolved = realtimeBinary(undefined, {
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {},
      exists: (p) => {
        probed.push(p);
        return p === winBin || p === winManifest;
      },
      readFile: (p) => {
        if (p === winManifest) {
          return JSON.stringify({ name: "@nodetool-ai/daemon-win32-x64", version: "0.8.21" });
        }
        throw new Error(`ENOENT: ${p}`);
      },
      resolvePackageDir: (name) => (name === "@nodetool-ai/daemon-win32-x64" ? "C:\\pkg" : null)
    });
    expect(resolved).toBe(winBin);
    expect(probed.some((p) => p.includes("Helpers"))).toBe(false);
    expect(probed).toContain("C:\\Program Files\\nodejs\\nodetool-realtime.exe");
  });

  it("requireRealtimeBinary throws RealtimeBinaryNotFoundError when missing", () => {
    let caught: unknown;
    try {
      requireRealtimeBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/opt/node/bin/node",
        exists: () => false,
        resolvePackageDir: () => null
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RealtimeBinaryNotFoundError);
    expect((caught as RealtimeBinaryNotFoundError).code).toBe("ENOENT");
    expect((caught as RealtimeBinaryNotFoundError).packageName).toBe("@nodetool-ai/daemon-linux-x64");
    expect((caught as Error).message).toMatch(/NODETOOL_REALTIME_PATH/);
    expect((caught as Error).message).toMatch(/@nodetool-ai\/daemon-linux-x64/);
  });

  it("discovers @nodetool-ai/daemon-<target> via createRequire fallback when optional peer daemon-client is missing (CB2-14/OP2-13)", () => {
    const fakePkgDir = makeTempDir("nodetool-rt-peer-fallback-");
    const fakePkgJson = join(fakePkgDir, "package.json");
    writeFileSync(
      fakePkgJson,
      JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.0.0" }),
      "utf8"
    );
    mkdirSync(join(fakePkgDir, "bin"), { recursive: true });
    const inBin = join(fakePkgDir, "bin", "nodetool-realtime");
    const atRoot = join(fakePkgDir, "nodetool-realtime");
    writeFileSync(inBin, "#!/bin/sh\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(inBin, 0o755);
    }

    const nativeUrl = pathToFileURL(resolve(import.meta.dirname, "../src/native.ts")).href;
    const probeScript = `
      import { chmodSync, rmSync, writeFileSync } from "node:fs";
      import { registerHooks } from "node:module";
      import { pathToFileURL } from "node:url";
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "@nodetool-ai/daemon-client" || specifier === "@nodetool-ai/daemon-client/package.json") {
            const err = new Error("Cannot find package '@nodetool-ai/daemon-client'");
            err.code = "ERR_MODULE_NOT_FOUND";
            throw err;
          }
          if (specifier === "@nodetool-ai/daemon-linux-x64/package.json") {
            return { url: pathToFileURL(${JSON.stringify(fakePkgJson)}).href, shortCircuit: true };
          }
          return nextResolve(specifier, context);
        }
      });
      const mod = await import(${JSON.stringify(nativeUrl)});
      const fromBin = mod.realtimeBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/nonexistent/node"
      });
      rmSync(${JSON.stringify(inBin)});
      writeFileSync(${JSON.stringify(atRoot)}, "#!/bin/sh\\n", "utf8");
      if (process.platform !== "win32") {
        chmodSync(${JSON.stringify(atRoot)}, 0o755);
      }
      const fromRoot = mod.realtimeBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/nonexistent/node"
      });
      process.stdout.write(JSON.stringify({ fromBin, fromRoot }));
    `;
    const stdout = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", probeScript],
      { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8" }
    );
    const result = JSON.parse(stdout) as { fromBin: string | null; fromRoot: string | null };
    expect(result.fromBin).toBe(inBin);
    expect(result.fromRoot).toBe(atRoot);
  });

  it("F3/ASTRA-2/SOL-3: rejects relative, bare, and non-executable NODETOOL_REALTIME_PATH even with a CWD decoy executable", () => {
    const decoyDir = makeTempDir("nodetool-rt-decoy-cwd-");
    const exeName = REALTIME_EXECUTABLE_NAME;
    const decoyExe = join(decoyDir, exeName);
    const customBareExe = join(decoyDir, "custom-realtime");
    writeFileSync(decoyExe, "#!/bin/sh\nexit 0\n", "utf8");
    writeFileSync(customBareExe, "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(decoyExe, 0o755);
      chmodSync(customBareExe, 0o755);
    }

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      expect(realtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: `./${exeName}` } })).toBeNull();
      expect(realtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: exeName, PATH: decoyDir } })).toBeNull();
      expect(realtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: "custom-realtime", PATH: decoyDir } })).toBeNull();
      expect(realtimeBinary(`./${exeName}`, { env: {} })).toBeNull();
      expect(realtimeBinary("custom-realtime", { env: { PATH: decoyDir } })).toBeNull();

      for (const badEnv of [`./${exeName}`, exeName, "custom-realtime"]) {
        let caught: unknown;
        try {
          requireRealtimeBinary(undefined, {
            env: { NODETOOL_REALTIME_PATH: badEnv, PATH: decoyDir }
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(RealtimeBinaryInvalidError);
        expect((caught as RealtimeBinaryInvalidError).reason).toBe("invalid_override");
        expect((caught as RealtimeBinaryInvalidError).source).toBe("env");
      }

      // Valid absolute path succeeds
      expect(requireRealtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: decoyExe } })).toBe(decoyExe);

      // Non-executable absolute file fails closed on POSIX
      if (process.platform !== "win32") {
        chmodSync(decoyExe, 0o644);
        expect(realtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: decoyExe } })).toBeNull();
        let caught: unknown;
        try {
          requireRealtimeBinary(undefined, { env: { NODETOOL_REALTIME_PATH: decoyExe } });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(RealtimeBinaryInvalidError);
        expect((caught as RealtimeBinaryInvalidError).reason).toBe("not_executable");
      }
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("resolveRealtimeService returns typed ResolvedService results with version and override checks", () => {
    const pkgDir = "/nm/@nodetool-ai/daemon-linux-arm64";
    const binPath = `${pkgDir}/bin/nodetool-realtime`;
    const manifestPath = `${pkgDir}/package.json`;
    const files = new Set<string>([binPath, manifestPath]);
    let version = "0.8.21";
    const baseOpts = {
      platform: "linux" as const,
      arch: "arm64",
      execPath: "/usr/bin/node",
      env: {},
      expectedVersion: "0.8.21",
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-linux-arm64" ? pkgDir : null,
      isFile: (p: string) => files.has(p),
      isExecutable: (p: string) => p === binPath,
      readFile: (p: string) => {
        if (p === manifestPath) {
          return JSON.stringify({ name: "@nodetool-ai/daemon-linux-arm64", version });
        }
        throw new Error(`ENOENT: ${p}`);
      }
    };

    expect(resolveRealtimeService(undefined, baseOpts)).toMatchObject({
      status: "found",
      service: "nodetool-realtime",
      source: "npm-package",
      executable: binPath,
      version: "0.8.21"
    });

    version = "0.8.20";
    expect(resolveRealtimeService(undefined, baseOpts)).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });

    expect(resolveRealtimeService("/missing/nodetool-realtime", baseOpts)).toMatchObject({
      status: "invalid",
      source: "explicit",
      reason: "invalid_override"
    });

    expect(
      resolveRealtimeService(undefined, {
        ...baseOpts,
        platform: "freebsd" as NodeJS.Platform,
        arch: "x64",
        resolvePackageDir: () => null
      })
    ).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
  });
});

describe("browser-safety boundary", () => {
  function collectTsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectTsFiles(full));
      } else if (entry.isFile() && entry.name.endsWith(".ts")) {
        out.push(full);
      }
    }
    return out;
  }

  it("keeps root src/index.ts and ./browser-audio free of node:*, daemon-client, native-services/locator, and ./native imports", () => {
    const srcDir = resolve(import.meta.dirname, "../src");
    const nonNativeFiles = collectTsFiles(srcDir).filter(
      (file) => file !== join(srcDir, "native.ts")
    );
    expect(nonNativeFiles.length).toBeGreaterThan(0);
    for (const file of nonNativeFiles) {
      const text = readFileSync(file, "utf8");
      expect(text, `${file} must not import node:*`).not.toMatch(/from\s+["']node:/);
      expect(text, `${file} must not import @nodetool-ai/daemon-client`).not.toMatch(
        /from\s+["']@nodetool-ai\/daemon-client/
      );
      expect(text, `${file} must not import @nodetool-ai/native-services/locator`).not.toMatch(
        /from\s+["']@nodetool-ai\/native-services\/(?:locator|process)/
      );
      expect(text, `${file} must not import ./native`).not.toMatch(/from\s+["']\.\/native(?:\.js)?["']/);
    }
  });

  it("declares @nodetool-ai/daemon-client as an optional peer dependency only (OP7)", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    expect(manifest.dependencies?.["@nodetool-ai/daemon-client"]).toBeUndefined();
    expect(manifest.peerDependencies?.["@nodetool-ai/daemon-client"]).toBe("*");
    expect(manifest.peerDependenciesMeta?.["@nodetool-ai/daemon-client"]?.optional).toBe(true);
  });
});
