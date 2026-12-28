import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync as renameSyncHelper, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { daemonPlatformPackageName } from "../../packages/daemon-client/src/launch.ts";
import { nativeRuntimePlatformPackageName } from "../../packages/native-runtime/src/index.ts";
import { realtimePlatformPackageName } from "../../packages/realtime-compiler/src/native.ts";
import { binaryName as documentServiceBinaryName } from "../../packages/service-runtime/index.js";
import { resolveWorkspaceDeps } from "../prepare-publish.mjs";
import { isRateLimitError, publishOrder, rateLimitRetryDelayMs, workspaceDeps } from "../publish-packages.mjs";
import {
  CATALOG_FILE,
  executablesForTarget,
  loadNativeServicesCatalog,
  NATIVE_SERVICES,
  NATIVE_SERVICES_CATALOG,
  NOTICES_FILE,
  serviceBundleDirName,
  serviceManifest,
  servicePackageDirName,
  servicePackageName,
  supportedTargets,
  writeAllNativeServicePackages,
  writeNativeServicePackages
} from "../release/native-services.mjs";
import { NOTICES_FILE as DAEMON_NOTICES_FILE } from "../release/daemon-notices.mjs";
import { daemonManifest } from "../release/daemon-packages.mjs";
import { sourcePackageNames } from "../release/recover-staging.mjs";
import {
  assertLgplFfmpegBundle,
  buildAndStageNativeService,
  buildTargetCmakeArgs,
  LINUX_SYMBOL_CEILINGS,
  resolveMacosMaxMinOs,
  validateStageDir
} from "../release/stage-native-service.mjs";
import { packWorkspaceClosure, probeSource, stripNonTargetPlatformOptionalDeps } from "../release/smoke-native-service-package.mjs";
import {
  findVcRedistDirs,
  isWindowsSystemDll,
  parseOtoolBuildVersionMinos,
  parseReadelfVersionNeeds,
  splitWindowsPathList,
  STAGE_MARKER_FILE,
  stageDaemon,
  swapStagedDirectory,
  verifyLinuxSymbolCeilings,
  verifyMacMinOs
} from "../../electron/scripts/stage-daemon.mjs";
import { resolveVideoExportFormat } from "../../native/timeline/src/export/check-export.mjs";

const REPO = resolve(import.meta.dirname, "../..");
const LOCATORS = {
  daemon: [daemonPlatformPackageName, realtimePlatformPackageName],
  "native-runtime": [nativeRuntimePlatformPackageName, documentServiceBinaryName]
};

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function createMultiServiceFixture(services = NATIVE_SERVICES, omit) {
  const root = mkdtempSync(join(tmpdir(), "native-services-"));
  roots.push(root);
  writeFileSync(join(root, "LICENSE.txt"), readFileSync(join(REPO, "LICENSE.txt")));
  const bundles = join(root, "bundles");
  for (const service of services) {
    const hostDir = join(root, service.hostDir);
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(join(hostDir, "package.json"), readFileSync(join(REPO, service.hostDir, "package.json")));
    writeFileSync(join(root, service.platformsFile), readFileSync(join(REPO, service.platformsFile)));
    for (const target of supportedTargets(service, root)) {
      if (omit?.service === service.id && omit?.target === target) { continue; }
      const bundleDir = join(bundles, serviceBundleDirName(service, target));
      for (const file of [...executablesForTarget(service, target), ...service.dataFiles]) {
        const dst = join(bundleDir, file);
        mkdirSync(dirname(dst), { recursive: true });
        writeFileSync(dst, `${service.id}:${target}:${file}`, { mode: 0o644 });
      }
    }
  }
  return { root, bundles };
}

const manifestAt = (root, relDir) => JSON.parse(readFileSync(join(root, relDir, "package.json"), "utf8"));

