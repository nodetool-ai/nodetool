import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import {
  applyElectronDaemonEnv,
  daemonBinaryName,
  findBundledDaemonBinary,
  findBundledGraphRunnerBinary,
  findBundledRealtimeBinary,
  findBundledSchedulerBinary,
  graphRunnerBinaryName,
  hasRequiredDaemonModules,
  realtimeBinaryName,
  resolveElectronDaemonEnv,
  schedulerBinaryName,
} from "../daemon";

function createFakeDaemonLayout(
  dir: string,
  options: {
    platform?: NodeJS.Platform;
    descriptors?: boolean;
    migrateBin?: boolean;
    macResourcesModules?: boolean;
  } = {}
): string {
  const platform = options.platform ?? process.platform;
  const binDir = options.macResourcesModules ? path.join(dir, "Helpers") : dir;
  fs.mkdirSync(binDir, { recursive: true });
  const binPath = path.join(binDir, daemonBinaryName(platform));
  fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n");
  if (platform !== "win32") {
    fs.chmodSync(binPath, 0o755);
  }
  const modulesDir = options.macResourcesModules
    ? path.join(dir, "Resources", "modules")
    : path.join(binDir, "modules");
  fs.mkdirSync(modulesDir, { recursive: true });
  if (options.descriptors !== false) {
    fs.writeFileSync(path.join(modulesDir, "descriptors.json"), "{}");
  }
  if (options.migrateBin !== false) {
    fs.writeFileSync(path.join(modulesDir, "migrate.bin"), "bin");
  }
  return binPath;
}

