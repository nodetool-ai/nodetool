import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  REALTIME_EXECUTABLE_NAME,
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

  it("resolves explicit, env, sibling, macOS Helpers, and platform package paths in order", () => {
    const existing = new Set<string>([
      "/app/Contents/MacOS/nodetool-realtime",
      "/app/Contents/Helpers/nodetool-realtime",
      "/pkg/bin/nodetool-realtime"
    ]);
    const baseOptions = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/app/Contents/MacOS/node",
      env: {},
      exists: (p: string) => existing.has(p),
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

    existing.clear();
    expect(realtimeBinary(undefined, baseOptions)).toBeNull();
  });

  it("uses nodetool-realtime.exe and skips macOS Helpers on win32", () => {
    const probed: string[] = [];
    const winBin = "C:\\pkg\\bin\\nodetool-realtime.exe";
    const resolved = realtimeBinary(undefined, {
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {},
      exists: (p) => {
        probed.push(p);
        return p === winBin;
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
    writeFileSync(inBin, "", "utf8");

    const nativeUrl = pathToFileURL(resolve(import.meta.dirname, "../src/native.ts")).href;
    const probeScript = `
      import { rmSync, writeFileSync } from "node:fs";
      import { registerHooks } from "node:module";
      import { pathToFileURL } from "node:url";
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "@nodetool-ai/daemon-client") {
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
      writeFileSync(${JSON.stringify(atRoot)}, "", "utf8");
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

  it("propagates unexpected @nodetool-ai/daemon-client load errors and does not permanently cache null (CB2-14/OP2-13)", () => {
    const brokenDir = makeTempDir("nodetool-rt-broken-peer-");
    const brokenModule = join(brokenDir, "broken-daemon-client.cjs");
    const goodModule = join(brokenDir, "good-daemon-client.cjs");
    writeFileSync(brokenModule, "const invalid = (((\n", "utf8");
    writeFileSync(
      goodModule,
      [
        "module.exports = {",
        '  daemonPlatformPackageName: (p, a) => `@nodetool-ai/daemon-${p}-${a}`,',
        '  daemonBundledBinary: () => "/loaded-from-recovered-daemon-client"',
        "};"
      ].join("\n"),
      "utf8"
    );

    const nativeUrl = pathToFileURL(resolve(import.meta.dirname, "../src/native.ts")).href;
    const probeScript = `
      import { registerHooks } from "node:module";
      import { pathToFileURL } from "node:url";
      let injectBroken = true;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "@nodetool-ai/daemon-client") {
            const target = injectBroken ? ${JSON.stringify(brokenModule)} : ${JSON.stringify(goodModule)};
            return { url: pathToFileURL(target).href, shortCircuit: true };
          }
          return nextResolve(specifier, context);
        }
      });
      const mod = await import(${JSON.stringify(nativeUrl)});
      let firstErrorName = null;
      try {
        mod.realtimeBinary(undefined, {
          platform: "linux",
          arch: "x64",
          env: {},
          execPath: "/nonexistent/node",
          exists: () => false
        });
      } catch (err) {
        firstErrorName = err instanceof Error ? err.name : String(err);
      }
      injectBroken = false;
      const recovered = mod.realtimeBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/nonexistent/node",
        exists: () => false
      });
      process.stdout.write(JSON.stringify({ firstErrorName, recovered }));
    `;
    const stdout = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", probeScript],
      { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8" }
    );
    const result = JSON.parse(stdout) as { firstErrorName: string | null; recovered: string | null };
    expect(result.firstErrorName).toBe("SyntaxError");
    expect(result.recovered).toBe("/loaded-from-recovered-daemon-client");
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