describe("native services npm platform packages (O2)", () => {
  it("matches the platform package name every host and companion locator resolves", () => {
    expect(NATIVE_SERVICES.map(s => s.id).sort()).toEqual(["daemon", "native-runtime"]);
    for (const service of NATIVE_SERVICES) {
      const targets = supportedTargets(service, REPO);
      expect(targets.length, service.id).toBeGreaterThan(0);
      const hostManifest = manifestAt(REPO, service.hostDir);
      expect(hostManifest.name, service.id).toBe(service.hostPackage);
      expect(hostManifest.private, `${service.hostPackage} must be public`).not.toBe(true);
      expect(hostManifest.optionalDependencies, `${service.hostPackage} checked-in manifest must omit optionalDependencies`).toBeUndefined();
      for (const locator of LOCATORS[service.id]) {
        for (const target of targets) {
          const [platform, arch] = target.split("-");
          expect(servicePackageName(service, target)).toBe(locator(platform, arch));
        }
      }
    }
  });

  it("writes platform packages for both native families and schedules each before its host package", () => {
    const { root, bundles } = createMultiServiceFixture();
    const written = writeAllNativeServicePackages({ bundles, root });
    const expectedCount = NATIVE_SERVICES.reduce((sum, s) => sum + supportedTargets(s, root).length, 0);
    expect(written).toHaveLength(expectedCount);
    expect(expectedCount).toBe(9);

    const allManifests = [];
    for (const service of NATIVE_SERVICES) {
      const host = manifestAt(root, service.hostDir);
      const targets = supportedTargets(service, root);
      const platformManifests = targets.map(target => manifestAt(root, join("packages", servicePackageDirName(service, target))));
      allManifests.push(host, ...platformManifests);

      const linuxIdx = targets.indexOf("linux-x64");
      expect(platformManifests[linuxIdx]).toMatchObject({
        version: host.version,
        license: "AGPL-3.0-only",
        os: ["linux"],
        cpu: ["x64"],
        libc: ["glibc"]
      });
      for (const target of targets) {
        const pkgDir = join(root, "packages", servicePackageDirName(service, target));
        const pkg = manifestAt(root, join("packages", servicePackageDirName(service, target)));
        expect(pkg.license).toBe("AGPL-3.0-only");
        expect(pkg.files).toContain("LICENSE");
        expect(existsSync(join(pkgDir, "LICENSE"))).toBe(true);
      }
      if (service.id === "native-runtime") {
        for (const pkg of platformManifests) { expect(pkg.protocolVersion).toBe(2); }
      }

      resolveWorkspaceDeps(host, new Map(platformManifests.map(pkg => [pkg.name, pkg.version])));
      expect(host.optionalDependencies).toEqual(Object.fromEntries(platformManifests.map(pkg => [pkg.name, host.version])));
    }

    const names = new Set(allManifests.map(pkg => pkg.name));
    const order = publishOrder(allManifests.map(pkg => ({ name: pkg.name, deps: workspaceDeps(pkg, names) }))).map(pkg => pkg.name);
    for (const service of NATIVE_SERVICES) {
      const hostIndex = order.indexOf(service.hostPackage);
      for (const target of supportedTargets(service, root)) {
        expect(order.indexOf(servicePackageName(service, target))).toBeLessThan(hostIndex);
      }
    }
  });

  it("writes nothing across any family when a single bundle is missing or a platform is unknown", () => {
    const last = NATIVE_SERVICES.at(-1);
    const { root, bundles } = createMultiServiceFixture(NATIVE_SERVICES, { service: last.id, target: "win32-x64" });
    expect(() => writeAllNativeServicePackages({ bundles, root })).toThrow(`${last.id} bundle file missing`);
    for (const service of NATIVE_SERVICES) {
      expect(existsSync(join(root, "packages", servicePackageDirName(service, "darwin-arm64")))).toBe(false);
      expect(manifestAt(root, service.hostDir).optionalDependencies).toBeUndefined();
    }
    expect(() => writeNativeServicePackages({ service: "native-runtime", bundles, root, only: "plan9-mips" })).toThrow("Unknown native-runtime platform");
  });

  it.skipIf(process.platform === "win32")("restores executable mode bits on packed non-Windows binaries", { timeout: 30_000 }, () => {
    const service = NATIVE_SERVICES.find(s => s.id === "native-runtime");
    const { root, bundles } = createMultiServiceFixture([service]);
    writeNativeServicePackages({ service, bundles, root, only: "linux-x64" });
    const dir = join(root, "packages", servicePackageDirName(service, "linux-x64"));
    const packed = spawnSync("npm", ["pack", "--json", "--ignore-scripts"], { cwd: dir, encoding: "utf8" });
    expect(packed.status, packed.stderr).toBe(0);
    const [{ files }] = JSON.parse(packed.stdout);
    const paths = files.map(entry => entry.path);
    expect(paths).toContain("bin/nodetool-graph-runner");
    expect(paths).toContain("bin/timeline-document-service");
    expect(paths).toContain("bin/THIRD_PARTY_NOTICES.txt");
    expect(paths.some(p => p.includes("guest.js"))).toBe(false);
    expect(statSync(join(dir, "bin/timeline-document-service")).mode & 0o111).toBe(0o111);
    expect(statSync(join(dir, "bin/nodetool-graph-runner")).mode & 0o111).toBe(0o111);
  });

  it("enumerates every native service platform package in release recovery", () => {
    const sha = "b".repeat(40);
    const source = new Map([
      ["packages/cli/package.json", { name: "@nodetool-ai/cli", version: "0.8.21" }],
      ["packages/node-catalog/package.json", { name: "@nodetool-ai/node-catalog", version: "0.8.21" }]
    ]);
    for (const service of NATIVE_SERVICES) {
      source.set(service.platformsFile, ["linux-x64"]);
    }
    const run = (_cmd, args) => {
      if (args[0] === "fetch") { return ""; }
      if (args[0] === "ls-tree") { return [...source.keys()].join("\n"); }
      return JSON.stringify(source.get(args[1].slice(sha.length + 1)));
    };
    const recovered = sourcePackageNames({ sha }, run);
    for (const service of NATIVE_SERVICES) {
      expect(recovered).toContain(servicePackageName(service, "linux-x64"));
    }
  });

  it("rejects GPL FFmpeg, libopenh264, and x264/x265 libraries in staged bundles", () => {
    const root = mkdtempSync(join(tmpdir(), "lgpl-guard-"));
    roots.push(root);
    mkdirSync(join(root, "lib"), { recursive: true });
    writeFileSync(join(root, "lib/libavcodec.62.dylib"), "configuration: --enable-shared");
    expect(() => assertLgplFfmpegBundle(root)).not.toThrow();

    writeFileSync(join(root, "lib/libavcodec.62.dylib"), "configuration: --enable-gpl --enable-libx264");
    expect(() => assertLgplFfmpegBundle(root)).toThrow("--enable-gpl");

    writeFileSync(join(root, "lib/libavcodec.62.dylib"), "configuration: --enable-shared --enable-libopenh264");
    expect(() => assertLgplFfmpegBundle(root)).toThrow("--enable-libopenh264");

    writeFileSync(join(root, "lib/libavcodec.62.dylib"), "configuration: --enable-shared");
    writeFileSync(join(root, "lib/libopenh264.7.dylib"), "cisco");
    expect(() => assertLgplFfmpegBundle(root)).toThrow("libopenh264.7.dylib");
    rmSync(join(root, "lib/libopenh264.7.dylib"));

    writeFileSync(join(root, "lib/libx265.217.dylib"), "gpl");
    expect(() => assertLgplFfmpegBundle(root)).toThrow("libx265.217.dylib");
  });

  it("forwards custom env options to buildAndStageDaemon runner", () => {
    const root = mkdtempSync(join(tmpdir(), "runner-env-"));
    roots.push(root);
    const stageDir = join(root, "stage");
    const calls = [];
    const customEnv = { PATH: process.env.PATH, CUSTOM_FLAG: "yes" };
    expect(() =>
      buildAndStageNativeService({
        service: "daemon",
        stageDir,
        repoRoot: root,
        platform: "linux",
        arch: "x64",
        bundleLibs: false,
        strip: false,
        env: customEnv,
        runner: (cmd, args, opts) => {
          calls.push({ cmd, args, opts });
          if (calls.length === 2) { throw new Error("stop-after-configure"); }
        }
      })
    ).toThrow("stop-after-configure");
    expect(calls[0].opts?.env?.CUSTOM_FLAG).toBe("yes");
  });

  it("requires guest verification, --bench-load, and non-shared document handles in smoke probe (OP56-3)", () => {
    const src = probeSource(
      NATIVE_SERVICES.find(s => s.id === "native-runtime"),
      "@nodetool-ai/native-runtime-linux-x64",
      { requireGuest: true }
    );
    expect(src).toContain("guest bundle is required");
    expect(src).toContain("--bench-load");
    expect(src).toContain("openDocument({ file, state, shared: false })");
    const smokeScript = readFileSync(join(REPO, "scripts/release/smoke-native-service-package.mjs"), "utf8");
    expect(smokeScript).toMatch(/rmSync\(work,\s*\{\s*recursive:\s*true,\s*force:\s*true,\s*maxRetries:\s*5,\s*retryDelay:\s*200\s*\}\)/);
  });

  it("parses and enforces macOS LC_BUILD_VERSION minos limit", () => {
    const sampleBuildVersion = [
      "Load command 9",
      "      cmd LC_BUILD_VERSION",
      "  cmdsize 32",
      " platform 1",
      "    minos 15.0",
      "      sdk 15.2"
    ].join("\n");
    expect(parseOtoolBuildVersionMinos(sampleBuildVersion)).toBe("15.0");
    const sampleLegacy = [
      "Load command 8",
      "      cmd LC_VERSION_MIN_MACOSX",
      "  cmdsize 16",
      "  version 13.5",
      "      sdk 14.0"
    ].join("\n");
    expect(parseOtoolBuildVersionMinos(sampleLegacy)).toBe("13.5");
    expect(() => verifyMacMinOs("/tmp/libglib-2.0.0.dylib", "14.0", sampleBuildVersion)).toThrow(
      /\/tmp\/libglib-2\.0\.0\.dylib.*15\.0.*14\.0/
    );
    expect(() => verifyMacMinOs("/tmp/libok.dylib", "14.0", sampleLegacy)).not.toThrow();

    // Multi-slice universal binary: must take maximum minos across all slices, never stop at first
    const multiSlice = [
      "/tmp/QtCore (architecture x86_64):",
      "Load command 9",
      "      cmd LC_BUILD_VERSION",
      "  cmdsize 32",
      " platform 1",
      "    minos 14.0",
      "      sdk 15.2",
      "/tmp/QtCore (architecture arm64):",
      "Load command 9",
      "      cmd LC_BUILD_VERSION",
      "  cmdsize 32",
      " platform 1",
      "    minos 16.0",
      "      sdk 16.0"
    ].join("\n");
    expect(parseOtoolBuildVersionMinos(multiSlice)).toBe("16.0");
    expect(() => verifyMacMinOs("/tmp/QtCore", "15.0", multiSlice)).toThrow(/16\.0.*15\.0/);

    // Missing deployment version load command must fail closed
    const missingCmd = "Load command 0\n      cmd LC_SEGMENT_64\n  segname __TEXT\n";
    expect(parseOtoolBuildVersionMinos(missingCmd)).toBeNull();
    expect(() => verifyMacMinOs("/tmp/nodetool-graph-runner", "15.0", missingCmd)).toThrow(/missing|no LC_BUILD_VERSION/i);
  });

  it("allowlists required Windows 10/11 OS system DLLs including authz, Direct3D, Media Foundation, AVRT, WinRT, unversioned System32 ICU, and COM (OP56-2)", () => {
    for (const dll of [
      "authz.dll",
      "AUTHZ.DLL",
      "avifil32.dll",
      "avrt.dll",
      "cabinet.dll",
      "combase.dll",
      "credui.dll",
      "cryptnet.dll",
      "cryptui.dll",
      "d2d1.dll",
      "d3d11.dll",
      "d3d12.dll",
      "d3d9.dll",
      "d3dcompiler_47.dll",
      "dcomp.dll",
      "dsound.dll",
      "dwrite.dll",
      "dxgi.dll",
      "dxva2.dll",
      "evr.dll",
      "gdiplus.dll",
      "glu32.dll",
      "hid.dll",
      "httpapi.dll",
      "icu.dll",
      "icuin.dll",
      "icuuc.dll",
      "ICUUC.DLL",
      "ksuser.dll",
      "mf.dll",
      "mfplat.dll",
      "mfreadwrite.dll",
      "mmdevapi.dll",
      "msacm32.dll",
      "msimg32.dll",
      "msvfw32.dll",
      "mswsock.dll",
      "oleacc.dll",
      "opengl32.dll",
      "pdh.dll",
      "propsys.dll",
      "runtimeobject.dll",
      "schannel.dll",
      "shcore.dll",
      "sspicli.dll",
      "synchronization.dll",
      "uiautomationcore.dll",
      "urlmon.dll",
      "usp10.dll",
      "windowscodecs.dll",
      "winspool.drv",
      "wintrust.dll",
      "wsock32.dll",
      "wtsapi32.dll",
      "xmllite.dll",
      "XmlLite.dll",
      "D3DCOMPILER_47.DLL"
    ]) {
      expect(isWindowsSystemDll(dll), dll).toBe(true);
    }
    for (const dll of [
      "archive.dll",
      "avcodec-62.dll",
      "Qt6Core.dll",
      "libcurl.dll",
      "libcrypto-3-x64.dll",
      "libssl-3-x64.dll",
      "msvcp140.dll",
      "vcruntime140.dll",
      "vips-42.dll",
      "icuuc79.dll",
      "icuin79.dll",
      "icudt79.dll"
    ]) {
      expect(isWindowsSystemDll(dll), dll).toBe(false);
    }
  });

  it("splits Windows drive-letter path lists without breaking C:/ prefixes and locates MSVC redist CRT dirs", () => {
    expect(
      splitWindowsPathList("C:\\vcpkg\\installed\\x64-windows;D:\\a\\nodetool\\ffmpeg\\install")
    ).toEqual(["C:\\vcpkg\\installed\\x64-windows", "D:\\a\\nodetool\\ffmpeg\\install"]);
    expect(splitWindowsPathList("C:\\vcpkg\\installed\\x64-windows")).toEqual([
      "C:\\vcpkg\\installed\\x64-windows"
    ]);
    expect(splitWindowsPathList("/tmp/prefix-a:/tmp/prefix-b")).toEqual([
      "/tmp/prefix-a",
      "/tmp/prefix-b"
    ]);

    const root = mkdtempSync(join(tmpdir(), "vc-redist-"));
    roots.push(root);
    const crtDir = join(root, "x64", "Microsoft.VC143.CRT");
    const ompDir = join(root, "x64", "Microsoft.VC143.OpenMP");
    const mfcDir = join(root, "x64", "Microsoft.VC143.MFC");
    mkdirSync(crtDir, { recursive: true });
    mkdirSync(ompDir, { recursive: true });
    mkdirSync(mfcDir, { recursive: true });
    expect(findVcRedistDirs({ VCToolsRedistDir: root })).toEqual([crtDir, ompDir]);
  });

  it("keeps Windows winsock2/windows/bcrypt include order in sidecar_supervisor.cpp and links bcrypt/ws2_32", () => {
    const src = readFileSync(join(REPO, "native/graph-runner/src/sidecar_supervisor.cpp"), "utf8");
    const winsock = src.indexOf("#include <winsock2.h>");
    const ws2 = src.indexOf("#include <ws2tcpip.h>");
    const windows = src.indexOf("#include <windows.h>");
    const bcrypt = src.indexOf("#include <bcrypt.h>");
    expect(winsock).toBeGreaterThan(-1);
    expect(ws2).toBeGreaterThan(winsock);
    expect(windows).toBeGreaterThan(ws2);
    expect(bcrypt).toBeGreaterThan(windows);
    expect(src).toContain("// clang-format off");
    expect(src).toContain("// clang-format on");

    const cmake = readFileSync(join(REPO, "native/graph-runner/CMakeLists.txt"), "utf8");
    expect(cmake).toMatch(/sidecar_supervisor\.cpp[\s\S]*?if\(WIN32\)[\s\S]*?target_link_libraries\(nodetool-graph-runner PRIVATE bcrypt ws2_32\)/);
  });

  it("targets macOS 15.0 consistently in CMake args for native-runtime targets (D5)", () => {
    for (const targetId of ["graph-runner", "document-service"]) {
      const mac = buildTargetCmakeArgs({
        targetId,
        sourceDir: "native/test",
        buildDir: "native/test/build",
        platform: "darwin",
        arch: "arm64",
        env: {}
      });
      expect(mac.configure).toContain("-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0");
    }
  });

  it("strips non-target platform optionalDependencies before packing smoke host manifests (CB2-8)", () => {
    const service = NATIVE_SERVICES.find(s => s.id === "native-runtime");
    const manifest = {
      name: "@nodetool-ai/native-runtime",
      version: "0.8.21",
      optionalDependencies: {
        "@nodetool-ai/native-runtime-darwin-arm64": "*",
        "@nodetool-ai/native-runtime-darwin-x64": "*",
        "@nodetool-ai/native-runtime-linux-x64": "*",
        "@nodetool-ai/native-runtime-win32-x64": "*",
        "some-unrelated-opt": "^1.0.0"
      }
    };
    const filtered = stripNonTargetPlatformOptionalDeps(manifest, service, "@nodetool-ai/native-runtime-linux-x64");
    expect(filtered.optionalDependencies).toEqual({
      "@nodetool-ai/native-runtime-linux-x64": "*",
      "some-unrelated-opt": "^1.0.0"
    });
    // Original manifest object is not mutated
    expect(Object.keys(manifest.optionalDependencies)).toHaveLength(5);

    // Offline install succeeds with only the target platform tarball when non-target
    // optionalDependencies are stripped, even when other platforms do not exist on npm.
    const work = mkdtempSync(join(tmpdir(), "smoke-offline-"));
    roots.push(work);
    const platDir = join(work, "plat");
    const hostDir = join(work, "host");
    const appDir = join(work, "app");
    mkdirSync(platDir, { recursive: true });
    mkdirSync(hostDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(platDir, "package.json"), JSON.stringify({
      name: "@nodetool-ai/native-runtime-offline-test",
      version: "0.8.21"
    }));
    const fullHostManifest = {
      name: "@nodetool-ai/native-runtime",
      version: "0.8.21",
      optionalDependencies: {
        "@nodetool-ai/native-runtime-offline-test": "*",
        "@nodetool-ai/native-runtime-does-not-exist-1": "*",
        "@nodetool-ai/native-runtime-does-not-exist-2": "*"
      }
    };
    const filteredHost = stripNonTargetPlatformOptionalDeps(
      fullHostManifest,
      service,
      "@nodetool-ai/native-runtime-offline-test"
    );
    writeFileSync(join(hostDir, "package.json"), JSON.stringify(filteredHost));
    const [platPack] = JSON.parse(spawnSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: platDir, encoding: "utf8" }).stdout);
    const [hostPack] = JSON.parse(spawnSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: hostDir, encoding: "utf8" }).stdout);
    writeFileSync(join(appDir, "package.json"), JSON.stringify({
      private: true,
      dependencies: {
        "@nodetool-ai/native-runtime": `file:${join(work, hostPack.filename).replaceAll("\\", "/")}`,
        "@nodetool-ai/native-runtime-offline-test": `file:${join(work, platPack.filename).replaceAll("\\", "/")}`
      },
      overrides: {
        "@nodetool-ai/native-runtime": "$@nodetool-ai/native-runtime",
        "@nodetool-ai/native-runtime-offline-test": "$@nodetool-ai/native-runtime-offline-test"
      }
    }));
    const install = spawnSync(
      "npm",
      ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--offline", "--cache", join(work, "npm-cache")],
      { cwd: appDir, encoding: "utf8" }
    );
    expect(install.status, install.stderr).toBe(0);
    expect(existsSync(join(appDir, "node_modules/@nodetool-ai/native-runtime-offline-test/package.json"))).toBe(true);
  });

  it("rejects unsafe or unmarked non-empty --out stageDir targets and preserves existing marked stageDir on failure (CA2-2, OP56-5)", () => {
    const root = mkdtempSync(join(tmpdir(), "safe-stage-"));
    roots.push(root);
    const repoRoot = join(root, "repo");
    const prebuiltDir = join(root, "prebuilt");
    const buildDir = join(repoRoot, "native/graph-runner/build-release");
    const cwd = join(root, "cwd");
    const homeDir = join(root, "home");
    const packagesDir = join(repoRoot, "packages");
    const gitDir = join(repoRoot, ".git");
    const unmarkedDir = join(root, "unmarked");
    const emptyDir = join(root, "empty");
    const markedDir = join(root, "marked");
    for (const dir of [repoRoot, prebuiltDir, buildDir, cwd, homeDir, packagesDir, gitDir, unmarkedDir, emptyDir, markedDir]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(packagesDir, "README.md"), "repo source");
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(unmarkedDir, "user-file.txt"), "do not delete");
    writeFileSync(join(markedDir, STAGE_MARKER_FILE), "{}\n");
    writeFileSync(join(markedDir, "keep.txt"), "precious");

    const baseOpts = { repoRoot, prebuiltDir, buildDirs: [buildDir], cwd, homeDir };
    expect(() => validateStageDir({ ...baseOpts, stageDir: "/" })).toThrow(/unsafe|root/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: homeDir })).toThrow(/unsafe|home/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: repoRoot })).toThrow(/unsafe|repo/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: root })).toThrow(/unsafe/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: cwd })).toThrow(/unsafe|cwd|working/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: prebuiltDir })).toThrow(/overlap|prebuilt/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: join(prebuiltDir, "sub") })).toThrow(/overlap|prebuilt/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: buildDir })).toThrow(/overlap|build/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: join(buildDir, "out") })).toThrow(/overlap|build/i);

    // OP56-5: reject --out packages, --out .git, and any unmarked non-empty directory
    expect(() => validateStageDir({ ...baseOpts, stageDir: packagesDir })).toThrow(/not empty|marker|unsafe/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: gitDir })).toThrow(/not empty|marker|\.git|unsafe/i);
    expect(() => validateStageDir({ ...baseOpts, stageDir: unmarkedDir })).toThrow(/not empty|marker|unsafe/i);

    // OP56-5: accept absent, empty, and marked directories
    expect(() => validateStageDir({ ...baseOpts, stageDir: join(repoRoot, ".native-service-bundles/out") })).not.toThrow();
    expect(() => validateStageDir({ ...baseOpts, stageDir: emptyDir })).not.toThrow();
    expect(() => validateStageDir({ ...baseOpts, stageDir: markedDir })).not.toThrow();

    // Unmarked non-empty stageDir is rejected before invoking runner and left untouched
    let runnerCalled = false;
    expect(() =>
      buildAndStageNativeService({
        service: "native-runtime",
        stageDir: unmarkedDir,
        repoRoot,
        platform: "linux",
        arch: "x64",
        bundleLibs: false,
        strip: false,
        runner: () => {
          runnerCalled = true;
          throw new Error("should-not-run");
        }
      })
    ).toThrow(/not empty|marker|unsafe/i);
    expect(runnerCalled).toBe(false);
    expect(existsSync(join(unmarkedDir, "user-file.txt"))).toBe(true);

    // Marked stageDir is accepted, and preserved when staging fails mid-run
    expect(() =>
      buildAndStageNativeService({
        service: "native-runtime",
        stageDir: markedDir,
        repoRoot,
        platform: "linux",
        arch: "x64",
        bundleLibs: false,
        strip: false,
        runner: () => { throw new Error("build-boom"); }
      })
    ).toThrow("build-boom");
    expect(existsSync(join(markedDir, "keep.txt"))).toBe(true);

    // stageDaemon writes marker, rejects unmarked non-empty dir, and allows re-staging over marked dir
    const daemonSrc = join(root, "daemon-src");
    mkdirSync(join(daemonSrc, "modules"), { recursive: true });
    writeFileSync(join(daemonSrc, "nodetool-daemon"), "#!/bin/sh\n");
    writeFileSync(join(daemonSrc, "modules", "descriptors.json"), "{}");
    writeFileSync(join(daemonSrc, "modules", "migrate.bin"), "bin");

    expect(() =>
      stageDaemon({ sourceDir: daemonSrc, stageDir: unmarkedDir, repoRoot, platform: "linux", bundleLibs: false })
    ).toThrow(/not empty|marker|unsafe/i);
    expect(existsSync(join(unmarkedDir, "user-file.txt"))).toBe(true);

    const daemonStage = join(root, "daemon-stage");
    stageDaemon({ sourceDir: daemonSrc, stageDir: daemonStage, repoRoot, platform: "linux", bundleLibs: false });
    expect(existsSync(join(daemonStage, STAGE_MARKER_FILE))).toBe(true);
    // Re-staging over a previously marked directory succeeds
    stageDaemon({ sourceDir: daemonSrc, stageDir: daemonStage, repoRoot, platform: "linux", bundleLibs: false });
    expect(existsSync(join(daemonStage, STAGE_MARKER_FILE))).toBe(true);
    expect(existsSync(join(daemonStage, "nodetool-daemon"))).toBe(true);
  });

  it("excludes stage marker files from packaged npm bin directories (OP56-5)", () => {
    const service = NATIVE_SERVICES.find(s => s.id === "native-runtime");
    const { root, bundles } = createMultiServiceFixture([service]);
    const bundleDir = join(bundles, serviceBundleDirName(service, "linux-x64"));
    writeFileSync(join(bundleDir, STAGE_MARKER_FILE), "{}\n");
    writeNativeServicePackages({ service, bundles, root, only: "linux-x64" });
    const binDir = join(root, "packages", servicePackageDirName(service, "linux-x64"), "bin");
    expect(existsSync(join(binDir, "nodetool-graph-runner"))).toBe(true);
    expect(existsSync(join(binDir, STAGE_MARKER_FILE))).toBe(false);
  });

  it("retries transient Windows rename errors in swapStagedDirectory and restores backup on unrecoverable error (OP56-11)", () => {
    const root = mkdtempSync(join(tmpdir(), "swap-retry-"));
    roots.push(root);
    const tmpStage = join(root, ".stage.tmp");
    const finalStage = join(root, "stage");
    mkdirSync(tmpStage, { recursive: true });
    mkdirSync(finalStage, { recursive: true });
    writeFileSync(join(tmpStage, "version.txt"), "new");
    writeFileSync(join(finalStage, "version.txt"), "old");

    const transientCodes = ["EPERM", "EBUSY", "EACCES"];
    let failedAttempts = 0;
    const sleeps = [];
    swapStagedDirectory(tmpStage, finalStage, {
      maxRetries: 5,
      retryDelayMs: 10,
      sleepFn: ms => sleeps.push(ms),
      renameFn: (src, dst) => {
        if (failedAttempts < transientCodes.length) {
          const err = new Error(`transient ${transientCodes[failedAttempts]}`);
          err.code = transientCodes[failedAttempts];
          failedAttempts += 1;
          throw err;
        }
        return renameSyncHelper(src, dst);
      }
    });
    expect(failedAttempts).toBe(3);
    expect(sleeps.length).toBe(3);
    expect(readFileSync(join(finalStage, "version.txt"), "utf8")).toBe("new");

    // On fatal failure of the second rename, original stageDir is restored
    const tmpStage2 = join(root, ".stage2.tmp");
    mkdirSync(tmpStage2, { recursive: true });
    writeFileSync(join(tmpStage2, "version.txt"), "broken");
    let moveCount = 0;
    expect(() =>
      swapStagedDirectory(tmpStage2, finalStage, {
        maxRetries: 2,
        retryDelayMs: 1,
        sleepFn: () => {},
        renameFn: (src, dst) => {
          moveCount += 1;
          if (moveCount === 2) {
            const err = new Error("disk full");
            err.code = "ENOSPC";
            throw err;
          }
          return renameSyncHelper(src, dst);
        }
      })
    ).toThrow("disk full");
    expect(readFileSync(join(finalStage, "version.txt"), "utf8")).toBe("new");
  });

  it("parses ELF readelf -V version needs and enforces Linux GLIBC/GLIBCXX ceilings (OP56-15)", () => {
    expect(LINUX_SYMBOL_CEILINGS).toEqual({
      daemon: { maxGlibc: "2.28", maxGlibcxx: "3.4.25" },
      "native-runtime": { maxGlibc: "2.34", maxGlibcxx: "3.4.29" }
    });

    const sampleReadelf = [
      "Version symbols section '.gnu.version' contains 12 entries:",
      " Addr: 0x0000000000001000  Offset: 0x001000  Link: 5 (.dynsym)",
      "  000:   0 (*local*)       2 (GLIBC_2.39)    3 (GLIBCXX_3.4.32)",
      "",
      "Version definition section '.gnu.version_d' contains 2 entries:",
      "  000000: Rev: 1  Flags: BASE  Index: 1  Cnt: 1  Name: libexample.so.1",
      "  0x001c: Rev: 1  Flags: none  Index: 2  Cnt: 1  Name: GLIBC_2.99",
      "",
      "Version needs section '.gnu.version_r' contains 3 entries:",
      " Addr: 0x00000000000056c0  Offset: 0x0056c0  Link: 7 (.dynstr)",
      "  000000: Version: 1  File: libstdc++.so.6  Cnt: 4",
      "  0x0010:   Name: GLIBCXX_3.4.29  Flags: none  Version: 14",
      "  0x0020:   Name: CXXABI_1.3.9  Flags: none  Version: 13",
      "  0x0030:   Name: GLIBCXX_3.4.9  Flags: none  Version: 12",
      "  0x0040:   Name: GLIBCXX_3.4.11  Flags: none  Version: 9",
      "  0x0050: Version: 1  File: libc.so.6  Cnt: 4",
      "  0x0060:   Name: GLIBC_2.34  Flags: none  Version: 7",
      "  0x0070:   Name: GLIBC_2.9  Flags: none  Version: 6",
      "  0x0080:   Name: GLIBC_2.17  Flags: none  Version: 5",
      "  0x0090:   Name: GLIBC_2.2.5  Flags: none  Version: 2",
      "  0x00a0: Version: 1  File: libgcc_s.so.1  Cnt: 1",
      "  0x00b0:   Name: GCC_3.0  Flags: none  Version: 15"
    ].join("\n");

    const parsed = parseReadelfVersionNeeds(sampleReadelf);
    expect(parsed.glibc).toEqual(["2.2.5", "2.9", "2.17", "2.34"]);
    expect(parsed.glibcxx).toEqual(["3.4.9", "3.4.11", "3.4.29"]);
    expect(parsed.maxGlibc).toBe("2.34");
    expect(parsed.maxGlibcxx).toBe("3.4.29");

    // Passes at native-runtime ceiling (2.34 / 3.4.29)
    expect(() =>
      verifyLinuxSymbolCeilings("/tmp/nodetool-graph-runner", { maxGlibc: "2.34", maxGlibcxx: "3.4.29" }, sampleReadelf)
    ).not.toThrow();

    // Fails at daemon ceiling (2.28 / 3.4.25) on GLIBC
    expect(() =>
      verifyLinuxSymbolCeilings("/tmp/nodetool-daemon", { maxGlibc: "2.28", maxGlibcxx: "3.4.25" }, sampleReadelf)
    ).toThrow(/GLIBC_2\.34.*GLIBC_2\.28/);

    // Fails when GLIBCXX exceeds ceiling even when GLIBC is within ceiling
    expect(() =>
      verifyLinuxSymbolCeilings("/tmp/nodetool-daemon", { maxGlibc: "2.34", maxGlibcxx: "3.4.25" }, sampleReadelf)
    ).toThrow(/GLIBCXX_3\.4\.29.*GLIBCXX_3\.4\.25/);

    // Pure C library (no GLIBCXX entries) passes maxGlibcxx check
    const pureC = [
      "Version needs section '.gnu.version_r' contains 1 entries:",
      "  000000: Version: 1  File: libc.so.6  Cnt: 1",
      "  0x0010:   Name: GLIBC_2.28  Flags: none  Version: 2"
    ].join("\n");
    expect(() =>
      verifyLinuxSymbolCeilings("/tmp/libwebp.so.7", { maxGlibc: "2.28", maxGlibcxx: "3.4.25" }, pureC)
    ).not.toThrow();
  });

  it("selects webm on clean Linux builds without H.264 encoder while preserving mp4 on macOS/Windows and failing closed on crashes (D6)", () => {
    expect(resolveVideoExportFormat({ platform: "darwin", probe: () => { throw new Error("should not probe"); } })).toBe("mp4");
    expect(resolveVideoExportFormat({ platform: "win32", probe: () => { throw new Error("should not probe"); } })).toBe("mp4");
    expect(resolveVideoExportFormat({ platform: "linux", probe: () => ({ status: 0, stderr: "" }) })).toBe("mp4");
    expect(
      resolveVideoExportFormat({
        platform: "linux",
        probe: () => ({ status: 1, stderr: "Export failed: Requested export encoder is unavailable\n" })
      })
    ).toBe("webm");
    expect(() =>
      resolveVideoExportFormat({
        platform: "linux",
        probe: () => ({ status: 139, stderr: "Segmentation fault" })
      })
    ).toThrow(/export/i);
  });

  it("detects npm E429 rate limits and computes bounded retry delays", () => {
    expect(isRateLimitError("npm error code E429\nnpm error 429 Too Many Requests")).toBe(true);
    expect(isRateLimitError("Could not publish, as user undefined: rate limit exceeded")).toBe(true);
    expect(isRateLimitError("npm error code EPUBLISHCONFLICT")).toBe(false);
    expect(rateLimitRetryDelayMs(0)).toBe(2000);
    expect(rateLimitRetryDelayMs(2)).toBe(8000);
    expect(rateLimitRetryDelayMs(1, "Retry-After: 12")).toBe(12_000);
    expect(rateLimitRetryDelayMs(1, "Retry-After: 999")).toBe(60_000);
  });

  it("splits platform-delimited CMAKE_PREFIX_PATH entries into a CMake list for document-service", () => {
    const mac = buildTargetCmakeArgs({
      targetId: "document-service",
      sourceDir: "native/timeline",
      buildDir: "native/timeline/build-document-service",
      platform: "darwin",
      arch: "arm64",
      env: {
        QT_PREFIX: "/tmp/qt/6.12.0/macos",
        CMAKE_PREFIX_PATH: "/tmp/deps:/tmp/ffmpeg:/opt/homebrew"
      }
    });
    expect(mac.configure).toContain(
      "-DCMAKE_PREFIX_PATH=/tmp/qt/6.12.0/macos;/tmp/deps;/tmp/ffmpeg;/opt/homebrew"
    );

    const linux = buildTargetCmakeArgs({
      targetId: "document-service",
      sourceDir: "native/timeline",
      buildDir: "native/timeline/build-document-service",
      platform: "linux",
      arch: "x64",
      env: {
        QT_PREFIX: "/tmp/qt/6.12.0/gcc_64",
        CMAKE_PREFIX_PATH: "/opt/deps:/opt/ffmpeg"
      }
    });
    expect(linux.configure).toContain(
      "-DCMAKE_PREFIX_PATH=/tmp/qt/6.12.0/gcc_64;/opt/deps;/opt/ffmpeg"
    );

    const win = buildTargetCmakeArgs({
      targetId: "document-service",
      sourceDir: "native/timeline",
      buildDir: "native/timeline/build-document-service",
      platform: "win32",
      arch: "x64",
      env: {
        QT_PREFIX: "C:/qt/6.12.0/msvc2022_64",
        CMAKE_PREFIX_PATH: "C:/vcpkg/installed/x64-windows;C:/extra"
      }
    });
    expect(win.configure).toContain(
      "-DCMAKE_PREFIX_PATH=C:/qt/6.12.0/msvc2022_64;C:/vcpkg/installed/x64-windows;C:/extra"
    );
  });

  it("enforces D4, D5, D6, Windows source FFmpeg, pinning, and PR filter invariants across CI workflows and Dockerfile", () => {
    const workflow = readFileSync(join(REPO, ".github/workflows/native-service-packages.yml"), "utf8");
    const depsAction = readFileSync(join(REPO, ".github/actions/graph-runner-deps/action.yml"), "utf8");
    const timelineAction = readFileSync(join(REPO, ".github/actions/setup-native-timeline/action.yml"), "utf8");
    const dockerfile = readFileSync(join(REPO, "docker/ci-native/Dockerfile"), "utf8");
    const workflowReadme = readFileSync(join(REPO, ".github/workflows/README.md"), "utf8");
    const timelineReadme = readFileSync(join(REPO, "native/timeline/README.md"), "utf8");
    const archDoc = readFileSync(join(REPO, "docs/research/native-service-distribution-architecture.md"), "utf8");

    // D4: manylinux_2_34_x86_64 digest-pinned with p7zip-plugins, dbus-devel, pinned meson, exported DEPS_PREFIX
    expect(workflow).toMatch(/quay\.io\/pypa\/manylinux_2_34_x86_64@sha256:[0-9a-f]{64}/);
    expect(workflow).toContain("p7zip-plugins");
    expect(workflow).toContain("dbus-devel");
    expect(workflow).toMatch(/pipx install meson==\d+\.\d+\.\d+/);
    expect(workflow).toContain('echo "DEPS_PREFIX=$DEPS_PREFIX" >> "$GITHUB_ENV"');

    // D5: macOS 15.0 alignment across workflow
    expect(workflow).toContain("MACOSX_DEPLOYMENT_TARGET=15.0");
    expect(workflow).toContain("-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0");
    expect(workflow).toContain("-mmacosx-version-min=15.0");
    expect(workflow).not.toContain("MACOSX_DEPLOYMENT_TARGET=14.0");
    expect(workflow).not.toContain("-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0");
    expect(workflow).not.toContain("-mmacosx-version-min=14.0");

    // Windows FFmpeg 8.0 built from source (no BtbN binary zip)
    expect(workflow).not.toContain("BtbN");
    expect(workflow).not.toContain("ffmpeg-btbn-source.json");
    expect(workflow).toContain("mp3lame opus libvpx");

    // SOL2-9 + OP56-8 + PR2: PR paths cover fetch-qt.py, native/net/**, timeline src/**, daemon, core, commands.mjs, native-services
    expect(workflow).toContain('"native/timeline/scripts/fetch-qt.py"');
    expect(workflow).toContain('"native/net/**"');
    expect(workflow).toContain('"native/timeline/src/**"');
    expect(workflow).toContain('"native/daemon/**"');
    expect(workflow).toContain('"native/core/**"');
    expect(workflow).toContain('"scripts/release/commands.mjs"');
    expect(workflow).toContain('"packages/native-services/**"');

    const daemonWorkflow = readFileSync(join(REPO, ".github/workflows/daemon-packages.yml"), "utf8");
    expect(daemonWorkflow).toContain('"packages/native-services/**"');
    expect(daemonWorkflow).toContain('"scripts/release/smoke-native-service-package.mjs"');
    const daemonSmoke = readFileSync(join(REPO, "scripts/release/smoke-daemon-package.mjs"), "utf8");
    expect(daemonSmoke).toContain("smokeNativeServicePackage");

    // OP56-9: Windows FFmpeg path refresh, pacman -Sy, failure log upload, pwsh->MSYS2 isolation, and build script checks
    expect(workflow).toContain("Program Files\\NASM");
    expect(workflow).toContain("pacman.exe -Sy");
    expect(workflow).not.toContain("pacman.exe -S ");
    expect(workflow).toMatch(/if:\s*failure\(\)[\s\S]*make\.log[\s\S]*ffbuild\/config\.log/);
    expect(workflow).toContain("gawk");
    expect(workflow).toMatch(/name:\s*Build LGPL FFmpeg \(Windows\)[\s\S]*?shell:\s*pwsh/);
    expect(workflow).toContain("C:\\msys64\\usr\\bin\\bash.exe");
    expect(workflow).not.toContain("/c/msys64/usr/bin/bash.exe");
    expect(workflow).toContain("MSYS2_ENV_CONV_EXCL");
    expect(workflow).toContain("NT_MSVC_INCLUDE");
    expect(workflow).toContain("rc.exe");
    expect(workflow).toContain("cl.exe");
    expect(workflow).toContain("-Focheck.obj");
    expect(workflow).toContain("-Fecheck.exe");
    expect(workflow).toContain('"-I$vcpkg_win/include"');
    expect(workflow).toContain('"-LIBPATH:$vcpkg_win/lib"');
    expect(workflow).not.toContain("-Fo$(cygpath");
    expect(workflow).not.toContain("-Fe$(cygpath");
    expect(workflow).not.toContain("MAKE=/c/msys64/usr/bin/make");
    const ffmpegScript = readFileSync(join(REPO, "native/timeline/scripts/build-ffmpeg-lgpl.sh"), "utf8");
    expect(ffmpegScript).toMatch(/command -v nasm/);
    expect(ffmpegScript).toMatch(/command -v cl/);
    expect(ffmpegScript).toContain("ffbuild/config.log");
    expect(ffmpegScript).toContain("make.log");
    expect(ffmpegScript).toContain("--disable-vaapi --disable-xlib --disable-libxcb");
    expect(ffmpegScript).toContain("use_nice=0");
    expect(ffmpegScript).toContain('mkdir -p "$root/obj/fftools/resources"');

    // PR0 packaging fixes: dot-prefixed FFmpeg source artifact upload, macOS Intel Homebrew safety, Linux nodocs clear, tst_jucedropout and tst_wavetablesynth serialization
    expect(workflow).toMatch(/name:\s*Upload FFmpeg corresponding-source artifact[\s\S]*?include-hidden-files:\s*true/);
    expect(workflow).toContain("HOMEBREW_NO_AUTO_UPDATE=1");
    expect(workflow).toContain("HOMEBREW_NO_INSTALL_UPGRADE=1");
    expect(workflow).toContain("HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1");
    expect(workflow).toContain("-Dintrospection=disabled -Dlibthai=disabled");
    expect(workflow).toContain("dnf install -y --setopt=tsflags=");
    const midiModule = readFileSync(join(REPO, "native/timeline/src/midi/module.cmake"), "utf8");
    expect(midiModule).toMatch(/set_tests_properties\(tst_jucedropout PROPERTIES[\s\S]*?RUN_SERIAL TRUE[\s\S]*?else\(\)[\s\S]*?set_tests_properties\(tst_jucedropout PROPERTIES[\s\S]*?RUN_SERIAL TRUE/);
    expect(midiModule).toMatch(/set_tests_properties\(tst_wavetablesynth PROPERTIES[\s\S]*?RUN_SERIAL TRUE/);

    // OP56-20: cache check compares against effective macOS target even when MACOSX_DEPLOYMENT_TARGET is unset
    expect(ffmpegScript).not.toMatch(/\[\[\s*"\$\(uname -s\)" == "Darwin" && -n "\$\{MACOSX_DEPLOYMENT_TARGET:-\}"\s*\]\]/);

    // graph-runner-deps: explicit libdir=lib, imagequant=disabled, bumped cache key
    expect(depsAction).toContain("-DCMAKE_INSTALL_LIBDIR=lib");
    expect(depsAction).toContain("-Dimagequant=disabled");
    expect(depsAction).toContain("graph-runner-deps-ci-native-v2-");

    // D6 + OP56-14: no libopenh264 install/enable in Dockerfile, and guard uses `if grep` under set -e
    expect(dockerfile).not.toContain("libopenh264-dev");
    expect(dockerfile).not.toContain("--enable-libopenh264");
    expect(dockerfile).not.toMatch(/pkg-config[^\n]*openh264/);
    expect(dockerfile).toContain("--enable-(gpl|nonfree|libopenh264)");
    expect(dockerfile).not.toMatch(/!\s*grep -qE -- '--enable-\(gpl\|nonfree\|libopenh264\)'/);
    expect(dockerfile).toMatch(/if grep -qE -- '--enable-\(gpl\|nonfree\|libopenh264\)'[^\n]*then[^\n]*exit 1;\s*fi/);
    expect(timelineReadme).not.toContain("openh264");
    expect(timelineAction).toContain("libopenh264");

    // CB2-8 + OP56-17: README bootstrap includes os/cpu and runs npm trust even when npm view succeeds
    expect(workflowReadme).toMatch(/os:\s*\[os\]/);
    expect(workflowReadme).toMatch(/cpu:\s*\[cpu\]/);
    expect(workflowReadme).not.toMatch(/if npm view "\$name" version[^\n]*continue/);
    expect(workflowReadme).toMatch(/npm trust github "\$name"/);

    // OP56-18: publish.yaml attaches FFmpeg corresponding-source artifacts to a durable non-Latest GitHub Release
    const publishWorkflow = readFileSync(join(REPO, ".github/workflows/publish.yaml"), "utf8");
    expect(publishWorkflow).toContain("ffmpeg-source-");
    expect(publishWorkflow).toContain("--latest=false");

    // Invoke `aqt` executable explicitly so pipx uv backend does not look for `aqtinstall`
    expect(workflow).toContain("pipx run --spec aqtinstall==3.3.0 aqt install-qt linux desktop");
    expect(workflow).toContain("pipx run --spec aqtinstall==3.3.0 aqt install-qt mac desktop");
    expect(workflow).not.toContain("pipx run aqtinstall==");

    // OPUS-7: daemon-packages.yml enforces macOS 11.0 minimum-version verification
    expect(daemonWorkflow).toMatch(/NT_MACOS_MAX_MINOS:\s*\$\{\{\s*runner\.os == 'macOS' && '11\.0' \|\| ''\s*\}\}/);

    // CB2-18 broken LICENSE.md link fixed to LICENSE.txt
    expect(archDoc).not.toContain("(../../LICENSE.md)");
    expect(archDoc).toContain("[`LICENSE.txt`](../../LICENSE.txt)");
  });

  it.skipIf(process.platform !== "darwin")("invalidates cached FFmpeg build when MACOSX_DEPLOYMENT_TARGET is unset and cached log targeted 15.0 (OP56-20)", () => {
    const scriptText = readFileSync(join(REPO, "native/timeline/scripts/build-ffmpeg-lgpl.sh"), "utf8");
    const root = mkdtempSync(join(tmpdir(), "ffmpeg-cache-"));
    roots.push(root);
    writeFileSync(
      join(root, "configure.log"),
      "--prefix=/tmp/ff --enable-shared --enable-libmp3lame --enable-libopus --enable-libvpx --extra-cflags=-mmacosx-version-min=15.0\nLicense: LGPL version 2.1 or later\n"
    );
    // Extract the macos_target + export_codecs_configured definition and evaluate with MACOSX_DEPLOYMENT_TARGET unset
    const snippetMatch = /((?:macos_target=.*\n)?export_codecs_configured\(\) \{[\s\S]*?\n\})/.exec(scriptText);
    expect(snippetMatch).not.toBeNull();
    const env = { ...process.env };
    delete env.MACOSX_DEPLOYMENT_TARGET;
    const res15 = spawnSync("bash", ["-c", `root=${JSON.stringify(root)}\n${snippetMatch[1]}\nexport_codecs_configured`], { env, encoding: "utf8" });
    expect(res15.status).toBe(1);

    writeFileSync(
      join(root, "configure.log"),
      "--prefix=/tmp/ff --enable-shared --enable-libmp3lame --enable-libopus --enable-libvpx --extra-cflags=-mmacosx-version-min=14.0\nLicense: LGPL version 2.1 or later\n"
    );
    const res14 = spawnSync("bash", ["-c", `root=${JSON.stringify(root)}\n${snippetMatch[1]}\nexport_codecs_configured`], { env, encoding: "utf8" });
    expect(res14.status).toBe(0);
  });

  it("derives release metadata from packages/native-services/catalog.json and works before npm ci (PR2)", () => {
    expect(CATALOG_FILE).toBe("packages/native-services/catalog.json");
    const rawCatalog = JSON.parse(readFileSync(join(REPO, CATALOG_FILE), "utf8"));
    expect(NATIVE_SERVICES_CATALOG).toEqual(rawCatalog);
    expect(loadNativeServicesCatalog(REPO)).toEqual(rawCatalog);
    expect(NOTICES_FILE).toBe(rawCatalog.noticesFile);
    expect(NOTICES_FILE).toBe(DAEMON_NOTICES_FILE);

    const catalogFamilies = Object.values(rawCatalog.families);
    expect(NATIVE_SERVICES.map(s => s.id)).toEqual(catalogFamilies.map(f => f.id));
    for (const family of catalogFamilies) {
      const service = NATIVE_SERVICES.find(s => s.id === family.id);
      expect(service).toBeDefined();
      expect(service.packagePrefix).toBe(family.packagePrefix);
      expect(service.bundlePrefix).toBe(family.bundlePrefix);
      expect(service.hostPackage).toBe(family.hostPackage);
      expect(service.hostDir).toBe(family.hostDir);
      expect(service.platformsFile).toBe(family.platformsFile);
      expect(service.repoDirectory).toBe(family.repoDirectory);
      expect(service.targets).toEqual(family.targets);
      expect(service.executables).toEqual(family.executables);
      expect(service.dataFiles).toEqual(family.dataFiles);
      expect(service.hostAssets).toEqual(family.hostAssets);
      expect(service.sharedLibDir).toBe(family.sharedLibDir);
      expect(service.linuxLibc).toBe(family.linuxLibc);
      expect(service.linuxSymbolCeilings).toEqual(family.linuxSymbolCeilings);
      expect(service.macosMinOs).toBe(family.macosMinOs);
      expect(service.protocolVersion).toBe(family.protocolVersion);
      expect(service.descriptionTemplate).toBe(family.descriptionTemplate);
      expect(service.readmeBody).toBe(family.readmeBody);
      expect(service.manifestExtras).toEqual(family.manifestExtras);
      expect(LINUX_SYMBOL_CEILINGS[family.id]).toEqual(family.linuxSymbolCeilings);
      expect(supportedTargets(family.id, REPO)).toEqual(family.targets);
      expect(JSON.parse(readFileSync(join(REPO, family.platformsFile), "utf8"))).toEqual(family.targets);
    }

    // Release scripts must not duplicate catalog family tables or Linux symbol ceilings.
    const releaseSource = readFileSync(join(REPO, "scripts/release/native-services.mjs"), "utf8");
    expect(releaseSource).toContain("packages/native-services/catalog.json");
    expect(releaseSource).not.toContain('"nodetool-graph-runner"');
    expect(releaseSource).not.toContain('"nodetool-mcp-relay"');
    expect(releaseSource).not.toContain('"THIRD_PARTY_NOTICES.txt"');

    const stageSource = readFileSync(join(REPO, "scripts/release/stage-native-service.mjs"), "utf8");
    expect(stageSource).not.toContain('"2.28"');
    expect(stageSource).not.toContain('"3.4.25"');
    expect(stageSource).not.toContain('"2.34"');
    expect(stageSource).not.toContain('"3.4.29"');

    // OPUS-7: stage-native-service defaults macOS minOS ceiling to catalog service.macosMinOs
    const daemonFamily = NATIVE_SERVICES.find(s => s.id === "daemon");
    const runtimeFamily = NATIVE_SERVICES.find(s => s.id === "native-runtime");
    expect(resolveMacosMaxMinOs(daemonFamily, {})).toBe("11.0");
    expect(resolveMacosMaxMinOs(runtimeFamily, {})).toBe("15.0");
    expect(resolveMacosMaxMinOs(daemonFamily, { NT_MACOS_MAX_MINOS: " 12.0 " })).toBe("12.0");
    expect(resolveMacosMaxMinOs(daemonFamily, { NT_MACOS_MAX_MINOS: "   " })).toBe("11.0");
    expect(resolveMacosMaxMinOs({ id: "custom" }, {})).toBeNull();
    expect(stageSource).not.toContain("maxMinOs: env.NT_MACOS_MAX_MINOS || null");

    // Simulate CI `plan` job before `npm ci` (no node_modules, no platforms.json).
    const preCiRoot = mkdtempSync(join(tmpdir(), "pre-ci-plan-"));
    roots.push(preCiRoot);
    for (const rel of [
      CATALOG_FILE,
      "scripts/release/native-services.mjs",
      "electron/scripts/stage-daemon.mjs"
    ]) {
      const dst = join(preCiRoot, rel);
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, readFileSync(join(REPO, rel)));
    }
    const probe = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { NATIVE_SERVICES, supportedTargets } from "./scripts/release/native-services.mjs"; console.log(JSON.stringify(Object.fromEntries(NATIVE_SERVICES.map(s => [s.id, supportedTargets(s.id)]))));'
      ],
      { cwd: preCiRoot, encoding: "utf8" }
    );
    expect(probe.status, probe.stderr).toBe(0);
    expect(JSON.parse(probe.stdout)).toEqual({
      daemon: rawCatalog.families.daemon.targets,
      "native-runtime": rawCatalog.families["native-runtime"].targets
    });

    // Fail closed if legacy platforms.json ever drifts from catalog.json.
    const driftPlatforms = join(preCiRoot, rawCatalog.families["native-runtime"].platformsFile);
    mkdirSync(dirname(driftPlatforms), { recursive: true });
    writeFileSync(driftPlatforms, JSON.stringify(["darwin-arm64"]));
    expect(() => supportedTargets("native-runtime", preCiRoot)).toThrow(/disagrees with packages\/native-services\/catalog\.json/);
  });

  it("keeps every generated platform manifest and README byte-for-byte identical to PR0 (PR2)", () => {
    const hostByFamily = {
      daemon: {
        version: "0.8.21",
        repository: { type: "git", url: "https://github.com/nodetool-ai/nodetool.git", directory: "packages/daemon-client" }
      },
      "native-runtime": {
        version: "0.8.21",
        repository: { type: "git", url: "https://github.com/nodetool-ai/nodetool.git", directory: "packages/native-runtime" }
      }
    };
    const expectedManifest = (familyId, target) => {
      const [os, cpu] = target.split("-");
      const isDaemon = familyId === "daemon";
      const manifest = {
        name: isDaemon ? `@nodetool-ai/daemon-${target}` : `@nodetool-ai/native-runtime-${target}`,
        version: "0.8.21",
        description: isDaemon
          ? `The native NodeTool daemon, realtime audio, and MCP relay binaries for ${target}`
          : `The native NodeTool graph runner and shared document service binaries for ${target}`,
        license: "AGPL-3.0-only",
        repository: {
          type: "git",
          url: "https://github.com/nodetool-ai/nodetool.git",
          directory: isDaemon ? "native/daemon" : "native/graph-runner"
        },
        os: [os],
        cpu: [cpu]
      };
      if (os === "linux") {
        manifest.libc = ["glibc"];
      }
      if (!isDaemon) {
        manifest.protocolVersion = 2;
      }
      manifest.files = ["bin", "LICENSE", "README.md"];
      manifest.publishConfig = { access: "public" };
      return manifest;
    };

    const { root, bundles } = createMultiServiceFixture();
    for (const service of NATIVE_SERVICES) {
      const hostPath = join(root, service.hostDir, "package.json");
      const host = JSON.parse(readFileSync(hostPath, "utf8"));
      host.version = hostByFamily[service.id].version;
      writeFileSync(hostPath, `${JSON.stringify(host, null, 2)}\n`);
    }
    writeAllNativeServicePackages({ bundles, root });

    for (const [familyId, targets] of [
      ["daemon", ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]],
      ["native-runtime", ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"]]
    ]) {
      for (const target of targets) {
        const expectedText = `${JSON.stringify(expectedManifest(familyId, target), null, 2)}\n`;
        const generated = `${JSON.stringify(serviceManifest(familyId, target, hostByFamily[familyId]), null, 2)}\n`;
        expect(generated, `${familyId}/${target} serviceManifest`).toBe(expectedText);
        if (familyId === "daemon") {
          expect(`${JSON.stringify(daemonManifest(target, hostByFamily.daemon), null, 2)}\n`).toBe(expectedText);
        }
        const writtenPath = join(root, "packages", servicePackageDirName(familyId, target), "package.json");
        expect(readFileSync(writtenPath, "utf8"), `${familyId}/${target} written package.json`).toBe(expectedText);
      }
    }

    expect(readFileSync(join(root, "packages/daemon-linux-x64/README.md"), "utf8")).toBe(
      "# @nodetool-ai/daemon-linux-x64\n\n" +
      "Native executables (`nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`, `nodetool-realtime`, `nodetool-mcp-relay`) for linux-x64, " +
      "the local NodeTool database daemon plus the lightweight `nodetool-realtime` and `nodetool-mcp-relay` executables. " +
      "`@nodetool-ai/daemon-client` installs this package on a matching host. Do not install it directly.\n\n" +
      "These binaries are distributed under `AGPL-3.0-only`; see `LICENSE`. " +
      "The licenses of the bundled third-party software are in `bin/THIRD_PARTY_NOTICES.txt`.\n"
    );
    expect(readFileSync(join(root, "packages/native-runtime-linux-x64/README.md"), "utf8")).toBe(
      "# @nodetool-ai/native-runtime-linux-x64\n\n" +
      "Native executables (`nodetool-graph-runner`, `timeline-document-service`) for linux-x64, " +
      "the `nodetool-graph-runner` and `timeline-document-service` executables sharing one runtime library directory. " +
      "`@nodetool-ai/native-runtime` installs this package on a matching host. Do not install it directly.\n\n" +
      "These binaries are distributed under `AGPL-3.0-only`; see `LICENSE`. " +
      "The licenses of the bundled third-party software are in `bin/THIRD_PARTY_NOTICES.txt`.\n"
    );
  });

  it("packs @nodetool-ai/native-services offline for daemon and native-runtime smokes and hashes catalog.json in turbo build (PR2)", { timeout: 60_000 }, () => {
    const work = mkdtempSync(join(tmpdir(), "smoke-closure-"));
    roots.push(work);

    const daemonService = NATIVE_SERVICES.find(s => s.id === "daemon");
    const daemonClosure = packWorkspaceClosure(
      [join(REPO, daemonService.hostDir)],
      work,
      { service: daemonService, platformPackage: servicePackageName(daemonService, "linux-x64") }
    );
    expect(daemonClosure.hasExternalDeps).toBe(false);
    expect(Object.keys(daemonClosure.tarballs).sort()).toEqual([
      "@nodetool-ai/daemon-client",
      "@nodetool-ai/native-services"
    ]);

    const runtimeService = NATIVE_SERVICES.find(s => s.id === "native-runtime");
    const runtimeClosure = packWorkspaceClosure(
      [join(REPO, runtimeService.hostDir), join(REPO, "packages/service-runtime")],
      work,
      { service: runtimeService, platformPackage: servicePackageName(runtimeService, "linux-x64") }
    );
    expect(runtimeClosure.hasExternalDeps).toBe(false);
    expect(Object.keys(runtimeClosure.tarballs).sort()).toEqual([
      "@nodetool-ai/daemon-client",
      "@nodetool-ai/native-runtime",
      "@nodetool-ai/native-services",
      "@nodetool-ai/service-runtime"
    ]);

    const dry = spawnSync(
      process.execPath,
      ["scripts/run-turbo.mjs", "run", "build", "--filter=@nodetool-ai/native-services", "--dry=json"],
      { cwd: REPO, encoding: "utf8", timeout: 30_000 }
    );
    expect(dry.status, dry.stderr).toBe(0);
    const plan = JSON.parse(dry.stdout);
    const task = plan.tasks.find(entry => entry.taskId === "@nodetool-ai/native-services#build");
    expect(task).toBeDefined();
    expect(Object.hasOwn(task.inputs, "catalog.json")).toBe(true);
  });
});