describe("electron daemon discovery", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nodetool-electron-daemon-"));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("daemonBinaryName uses .exe on win32 only", () => {
    expect(daemonBinaryName("win32")).toBe("nodetool-daemon.exe");
    expect(daemonBinaryName("darwin")).toBe("nodetool-daemon");
    expect(daemonBinaryName("linux")).toBe("nodetool-daemon");
  });

  test("hasRequiredDaemonModules requires both descriptors.json and migrate.bin", () => {
    const complete = createFakeDaemonLayout(path.join(tmpRoot, "complete"));
    expect(hasRequiredDaemonModules(complete)).toBe(true);

    const noDescriptors = createFakeDaemonLayout(path.join(tmpRoot, "no-desc"), {
      descriptors: false,
    });
    expect(hasRequiredDaemonModules(noDescriptors)).toBe(false);

    const noMigrate = createFakeDaemonLayout(path.join(tmpRoot, "no-mig"), {
      migrateBin: false,
    });
    expect(hasRequiredDaemonModules(noMigrate)).toBe(false);
  });

  test("hasRequiredDaemonModules accepts macOS Helpers binary with ../Resources/modules", () => {
    const helperBin = createFakeDaemonLayout(path.join(tmpRoot, "Contents"), {
      platform: "darwin",
      macResourcesModules: true,
    });
    expect(hasRequiredDaemonModules(helperBin, { platform: "darwin" })).toBe(true);
  });

  test("packaged mode discovers resources/daemon/nodetool-daemon with modules", () => {
    const resourcesPath = path.join(tmpRoot, "Contents", "Resources");
    const bundled = createFakeDaemonLayout(path.join(resourcesPath, "daemon"));

    const found = findBundledDaemonBinary({
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    });
    expect(found).toBe(bundled);
  });

  test("packaged mode ignores resources/daemon binary missing modules/descriptors.json", () => {
    const resourcesPath = path.join(tmpRoot, "Contents", "Resources");
    createFakeDaemonLayout(path.join(resourcesPath, "daemon"), { descriptors: false });

    const found = findBundledDaemonBinary({
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    });
    expect(found).toBeNull();
  });

  test("dev mode prefers electron/daemon over native/daemon/build-release and build", () => {
    const electronDir = path.join(tmpRoot, "electron");
    const buildBin = createFakeDaemonLayout(
      path.join(tmpRoot, "native", "daemon", "build", "server")
    );
    expect(
      findBundledDaemonBinary({
        isPackaged: false,
        resourcesPath: "",
        electronDir,
        repoRoot: tmpRoot,
      })
    ).toBe(buildBin);

    const releaseBin = createFakeDaemonLayout(
      path.join(tmpRoot, "native", "daemon", "build-release", "server")
    );
    expect(
      findBundledDaemonBinary({
        isPackaged: false,
        resourcesPath: "",
        electronDir,
        repoRoot: tmpRoot,
      })
    ).toBe(releaseBin);

    const stagedBin = createFakeDaemonLayout(path.join(electronDir, "daemon"));
    expect(
      findBundledDaemonBinary({
        isPackaged: false,
        resourcesPath: "",
        electronDir,
        repoRoot: tmpRoot,
      })
    ).toBe(stagedBin);
  });

  test("resolveElectronDaemonEnv injects NODETOOL_DAEMON_PATH when daemon bundle exists", () => {
    const resourcesPath = path.join(tmpRoot, "Resources");
    const bundled = createFakeDaemonLayout(path.join(resourcesPath, "daemon"));

    expect(
      resolveElectronDaemonEnv({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        env: {},
      })
    ).toEqual({ NODETOOL_DAEMON_PATH: bundled });
  });

  test("resolveElectronDaemonEnv skips daemon when NODETOOL_DAEMON=0 or DATABASE_URL is set", () => {
    const resourcesPath = path.join(tmpRoot, "Resources");
    createFakeDaemonLayout(path.join(resourcesPath, "daemon"));

    expect(
      resolveElectronDaemonEnv({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        env: { NODETOOL_DAEMON: "0" },
      })
    ).toEqual({});

    expect(
      resolveElectronDaemonEnv({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        env: { DATABASE_URL: "postgres://user:pass@localhost/nodetool" },
      })
    ).toEqual({ NODETOOL_DAEMON: "0" });
  });

  test("W2-21: applyElectronDaemonEnv disables daemon and strips inherited NODETOOL_DAEMON_PATH when DATABASE_URL is set", () => {
    const resourcesPath = path.join(tmpRoot, "Resources");
    createFakeDaemonLayout(path.join(resourcesPath, "daemon"));

    const backendEnv: Record<string, string> = {
      DATABASE_URL: "postgres://user:pass@localhost/nodetool",
      NODETOOL_DAEMON_PATH: "/inherited/nodetool-daemon",
    };
    const outcome = applyElectronDaemonEnv(backendEnv, {
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    });
    expect(outcome).toEqual({ mode: "disabled" });
    expect(backendEnv.NODETOOL_DAEMON).toBe("0");
    expect(backendEnv.NODETOOL_DAEMON_PATH).toBeUndefined();
  });

  test("W2-4: stage-daemon.mjs populates daemon bundle satisfying findBundledDaemonBinary and hasRequiredDaemonModules", () => {
    const buildDir = path.join(tmpRoot, "build-server");
    createFakeDaemonLayout(buildDir);
    const schedulerBin = path.join(
      buildDir,
      process.platform === "win32" ? "nodetool-scheduler.exe" : "nodetool-scheduler"
    );
    fs.writeFileSync(schedulerBin, "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") {
      fs.chmodSync(schedulerBin, 0o755);
    }

    const resourcesPath = path.join(tmpRoot, "packed-resources");
    const stageDir = path.join(resourcesPath, "daemon");
    const stageScript = path.resolve(__dirname, "..", "..", "scripts", "stage-daemon.mjs");
    execFileSync(process.execPath, [stageScript, "--source", buildDir, "--out", stageDir], {
      stdio: "pipe",
    });

    const found = findBundledDaemonBinary({
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    });
    expect(found).toBe(path.join(stageDir, daemonBinaryName()));
    expect(hasRequiredDaemonModules(found!)).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          stageDir,
          process.platform === "win32" ? "nodetool-scheduler.exe" : "nodetool-scheduler"
        )
      )
    ).toBe(true);
  });

  test("W2-4: build-daemon.mjs stages prebuilt bundle directly without invoking CMake", () => {
    const prebuiltDir = path.join(tmpRoot, "prebuilt-daemon");
    createFakeDaemonLayout(prebuiltDir);
    const stageDir = path.join(tmpRoot, "staged-from-prebuilt");
    const buildScript = path.resolve(__dirname, "..", "..", "scripts", "build-daemon.mjs");
    execFileSync(
      process.execPath,
      [buildScript, "--prebuilt", prebuiltDir, "--out", stageDir],
      { stdio: "pipe" }
    );
    const binPath = path.join(stageDir, daemonBinaryName());
    expect(fs.existsSync(binPath)).toBe(true);
    expect(hasRequiredDaemonModules(binPath)).toBe(true);
  });

  test("W3-4 & W3-19: stage-daemon.mjs parses OS dynamic deps, bundles Windows PE DLLs, and verifies missing DLLs", () => {
    const stageScriptUrl = new URL(
      `file://${path.resolve(__dirname, "..", "..", "scripts", "stage-daemon.mjs")}`
    ).href;
    const buildScriptUrl = new URL(
      `file://${path.resolve(__dirname, "..", "..", "scripts", "build-daemon.mjs")}`
    ).href;
    const probeDir = path.join(tmpRoot, "win-pe-probe");
    const script = `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import path from "node:path";
      import {
        isMacSystemLib,
        isLinuxSystemLib,
        isWindowsSystemDll,
        parseOtoolDependencies,
        parseOtoolRpaths,
        parseLddOutput,
        parsePeImports,
        stageDaemon,
        verifyStagedDaemon,
      } from ${JSON.stringify(stageScriptUrl)};
      import { buildDaemonCmakeArgs } from ${JSON.stringify(buildScriptUrl)};

      // OS allowlists
      assert.equal(isMacSystemLib("/usr/lib/libSystem.B.dylib"), true);
      assert.equal(isMacSystemLib("/System/Library/Frameworks/Security.framework/Versions/A/Security"), true);
      assert.equal(isMacSystemLib("/opt/homebrew/opt/vips/lib/libvips-cpp.42.dylib"), false);

      assert.equal(isLinuxSystemLib("libc.so.6"), true);
      assert.equal(isLinuxSystemLib("libstdc++.so.6"), true);
      assert.equal(isLinuxSystemLib("libvips-cpp.so.42"), false);

      assert.equal(isWindowsSystemDll("KERNEL32.dll"), true);
      assert.equal(isWindowsSystemDll("api-ms-win-crt-runtime-l1-1-0.dll"), true);
      assert.equal(isWindowsSystemDll("vips-42.dll"), false);

      // otool / ldd parsers
      const otool = [
        "/tmp/nodetool-daemon:",
        "\\t/usr/lib/libz.1.dylib (compatibility version 1.0.0, current version 1.2.12)",
        "\\t/opt/homebrew/opt/vips/lib/libvips-cpp.42.dylib (compatibility version 63.0.0, current version 63.7.0)",
      ].join("\\n");
      assert.deepEqual(parseOtoolDependencies(otool), [
        "/usr/lib/libz.1.dylib",
        "/opt/homebrew/opt/vips/lib/libvips-cpp.42.dylib",
      ]);

      const otoolL = [
        "Load command 24",
        "          cmd LC_RPATH",
        "      cmdsize 40",
        "         path @loader_path/lib (offset 12)",
      ].join("\\n");
      assert.deepEqual(parseOtoolRpaths(otoolL), ["@loader_path/lib"]);

      const ldd = [
        "\\tlinux-vdso.so.1 (0x00007fff)",
        "\\tlibvips-cpp.so.42 => /opt/nt-graph-runner-deps/lib/libvips-cpp.so.42 (0x00007f00)",
        "\\tlibmissing.so.1 => not found",
        "\\t/lib64/ld-linux-x86-64.so.2 (0x00007f11)",
      ].join("\\n");
      assert.deepEqual(parseLddOutput(ldd), [
        { soname: "libvips-cpp.so.42", resolvedPath: "/opt/nt-graph-runner-deps/lib/libvips-cpp.so.42", notFound: false },
        { soname: "libmissing.so.1", resolvedPath: null, notFound: true },
        { soname: "ld-linux-x86-64.so.2", resolvedPath: "/lib64/ld-linux-x86-64.so.2", notFound: false },
      ]);

      // Build a minimal synthetic PE32+ executable importing KERNEL32.dll and vips-42.dll
      function makeSyntheticPe(dllNames) {
        const buf = Buffer.alloc(0x400);
        buf.write("MZ", 0, "ascii");
        buf.writeUInt32LE(0x80, 0x3c); // e_lfanew
        buf.write("PE\\0\\0", 0x80, "ascii");
        buf.writeUInt16LE(1, 0x80 + 6); // NumberOfSections
        const optHeaderSize = 240;
        buf.writeUInt16LE(optHeaderSize, 0x80 + 20);
        const opt = 0x80 + 24;
        buf.writeUInt16LE(0x20b, opt); // PE32+
        const importRva = 0x2000;
        buf.writeUInt32LE(importRva, opt + 112 + 8);
        buf.writeUInt32LE((dllNames.length + 1) * 20, opt + 112 + 12);
        const sec = opt + optHeaderSize;
        buf.writeUInt32LE(0x200, sec + 8); // VirtualSize
        buf.writeUInt32LE(0x2000, sec + 12); // VirtualAddress
        buf.writeUInt32LE(0x200, sec + 16); // SizeOfRawData
        buf.writeUInt32LE(0x200, sec + 20); // PointerToRawData
        let strOffset = 0x200 + (dllNames.length + 1) * 20;
        for (let i = 0; i < dllNames.length; i++) {
          const desc = 0x200 + i * 20;
          const nameRva = 0x2000 + (strOffset - 0x200);
          buf.writeUInt32LE(1, desc); // OriginalFirstThunk non-zero
          buf.writeUInt32LE(nameRva, desc + 12);
          buf.write(dllNames[i] + "\\0", strOffset, "ascii");
          strOffset += dllNames[i].length + 1;
        }
        return buf;
      }

      const exePe = makeSyntheticPe(["KERNEL32.dll", "vips-42.dll"]);
      const vipsPe = makeSyntheticPe(["KERNEL32.dll", "glib-2.0-0.dll"]);
      const glibPe = makeSyntheticPe(["KERNEL32.dll"]);
      assert.deepEqual(parsePeImports(exePe), ["KERNEL32.dll", "vips-42.dll"]);

      const root = ${JSON.stringify(probeDir)};
      const srcDir = path.join(root, "src");
      const vcpkgBin = path.join(root, "vcpkg-bin");
      const stageDir = path.join(root, "stage");
      fs.mkdirSync(path.join(srcDir, "modules"), { recursive: true });
      fs.mkdirSync(vcpkgBin, { recursive: true });
      fs.writeFileSync(path.join(srcDir, "nodetool-daemon.exe"), exePe);
      fs.writeFileSync(path.join(srcDir, "modules", "descriptors.json"), "{}");
      fs.writeFileSync(path.join(srcDir, "modules", "migrate.bin"), "stub");
      fs.writeFileSync(path.join(vcpkgBin, "vips-42.dll"), vipsPe);
      fs.writeFileSync(path.join(vcpkgBin, "glib-2.0-0.dll"), glibPe);

      const res = stageDaemon({
        sourceDir: srcDir,
        stageDir,
        platform: "win32",
        env: {},
        libSearchDirs: [vcpkgBin],
        verify: true,
        skipSmoke: true,
      });
      assert.deepEqual(res.bundledLibs, ["glib-2.0-0.dll", "vips-42.dll"]);
      assert.equal(fs.existsSync(path.join(stageDir, "vips-42.dll")), true);
      assert.equal(fs.existsSync(path.join(stageDir, "glib-2.0-0.dll")), true);

      // Removing a transitive DLL causes verifyStagedDaemon to fail closed.
      fs.rmSync(path.join(stageDir, "glib-2.0-0.dll"));
      assert.throws(
        () => verifyStagedDaemon({ stageDir, platform: "win32", skipSmoke: true }),
        /Missing bundled Windows DLL "glib-2\\.0-0\\.dll"/
      );

      // W3-19: buildDaemonCmakeArgs passes explicit macOS arch for x64 and arm64
      const x64Args = buildDaemonCmakeArgs({ platform: "darwin", arch: "x64" });
      assert.ok(x64Args.configure.includes("-DCMAKE_OSX_ARCHITECTURES=x86_64"));
      const arm64Args = buildDaemonCmakeArgs({ platform: "darwin", arch: "arm64" });
      assert.ok(arm64Args.configure.includes("-DCMAKE_OSX_ARCHITECTURES=arm64"));
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      stdio: "pipe",
    });
  });

  test("resolveElectronDaemonEnv preserves an explicit NODETOOL_DAEMON_PATH override", () => {
    const resourcesPath = path.join(tmpRoot, "Resources");
    createFakeDaemonLayout(path.join(resourcesPath, "daemon"));

    expect(
      resolveElectronDaemonEnv({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        env: { NODETOOL_DAEMON_PATH: "/custom/path/nodetool-daemon" },
      })
    ).toEqual({ NODETOOL_DAEMON_PATH: "/custom/path/nodetool-daemon" });
  });

  test("companion binary names use .exe on win32 only", () => {
    expect(schedulerBinaryName("win32")).toBe("nodetool-scheduler.exe");
    expect(schedulerBinaryName("darwin")).toBe("nodetool-scheduler");
    expect(realtimeBinaryName("win32")).toBe("nodetool-realtime.exe");
    expect(realtimeBinaryName("linux")).toBe("nodetool-realtime");
    expect(graphRunnerBinaryName("win32")).toBe("nodetool-graph-runner.exe");
    expect(graphRunnerBinaryName("darwin")).toBe("nodetool-graph-runner");
  });

  test("discovers and wires scheduler, realtime, and graph-runner paths alongside daemon", () => {
    const resourcesPath = path.join(tmpRoot, "Contents", "Resources");
    const daemonDir = path.join(resourcesPath, "daemon");
    const nativeRuntimeDir = path.join(resourcesPath, "native-runtime");
    const daemonPath = createFakeDaemonLayout(daemonDir);
    const writeExe = (dir: string, name: string): string => {
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") {
        fs.chmodSync(filePath, 0o755);
      }
      return filePath;
    };
    const schedulerPath = writeExe(daemonDir, schedulerBinaryName());
    const realtimePath = writeExe(daemonDir, realtimeBinaryName());
    const graphRunnerPath = writeExe(nativeRuntimeDir, graphRunnerBinaryName());

    const opts = {
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    };
    expect(findBundledSchedulerBinary(opts)).toBe(schedulerPath);
    expect(findBundledRealtimeBinary(opts)).toBe(realtimePath);
    expect(findBundledGraphRunnerBinary(opts)).toBe(graphRunnerPath);

    expect(resolveElectronDaemonEnv({ ...opts, env: {} })).toEqual({
      NODETOOL_DAEMON_PATH: daemonPath,
      NODETOOL_SCHEDULER_PATH: schedulerPath,
      NODETOOL_REALTIME_PATH: realtimePath,
      NODETOOL_GRAPH_RUNNER_PATH: graphRunnerPath,
    });

    const backendEnv: Record<string, string> = {
      NODETOOL_REALTIME_PATH: "/custom/nodetool-realtime",
    };
    const outcome = applyElectronDaemonEnv(backendEnv, opts);
    expect(outcome).toEqual({
      mode: "daemon",
      daemonPath,
      schedulerPath,
      realtimePath: "/custom/nodetool-realtime",
      graphRunnerPath,
    });
    expect(backendEnv.NODETOOL_DAEMON_PATH).toBe(daemonPath);
    expect(backendEnv.NODETOOL_SCHEDULER_PATH).toBe(schedulerPath);
    expect(backendEnv.NODETOOL_REALTIME_PATH).toBe("/custom/nodetool-realtime");
    expect(backendEnv.NODETOOL_GRAPH_RUNNER_PATH).toBe(graphRunnerPath);
  });

  test("applyElectronDaemonEnv keeps realtime and graph-runner when daemon mode is disabled", () => {
    const resourcesPath = path.join(tmpRoot, "Resources");
    const daemonDir = path.join(resourcesPath, "daemon");
    const nativeRuntimeDir = path.join(resourcesPath, "native-runtime");
    createFakeDaemonLayout(daemonDir);
    const writeExe = (dir: string, name: string): string => {
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") {
        fs.chmodSync(filePath, 0o755);
      }
      return filePath;
    };
    writeExe(daemonDir, schedulerBinaryName());
    const realtimePath = writeExe(daemonDir, realtimeBinaryName());
    const graphRunnerPath = writeExe(nativeRuntimeDir, graphRunnerBinaryName());

    const backendEnv: Record<string, string> = { NODETOOL_DAEMON: "0" };
    const outcome = applyElectronDaemonEnv(backendEnv, {
      isPackaged: true,
      resourcesPath,
      electronDir: path.join(tmpRoot, "electron"),
      repoRoot: tmpRoot,
    });
    expect(outcome).toEqual({
      mode: "disabled",
      realtimePath,
      graphRunnerPath,
    });
    expect(backendEnv.NODETOOL_DAEMON_PATH).toBeUndefined();
    expect(backendEnv.NODETOOL_SCHEDULER_PATH).toBeUndefined();
    expect(backendEnv.NODETOOL_REALTIME_PATH).toBe(realtimePath);
    expect(backendEnv.NODETOOL_GRAPH_RUNNER_PATH).toBe(graphRunnerPath);
  });

  describe("PR1 contract fixtures: companion assets and applyElectronDaemonEnv matrix", () => {
    test.each([
      {
        name: "packaged resources/daemon missing descriptors.json returns null",
        descriptors: false,
        migrateBin: true,
        expectedFound: false,
      },
      {
        name: "packaged resources/daemon missing migrate.bin returns null",
        descriptors: true,
        migrateBin: false,
        expectedFound: false,
      },
      {
        name: "packaged resources/daemon missing both descriptors.json and migrate.bin returns null",
        descriptors: false,
        migrateBin: false,
        expectedFound: false,
      },
      {
        name: "packaged resources/daemon with both descriptors.json and migrate.bin is accepted",
        descriptors: true,
        migrateBin: true,
        expectedFound: true,
      },
    ])("$name", ({ descriptors, migrateBin, expectedFound }) => {
      const resourcesPath = path.join(tmpRoot, "Contents", "Resources");
      const bundled = createFakeDaemonLayout(path.join(resourcesPath, "daemon"), {
        descriptors,
        migrateBin,
      });

      const found = findBundledDaemonBinary({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
      });
      expect(found).toBe(expectedFound ? bundled : null);
    });

    test("packaged darwin falls back from incomplete resources/daemon to Contents/Helpers paired with Contents/Resources/modules", () => {
      const contentsDir = path.join(tmpRoot, "App.app", "Contents");
      const resourcesPath = path.join(contentsDir, "Resources");
      // Incomplete resources/daemon (missing migrate.bin) must be skipped.
      createFakeDaemonLayout(path.join(resourcesPath, "daemon"), {
        platform: "darwin",
        descriptors: true,
        migrateBin: false,
      });
      // Complete Contents/Helpers/nodetool-daemon with Contents/Resources/modules/{descriptors.json,migrate.bin}.
      const helperBin = createFakeDaemonLayout(contentsDir, {
        platform: "darwin",
        macResourcesModules: true,
        descriptors: true,
        migrateBin: true,
      });

      const found = findBundledDaemonBinary({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        platform: "darwin",
        isExecutable: (candidate) => fs.existsSync(candidate),
      });
      expect(found).toBe(helperBin);
    });

    test.each([
      { name: "darwin Helpers missing migrate.bin is rejected", descriptors: true, migrateBin: false },
      { name: "darwin Helpers missing descriptors.json is rejected", descriptors: false, migrateBin: true },
    ])("$name", ({ descriptors, migrateBin }) => {
      const contentsDir = path.join(tmpRoot, "Incomplete.app", "Contents");
      const resourcesPath = path.join(contentsDir, "Resources");
      createFakeDaemonLayout(contentsDir, {
        platform: "darwin",
        macResourcesModules: true,
        descriptors,
        migrateBin,
      });

      const found = findBundledDaemonBinary({
        isPackaged: true,
        resourcesPath,
        electronDir: path.join(tmpRoot, "electron"),
        repoRoot: tmpRoot,
        platform: "darwin",
        isExecutable: (candidate) => fs.existsSync(candidate),
      });
      expect(found).toBeNull();
    });

    test("hasRequiredDaemonModules only checks ../Resources/modules on darwin, never linux or win32", () => {
      const contentsDir = path.join(tmpRoot, "Bundle", "Contents");
      const helperBin = path.join(contentsDir, "Helpers", "nodetool-daemon");
      const resourcesModules = path.join(contentsDir, "Resources", "modules");
      const present = new Set([
        path.join(resourcesModules, "descriptors.json"),
        path.join(resourcesModules, "migrate.bin"),
      ]);
      const exists = (filePath: string) => present.has(filePath);

      expect(hasRequiredDaemonModules(helperBin, { platform: "darwin", exists })).toBe(true);
      expect(hasRequiredDaemonModules(helperBin, { platform: "linux", exists })).toBe(false);
      expect(
        hasRequiredDaemonModules(path.join(contentsDir, "Helpers", "nodetool-daemon.exe"), {
          platform: "win32",
          exists,
        })
      ).toBe(false);
    });

    test("dev mode skips incomplete electron/daemon missing migrate.bin and falls back to complete build-release", () => {
      const electronDir = path.join(tmpRoot, "electron");
      createFakeDaemonLayout(path.join(electronDir, "daemon"), {
        descriptors: true,
        migrateBin: false,
      });
      const releaseBin = createFakeDaemonLayout(
        path.join(tmpRoot, "native", "daemon", "build-release", "server")
      );

      const found = findBundledDaemonBinary({
        isPackaged: false,
        resourcesPath: "",
        electronDir,
        repoRoot: tmpRoot,
      });
      expect(found).toBe(releaseBin);
    });

    test("packaged mode rejects non-executable daemon binary on POSIX and empty resourcesPath", () => {
      const resourcesPath = path.join(tmpRoot, "Contents", "Resources");
      const bundled = createFakeDaemonLayout(path.join(resourcesPath, "daemon"));
      if (process.platform !== "win32") {
        fs.chmodSync(bundled, 0o644);
        expect(
          findBundledDaemonBinary({
            isPackaged: true,
            resourcesPath,
            electronDir: path.join(tmpRoot, "electron"),
            repoRoot: tmpRoot,
          })
        ).toBeNull();
      }

      expect(
        findBundledDaemonBinary({
          isPackaged: true,
          resourcesPath: "",
          electronDir: path.join(tmpRoot, "electron"),
          repoRoot: tmpRoot,
        })
      ).toBeNull();
    });

    interface ApplyEnvCase {
      readonly name: string;
      readonly initialEnv: Readonly<Record<string, string>>;
      readonly withBundle: boolean;
      readonly expectedOutcome:
        | { readonly mode: "daemon"; readonly daemonPath: string }
        | { readonly mode: "disabled" }
        | { readonly mode: "default" }
        | "bundled";
      readonly expectedDaemonEnv: string | undefined;
      readonly expectedPath: string | "bundled" | undefined;
    }

    const applyEnvCases: readonly ApplyEnvCase[] = [
      {
        name: "NODETOOL_DAEMON=0 disables daemon and deletes inherited NODETOOL_DAEMON_PATH",
        initialEnv: {
          NODETOOL_DAEMON: "0",
          NODETOOL_DAEMON_PATH: "/inherited/nodetool-daemon",
        },
        withBundle: true,
        expectedOutcome: { mode: "disabled" },
        expectedDaemonEnv: "0",
        expectedPath: undefined,
      },
      {
        name: "DATABASE_URL overrides NODETOOL_DAEMON=1, sets NODETOOL_DAEMON=0, and deletes inherited NODETOOL_DAEMON_PATH",
        initialEnv: {
          DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool",
          NODETOOL_DAEMON: "1",
          NODETOOL_DAEMON_PATH: "/inherited/nodetool-daemon",
        },
        withBundle: true,
        expectedOutcome: { mode: "disabled" },
        expectedDaemonEnv: "0",
        expectedPath: undefined,
      },
      {
        name: "whitespace-only DATABASE_URL does not disable daemon and injects bundled NODETOOL_DAEMON_PATH",
        initialEnv: {
          DATABASE_URL: "   ",
        },
        withBundle: true,
        expectedOutcome: "bundled",
        expectedDaemonEnv: undefined,
        expectedPath: "bundled",
      },
      {
        name: "explicit NODETOOL_DAEMON_PATH (trimmed) is preserved and returns mode daemon",
        initialEnv: {
          NODETOOL_DAEMON_PATH: "  /custom/nodetool-daemon  ",
        },
        withBundle: true,
        expectedOutcome: { mode: "daemon", daemonPath: "/custom/nodetool-daemon" },
        expectedDaemonEnv: undefined,
        expectedPath: "/custom/nodetool-daemon",
      },
      {
        name: "clean env with bundled binary injects NODETOOL_DAEMON_PATH and returns mode daemon",
        initialEnv: {},
        withBundle: true,
        expectedOutcome: "bundled",
        expectedDaemonEnv: undefined,
        expectedPath: "bundled",
      },
      {
        name: "clean env without bundled binary (or incomplete assets) returns mode default and leaves NODETOOL_DAEMON_PATH unset",
        initialEnv: {},
        withBundle: false,
        expectedOutcome: { mode: "default" },
        expectedDaemonEnv: undefined,
        expectedPath: undefined,
      },
    ];

    test.each(applyEnvCases)(
      "applyElectronDaemonEnv: $name",
      ({ initialEnv, withBundle, expectedOutcome, expectedDaemonEnv, expectedPath }) => {
        const resourcesPath = path.join(tmpRoot, "Resources");
        const bundled = withBundle
          ? createFakeDaemonLayout(path.join(resourcesPath, "daemon"))
          : createFakeDaemonLayout(path.join(resourcesPath, "daemon"), { migrateBin: false });

        const backendEnv: Record<string, string> = { ...initialEnv };
        const outcome = applyElectronDaemonEnv(backendEnv, {
          isPackaged: true,
          resourcesPath,
          electronDir: path.join(tmpRoot, "electron"),
          repoRoot: tmpRoot,
        });

        if (expectedOutcome === "bundled") {
          expect(outcome).toEqual({ mode: "daemon", daemonPath: bundled });
        } else {
          expect(outcome).toEqual(expectedOutcome);
        }
        expect(backendEnv.NODETOOL_DAEMON).toBe(expectedDaemonEnv);
        expect(backendEnv.NODETOOL_DAEMON_PATH).toBe(
          expectedPath === "bundled" ? bundled : expectedPath
        );
      }
    );
  });
});
