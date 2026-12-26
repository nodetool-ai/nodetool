import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  documentServiceBinary,
  graphRunnerBinary,
  graphRunnerGuestBundle,
  isGraphRunnerAvailable,
  isSupportedNativeRuntimePlatform,
  nativeRuntimePlatformPackageName,
  resolveDocumentService,
  resolveGraphRunnerRuntime,
  resolveGraphRunnerService,
  SUPPORTED_NATIVE_RUNTIME_PLATFORMS
} from "../src/index.js";

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

describe("native-runtime binary and guest locators", () => {
  it("formats platform package names and checks supported targets", () => {
    expect(nativeRuntimePlatformPackageName("darwin", "arm64")).toBe("@nodetool-ai/native-runtime-darwin-arm64");
    expect(nativeRuntimePlatformPackageName("linux", "x64")).toBe("@nodetool-ai/native-runtime-linux-x64");
    expect(nativeRuntimePlatformPackageName("win32", "x64")).toBe("@nodetool-ai/native-runtime-win32-x64");
    expect(isSupportedNativeRuntimePlatform("darwin", "arm64")).toBe(true);
    expect(isSupportedNativeRuntimePlatform("linux", "ia32")).toBe(false);
  });

  it("prefers validated explicit paths and environment overrides and fails closed on invalid overrides", () => {
    const allExist = { platform: "linux" as const, arch: "x64", exists: () => true };
    expect(graphRunnerBinary("/custom/runner", { ...allExist, env: { NODETOOL_GRAPH_RUNNER_PATH: "/env/runner" } })).toBe("/custom/runner");
    expect(graphRunnerBinary(undefined, { ...allExist, env: { NODETOOL_GRAPH_RUNNER_PATH: "/env/runner" } })).toBe("/env/runner");
    expect(graphRunnerBinary(undefined, { ...allExist, env: { NODETOOL_GRAPH_RUNNER_PATH: "  ", NODETOOL_GRAPH_RUNNER: "/env/legacy" } })).toBe("/env/legacy");
    expect(graphRunnerBinary(undefined, { ...allExist, env: { NODETOOL_GRAPH_RUNNER: "/env/legacy" } })).toBe("/env/legacy");
    expect(graphRunnerGuestBundle("/custom/guest.js", allExist)).toBe("/custom/guest.js");
    expect(graphRunnerGuestBundle(undefined, { ...allExist, env: { NODETOOL_GUEST_BUNDLE: "/env/guest.js" } })).toBe("/env/guest.js");
    expect(documentServiceBinary(undefined, { ...allExist, env: { NODETOOL_DOCUMENT_SERVICE_PATH: "/env/doc" } })).toBe("/env/doc");

    // Nonexistent, relative, bare, and non-executable overrides fail closed (null)
    expect(graphRunnerBinary("/nonexistent/runner", { platform: "linux", arch: "x64", env: {}, exists: () => false })).toBeNull();
    expect(graphRunnerBinary(undefined, { ...allExist, env: { NODETOOL_GRAPH_RUNNER_PATH: "./runner" } })).toBeNull();
    expect(graphRunnerBinary(undefined, { ...allExist, env: { NODETOOL_GRAPH_RUNNER: "nodetool-graph-runner" } })).toBeNull();
    expect(graphRunnerGuestBundle(undefined, { ...allExist, env: { NODETOOL_GUEST_BUNDLE: "./guest.js" } })).toBeNull();
    expect(documentServiceBinary(undefined, { ...allExist, env: { NODETOOL_DOCUMENT_SERVICE_PATH: "./doc" } })).toBeNull();
    expect(documentServiceBinary(undefined, { ...allExist, env: { NODETOOL_DOCUMENT_SERVICE_PATH: "timeline-document-service" } })).toBeNull();
  });

  it("falls back to guest.bin or guest.js beside runnerPath when package bundle is absent", () => {
    const files = new Set(["/build/guest.bin", "/build/guest.js"]);
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: "/missing-host",
        runnerPath: "/build/nodetool-graph-runner",
        exists: (p) => files.has(p),
        resolvePackageDir: () => null
      })
    ).toBe("/build/guest.bin");

    files.delete("/build/guest.bin");
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: "/missing-host",
        runnerPath: "/build/nodetool-graph-runner",
        exists: (p) => files.has(p),
        resolvePackageDir: () => null
      })
    ).toBe("/build/guest.js");
  });

  it("resolves graph-runner and document-service from @nodetool-ai/native-runtime-<target> and guest.js from host package", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const runner = `${pkgDir}/bin/nodetool-graph-runner`;
    const docSvc = `${pkgDir}/bin/timeline-document-service`;
    const manifest = `${pkgDir}/package.json`;
    const hostRoot = "/app/node_modules/@nodetool-ai/native-runtime";
    const guest = `${hostRoot}/modules/guest.js`;
    const files = new Set([runner, docSvc, manifest, guest]);

    expect(
      graphRunnerBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        exists: (p) => files.has(p),
        resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null)
      })
    ).toBe(runner);

    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        exists: (p) => files.has(p),
        resolvePackageDir: () => null
      })
    ).toBe(guest);

    expect(
      documentServiceBinary(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        expectedVersion: "0.8.21",
        exists: (p) => files.has(p),
        readFile: () => JSON.stringify({ name: "@nodetool-ai/native-runtime-linux-x64", version: "0.8.21", protocolVersion: 2 }),
        resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null)
      })
    ).toBe(docSvc);
  });

  it("rejects incompatible document-service protocolVersion or version", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-darwin-arm64";
    expect(() =>
      documentServiceBinary(undefined, {
        platform: "darwin",
        arch: "arm64",
        env: {},
        expectedVersion: "0.8.21",
        exists: () => true,
        readFile: () => JSON.stringify({ name: "@nodetool-ai/native-runtime-darwin-arm64", version: "0.8.21", protocolVersion: 1 }),
        resolvePackageDir: () => pkgDir
      })
    ).toThrow("Incompatible document service package");
  });

  it("uses .exe suffix on win32", () => {
    const pkgDir = "C:\\app\\node_modules\\@nodetool-ai\\native-runtime-win32-x64";
    const runner = `${pkgDir}\\bin\\nodetool-graph-runner.exe`;
    expect(
      graphRunnerBinary(undefined, {
        platform: "win32",
        arch: "x64",
        env: {},
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        exists: (p) => p === runner,
        resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-win32-x64" ? pkgDir : null)
      })
    ).toBe(runner);
  });

  it("CA2-12/OP2-16/CB2-19: prefers guest.bin over guest.js and checks custom runnerPath adjacency before host package", () => {
    const hostRoot = "/app/node_modules/@nodetool-ai/native-runtime";
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const hostGuestBin = `${hostRoot}/modules/guest.bin`;
    const hostGuestJs = `${hostRoot}/modules/guest.js`;
    const pkgRunner = `${pkgDir}/bin/nodetool-graph-runner`;
    const pkgGuestBin = `${pkgDir}/bin/guest.bin`;
    const pkgGuestJs = `${pkgDir}/bin/guest.js`;

    // 1. Host package prefers guest.bin before guest.js
    const hostFiles = new Set([hostGuestBin, hostGuestJs]);
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        exists: (p) => hostFiles.has(p),
        resolvePackageDir: () => null
      })
    ).toBe(hostGuestBin);

    // 2. Platform package prefers guest.bin before guest.js
    const pkgFiles = new Set([pkgRunner, pkgGuestBin, pkgGuestJs]);
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: "/missing-host",
        exists: (p) => pkgFiles.has(p),
        resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null)
      })
    ).toBe(pkgGuestBin);

    // 3. Explicit/custom runner outside the npm platform package checks adjacent guest.bin/guest.js/modules before host package
    const customRunner = "/custom/build/nodetool-graph-runner";
    const customGuestBin = "/custom/build/guest.bin";
    const customGuestJs = "/custom/build/guest.js";
    const customModulesBin = "/custom/build/modules/guest.bin";
    const mixedFiles = new Set([
      customRunner,
      customGuestBin,
      customGuestJs,
      customModulesBin,
      hostGuestBin,
      hostGuestJs,
      pkgRunner
    ]);
    const mixedOptions = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      execPath: "/usr/bin/node",
      packageRoot: hostRoot,
      runnerPath: customRunner,
      exists: (p: string) => mixedFiles.has(p),
      resolvePackageDir: (name: string) => (name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null)
    };
    expect(graphRunnerGuestBundle(undefined, mixedOptions)).toBe(customGuestBin);

    mixedFiles.delete(customGuestBin);
    expect(graphRunnerGuestBundle(undefined, mixedOptions)).toBe(customGuestJs);

    mixedFiles.delete(customGuestJs);
    expect(graphRunnerGuestBundle(undefined, mixedOptions)).toBe(customModulesBin);

    // 4. Custom runner with no adjacent guest fails closed — NEVER falls back to unrelated npm host guest
    mixedFiles.delete(customModulesBin);
    expect(graphRunnerGuestBundle(undefined, mixedOptions)).toBeNull();

    // 5. Runner inside the npm platform package still prefers host package modules/guest.*
    const npmPkgFiles = new Set([pkgRunner, `${pkgDir}/bin/guest.js`, hostGuestBin, hostGuestJs]);
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: hostRoot,
        runnerPath: pkgRunner,
        exists: (p) => npmPkgFiles.has(p),
        resolvePackageDir: (name) => (name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null)
      })
    ).toBe(hostGuestBin);
  });

  it("CA5: keeps SUPPORTED_NATIVE_RUNTIME_PLATFORMS in sync with platforms.json and bundles without reading platforms.json", async () => {
    const manifestPlatforms = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "platforms.json"), "utf8")
    ) as string[];
    expect(SUPPORTED_NATIVE_RUNTIME_PLATFORMS).toEqual(manifestPlatforms);

    const esbuild = await import("esbuild");
    const bundled = await esbuild.build({
      entryPoints: [join(PACKAGE_ROOT, "src", "index.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      write: false
    });
    const code = bundled.outputFiles[0].text;
    expect(code).not.toMatch(/readFileSync\([^)]*platforms\.json/);

    const tempDir = await mkdtemp(join(tmpdir(), "native-runtime-bundle-"));
    try {
      const bundlePath = join(tempDir, "server.mjs");
      await writeFile(bundlePath, code, "utf8");
      const { stdout } = await execFileAsync(process.execPath, [
        "--input-type=module",
        "-e",
        `const mod = await import(${JSON.stringify(pathToFileURL(bundlePath).href)}); console.log(JSON.stringify({ platforms: mod.SUPPORTED_NATIVE_RUNTIME_PLATFORMS, ok: mod.isSupportedNativeRuntimePlatform("linux", "x64") }));`
      ]);
      expect(JSON.parse(stdout.trim())).toEqual({
        platforms: manifestPlatforms,
        ok: true
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("PR2: resolveGraphRunnerService and resolveDocumentService return typed ResolvedService results", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const runner = `${pkgDir}/bin/nodetool-graph-runner`;
    const docSvc = `${pkgDir}/bin/timeline-document-service`;
    const guest = `${hostDir}/modules/guest.js`;
    const guestAssets = `${hostDir}/modules/guest.assets`;
    const manifests: Record<string, string> = {
      [`${hostDir}/package.json`]: JSON.stringify({
        name: "@nodetool-ai/native-runtime",
        version: "0.8.21"
      }),
      [`${pkgDir}/package.json`]: JSON.stringify({
        name: "@nodetool-ai/native-runtime-linux-x64",
        version: "0.8.21",
        protocolVersion: 2
      })
    };
    const files = new Set<string>([
      runner,
      docSvc,
      guest,
      `${hostDir}/package.json`,
      `${pkgDir}/package.json`
    ]);
    const dirs = new Set<string>([guestAssets]);

    const commonOpts = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      execPath: "/usr/bin/node",
      packageRoot: hostDir,
      expectedVersion: "0.8.21",
      isFile: (p: string) => files.has(p),
      isDirectory: (p: string) => dirs.has(p),
      isExecutable: (p: string) => p === runner || p === docSvc,
      readFile: (p: string) => {
        const text = manifests[p];
        if (text === undefined) {
          throw new Error(`ENOENT: ${p}`);
        }
        return text;
      },
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null
    };

    const foundRunner = resolveGraphRunnerService(undefined, commonOpts);
    expect(foundRunner).toEqual({
      status: "found",
      service: "nodetool-graph-runner",
      source: "npm-package",
      executable: runner,
      installationRoot: pkgDir,
      version: "0.8.21",
      protocolVersion: 2,
      assets: {
        guestBundle: guest,
        guestAssets
      }
    });

    const foundDoc = resolveDocumentService(undefined, commonOpts);
    expect(foundDoc).toEqual({
      status: "found",
      service: "timeline-document-service",
      source: "npm-package",
      executable: docSvc,
      installationRoot: pkgDir,
      version: "0.8.21",
      protocolVersion: 2,
      assets: {}
    });

    // Missing companion guestAssets returns invalid (no silent fallthrough)
    dirs.clear();
    const missingAssets = resolveGraphRunnerService(undefined, commonOpts);
    expect(missingAssets.status).toBe("invalid");
    if (missingAssets.status === "invalid") {
      expect(missingAssets.reason).toBe("missing_asset");
    }

    // Host vs platform version mismatch is rejected coherently across helpers
    dirs.add(guestAssets);
    manifests[`${hostDir}/package.json`] = JSON.stringify({
      name: "@nodetool-ai/native-runtime",
      version: "0.8.20"
    });
    const mismatched = resolveGraphRunnerService(undefined, commonOpts);
    expect(mismatched.status).toBe("invalid");
    if (mismatched.status === "invalid") {
      expect(mismatched.reason).toBe("version_mismatch");
    }
    expect(
      graphRunnerGuestBundle(undefined, {
        platform: "linux",
        arch: "x64",
        env: {},
        execPath: "/usr/bin/node",
        packageRoot: hostDir,
        expectedVersion: "0.8.21",
        exists: (p) => files.has(p) || dirs.has(p),
        readFile: commonOpts.readFile,
        resolvePackageDir: commonOpts.resolvePackageDir
      })
    ).toBeNull();
    expect(
      resolveGraphRunnerRuntime({
        locatorOptions: {
          platform: "linux",
          arch: "x64",
          env: {},
          execPath: "/usr/bin/node",
          packageRoot: hostDir,
          expectedVersion: "0.8.21",
          readFile: commonOpts.readFile,
          resolvePackageDir: commonOpts.resolvePackageDir
        }
      })
    ).toEqual({ binary: null, guestBundle: null });

    // Unsupported target returns unavailable/unsupported_target
    const unsupported = resolveDocumentService(undefined, {
      ...commonOpts,
      platform: "linux",
      arch: "arm64"
    });
    expect(unsupported.status).toBe("unavailable");
    if (unsupported.status === "unavailable") {
      expect(unsupported.reason).toBe("unsupported_target");
    }
  });

  it("F4/ASTRA-1/SOL-9: enforces one strict compatibility unit in resolveGraphRunnerRuntime (no cross-install pairing, requires guest.assets)", () => {
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const npmRunner = `${pkgDir}/bin/nodetool-graph-runner`;
    const npmGuest = `${hostDir}/modules/guest.js`;
    const npmGuestAssets = `${hostDir}/modules/guest.assets`;
    const customRunner = "/custom/nodetool-graph-runner";
    const overrideGuest = "/override/custom-guest.js";
    const overrideGuestAssets = "/override/custom-guest.assets";

    const manifests: Record<string, string> = {
      [`${hostDir}/package.json`]: JSON.stringify({
        name: "@nodetool-ai/native-runtime",
        version: "0.8.21"
      }),
      [`${pkgDir}/package.json`]: JSON.stringify({
        name: "@nodetool-ai/native-runtime-linux-x64",
        version: "0.8.21",
        protocolVersion: 2
      })
    };
    const files = new Set<string>([
      npmRunner,
      npmGuest,
      customRunner,
      overrideGuest,
      `${hostDir}/package.json`,
      `${pkgDir}/package.json`
    ]);
    const dirs = new Set<string>([npmGuestAssets, overrideGuestAssets]);

    const baseLocator = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      execPath: "/usr/bin/node",
      packageRoot: hostDir,
      expectedVersion: "0.8.21",
      isFile: (p: string) => files.has(p),
      isDirectory: (p: string) => dirs.has(p),
      isExecutable: (p: string) => p === npmRunner || p === customRunner,
      readFile: (p: string) => {
        const text = manifests[p];
        if (text === undefined) {
          throw new Error(`ENOENT: ${p}`);
        }
        return text;
      },
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null
    };

    // 1. Custom executable without adjacent guest + unrelated installed npm guest -> fails closed
    expect(
      resolveGraphRunnerRuntime({
        binary: customRunner,
        locatorOptions: baseLocator
      })
    ).toEqual({ binary: customRunner, guestBundle: null });
    expect(
      isGraphRunnerAvailable({
        binary: customRunner,
        locatorOptions: baseLocator
      })
    ).toBe(false);
    expect(
      resolveGraphRunnerRuntime({
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_GRAPH_RUNNER_PATH: customRunner }
        }
      })
    ).toEqual({ binary: customRunner, guestBundle: null });
    expect(
      graphRunnerGuestBundle(undefined, {
        ...baseLocator,
        env: { NODETOOL_GRAPH_RUNNER_PATH: customRunner }
      })
    ).toBeNull();

    // 2. Custom runner + explicit validated NODETOOL_GUEST_BUNDLE (with its .assets/) -> succeeds
    expect(
      resolveGraphRunnerRuntime({
        binary: customRunner,
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_GUEST_BUNDLE: overrideGuest }
        }
      })
    ).toEqual({ binary: customRunner, guestBundle: overrideGuest });
    expect(
      isGraphRunnerAvailable({
        binary: customRunner,
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_GUEST_BUNDLE: overrideGuest }
        }
      })
    ).toBe(true);

    // 3. Custom runner + explicit NODETOOL_GUEST_BUNDLE missing its .assets/ -> fails closed
    dirs.delete(overrideGuestAssets);
    expect(
      resolveGraphRunnerRuntime({
        binary: customRunner,
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_GUEST_BUNDLE: overrideGuest }
        }
      })
    ).toEqual({ binary: customRunner, guestBundle: null });
    expect(
      isGraphRunnerAvailable({
        binary: customRunner,
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_GUEST_BUNDLE: overrideGuest }
        }
      })
    ).toBe(false);

    // 4. Installed npm runner + host guest missing guest.assets/ -> fails closed
    dirs.delete(npmGuestAssets);
    expect(resolveGraphRunnerRuntime({ locatorOptions: baseLocator })).toEqual({
      binary: npmRunner,
      guestBundle: null
    });
    expect(isGraphRunnerAvailable({ locatorOptions: baseLocator })).toBe(false);

    // 5. Restoring npm guest.assets/ succeeds as one compatibility unit
    dirs.add(npmGuestAssets);
    expect(resolveGraphRunnerRuntime({ locatorOptions: baseLocator })).toEqual({
      binary: npmRunner,
      guestBundle: npmGuest
    });
    expect(isGraphRunnerAvailable({ locatorOptions: baseLocator })).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "F3/ASTRA-2/SOL-3: rejects relative, bare, and non-executable overrides on real disk even with CWD decoys",
    async () => {
      const tempDir = await mkdtemp(join(tmpdir(), "native-runtime-cwd-decoy-"));
      const origCwd = process.cwd();
      try {
        const decoyRunner = join(tempDir, "nodetool-graph-runner");
        const decoyDoc = join(tempDir, "timeline-document-service");
        const decoyGuest = join(tempDir, "guest.js");
        const nonExecDoc = join(tempDir, "non-exec-doc");
        const nonExecRunner = join(tempDir, "non-exec-runner");
        await writeFile(decoyRunner, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        await chmod(decoyRunner, 0o755);
        await writeFile(decoyDoc, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        await chmod(decoyDoc, 0o755);
        await writeFile(decoyGuest, "// decoy\n", "utf8");
        await mkdir(join(tempDir, "guest.assets"), { recursive: true });
        await writeFile(nonExecDoc, "not executable\n", { mode: 0o644 });
        await chmod(nonExecDoc, 0o644);
        await writeFile(nonExecRunner, "not executable\n", { mode: 0o644 });
        await chmod(nonExecRunner, 0o644);

        process.chdir(tempDir);

        expect(
          graphRunnerBinary(undefined, { env: { NODETOOL_GRAPH_RUNNER_PATH: "./nodetool-graph-runner" } })
        ).toBeNull();
        expect(
          graphRunnerBinary(undefined, { env: { NODETOOL_GRAPH_RUNNER: "nodetool-graph-runner" } })
        ).toBeNull();
        expect(
          graphRunnerBinary(undefined, { env: { NODETOOL_GRAPH_RUNNER_PATH: nonExecRunner } })
        ).toBeNull();
        expect(
          graphRunnerGuestBundle(undefined, { env: { NODETOOL_GUEST_BUNDLE: "./guest.js" } })
        ).toBeNull();
        expect(
          graphRunnerGuestBundle(undefined, { env: { NODETOOL_GUEST_BUNDLE: "guest.js" } })
        ).toBeNull();
        expect(
          documentServiceBinary(undefined, { env: { NODETOOL_DOCUMENT_SERVICE_PATH: "./timeline-document-service" } })
        ).toBeNull();
        expect(
          documentServiceBinary(undefined, { env: { NODETOOL_DOCUMENT_SERVICE_PATH: "timeline-document-service" } })
        ).toBeNull();
        expect(
          documentServiceBinary(undefined, { env: { NODETOOL_DOCUMENT_SERVICE_PATH: nonExecDoc } })
        ).toBeNull();
      } finally {
        process.chdir(origCwd);
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  );

  it("PR2: extracted single-file server.mjs inlines catalog.json with zero disk reads and no bogus parent-dir guest lookup", async () => {
    const esbuild = await import("esbuild");
    const bundled = await esbuild.build({
      entryPoints: [join(PACKAGE_ROOT, "src", "index.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
      write: false,
      metafile: true
    });
    const code = bundled.outputFiles[0].text;
    const inputs = Object.keys(bundled.metafile.inputs).map((file) =>
      file.replaceAll("\\", "/")
    );
    expect(
      inputs.some((file) =>
        /(?:^|\/)(?:@nodetool-ai\/)?native-services\/catalog\.json$/.test(file)
      )
    ).toBe(true);
    expect(code).not.toMatch(/readFileSync\([^)]*catalog\.json/);
    expect(code).not.toMatch(/import\s+[^;]*catalog\.json/);

    const tempDir = await mkdtemp(join(tmpdir(), "native-runtime-extracted-"));
    try {
      const backendDir = join(tempDir, "backend");
      const decoyModulesDir = join(tempDir, "modules");
      await mkdir(backendDir, { recursive: true });
      await mkdir(decoyModulesDir, { recursive: true });
      const decoyGuest = join(decoyModulesDir, "guest.js");
      await writeFile(decoyGuest, "// decoy parent-dir guest\n", "utf8");
      const explicitGuest = join(tempDir, "explicit-guest.js");
      await writeFile(explicitGuest, "// explicit guest\n", "utf8");
      const bundlePath = join(backendDir, "server.mjs");
      await writeFile(bundlePath, code, "utf8");

      const { stdout } = await execFileAsync(process.execPath, [
        "--input-type=module",
        "-e",
        `
        const mod = await import(${JSON.stringify(pathToFileURL(bundlePath).href)});
        const cleanEnv = { PATH: process.env.PATH };
        console.log(JSON.stringify({
          platforms: mod.SUPPORTED_NATIVE_RUNTIME_PLATFORMS,
          decoyGuest: mod.graphRunnerGuestBundle(undefined, { env: cleanEnv, execPath: "/nonexistent/node" }),
          explicitGuest: mod.graphRunnerGuestBundle(undefined, { env: { ...cleanEnv, NODETOOL_GUEST_BUNDLE: ${JSON.stringify(explicitGuest)} }, execPath: "/nonexistent/node" }),
          docUnavailable: mod.resolveDocumentService(undefined, { env: cleanEnv, platform: "linux", arch: "arm64" }).status
        }));
        `
      ]);
      expect(JSON.parse(stdout.trim())).toEqual({
        platforms: ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"],
        decoyGuest: null,
        explicitGuest,
        docUnavailable: "unavailable"
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
