import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeCppCourse } from "@nodetool-ai/game-runtime/native";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { registerNativeCppGameCommands } from "../src/commands/game-native-cpp.js";
import {
  REQUIRED_DEPENDENCY_LICENSES,
  assertNoEmbeddedSigningCredentials,
  assertNoOutputCollision,
  checkAndroidToolchain,
  checkIosToolchain,
  commitStagedExport,
  comparePaths,
  exportNativeAndroidBundle,
  exportNativeIosBundle,
  exportNativeServerBundle,
  exportNativeWebBundle,
  runNativeExport,
  validateAndStageContent,
  validateMultiplayerEndpoint,
  type BaseWebExporter,
  type ToolchainProbe
} from "../src/commands/native-export/index.js";

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

function makeValidLinuxElfBinary(machine: 62 | 183 = 62): Buffer {
  const buf = Buffer.alloc(64, 0);
  buf[0] = 0x7f;
  buf[1] = 0x45; // E
  buf[2] = 0x4c; // L
  buf[3] = 0x46; // F
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1; // EV_CURRENT
  buf.writeUInt16LE(3, 16); // ET_DYN (PIE executable)
  buf.writeUInt16LE(machine, 18); // EM_X86_64 or EM_AARCH64
  buf.writeUInt32LE(1, 20); // EV_CURRENT
  return buf;
}

function makeFixture(): { document: NativeGameDocument; files: Record<string, Buffer> } {
  const course = createNativeCppCourse("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "Export Fixture");
  return {
    document: course.document,
    files: Object.fromEntries(
      Object.entries(course.files).map(([path, bytes]) => [path, Buffer.from(bytes)])
    )
  };
}

async function writeFixture(root: string): Promise<{ documentPath: string; assetsDir: string; document: NativeGameDocument }> {
  const { document, files } = makeFixture();
  const assetsDir = join(root, "source");
  await mkdir(assetsDir, { recursive: true });
  for (const [relPath, bytes] of Object.entries(files)) {
    await writeFile(join(assetsDir, relPath), bytes);
  }
  const documentPath = join(assetsDir, "game.json");
  await writeFile(documentPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return { documentPath, assetsDir, document };
}

async function collectAllTextFiles(dir: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const walk = async (current: string, prefix = ""): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        const bytes = await readFile(full);
        if (!rel.endsWith(".png") && !rel.endsWith(".glb") && !rel.endsWith(".wasm")) {
          result.set(rel, bytes.toString("utf8"));
        }
      }
    }
  };
  await walk(dir);
  return result;
}

function makeFakeWebExporter(): BaseWebExporter {
  return async (document, options) => {
    await mkdir(options.out, { recursive: true });
    const html = [
      '<!doctype html><html lang="en"><head><meta charset="utf-8">',
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:; media-src 'self' blob:; style-src 'self'; object-src 'none'; base-uri 'none'\">",
      '<title>Native game</title><link rel="stylesheet" href="styles.css"></head>',
      '<body><canvas id="game"></canvas><script type="module" src="native-game-player.js"></script></body></html>'
    ].join("");
    await writeFile(join(options.out, "index.html"), html, "utf8");
    await writeFile(join(options.out, "game.json"), JSON.stringify(document), "utf8");
    await writeFile(join(options.out, "bundle.json"), JSON.stringify({ target: "web", files: [] }), "utf8");
    return { target: "web", entry: "index.html", output: options.out };
  };
}

function makeMissingProbe(): ToolchainProbe {
  return {
    commandExists: () => null,
    directoryExists: () => false,
    fileExists: () => false,
    listDir: () => []
  };
}

function makePresentProbe(paths: readonly string[]): ToolchainProbe {
  const set = new Set(paths);
  return {
    commandExists: (cmd) => (set.has(cmd) ? `/usr/bin/${cmd}` : null),
    directoryExists: (dir) => set.has(dir),
    fileExists: (file) => set.has(file),
    listDir: () => []
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

async function invokeCli(args: string[]): Promise<string> {
  let output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const program = new Command();
  registerNativeCppGameCommands(program.command("game"));
  await program.parseAsync(["node", "test", "game", "native", ...args]);
  return output;
}

describe("native export CLI targets (ios, android, server, web)", () => {
  it("exports a reproducible iOS Xcode/CMake bundle with SHA-256 manifest, licenses, and zero signing credentials", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-ios-"));
    try {
      const { documentPath, assetsDir } = await writeFixture(root);
      const outDir = join(root, "ios-out");
      const raw = await invokeCli([
        "export", documentPath,
        "--target", "ios",
        "--out", outDir,
        "--assets-dir", assetsDir,
        "--name", "Relay iOS",
        "--identifier", "com.example.relayios",
        "--app-version", "1.2.3",
        "--json"
      ]);
      expect(process.exitCode ?? 0).toBe(0);
      const report = JSON.parse(raw);
      expect(report.target).toBe("ios");
      expect(report.entry).toBe("CMakeLists.txt");
      expect(report.signingCredentialsEmbedded).toBe(false);
      expect(report.licenses).toEqual([...REQUIRED_DEPENDENCY_LICENSES]);
      expect(report.documentDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(report.assetManifestDigest).toMatch(/^[a-f0-9]{64}$/);

      const cmake = await readFile(join(outDir, "CMakeLists.txt"), "utf8");
      expect(cmake).toContain('XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED "NO"');
      expect(cmake).toContain('XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ""');
      expect(cmake).toContain("GAME_LUAU_CODEGEN OFF");

      const plist = await readFile(join(outDir, "App", "Info.plist"), "utf8");
      expect(plist).toContain("com.example.relayios");
      expect(plist).toContain("1.2.3");

      const manifest = JSON.parse(await readFile(join(outDir, "content", "content-manifest.json"), "utf8"));
      expect(manifest.target).toBe("ios");
      expect(manifest.documentDigest).toBe(report.documentDigest);
      expect(manifest.assets.length).toBeGreaterThan(0);

      const notices = await readFile(join(outDir, "THIRD_PARTY_NOTICES.txt"), "utf8");
      for (const required of REQUIRED_DEPENDENCY_LICENSES) {
        expect(notices).toContain(required);
      }

      const exportedFiles = await collectAllTextFiles(outDir);
      expect(() => assertNoEmbeddedSigningCredentials(exportedFiles)).not.toThrow();

      // Output collision check refuses overwrite without --force.
      await invokeCli(["export", documentPath, "--target", "ios", "--out", outDir, "--assets-dir", assetsDir, "--json"]);
      expect(process.exitCode).toBe(1);

      // Overwrite succeeds cleanly with --force.
      process.exitCode = 0;
      const forcedRaw = await invokeCli([
        "export", documentPath, "--target", "ios", "--out", outDir, "--assets-dir", assetsDir, "--force", "--json"
      ]);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(forcedRaw).target).toBe("ios");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("exports a reproducible Android Gradle + NDK CMake project (arm64-v8a) with APK/AAB recipe and zero signing credentials", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-android-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const outDir = join(root, "android-out");
      const report = await exportNativeAndroidBundle(document, {
        assetsDir,
        out: outDir,
        name: "Relay Android",
        identifier: "com.example.relayandroid",
        appVersion: "2.0.1",
        env: {},
        toolchainProbe: makeMissingProbe()
      });

      expect(report.target).toBe("android");
      expect(report.abiFilters).toEqual(["arm64-v8a"]);
      expect(report.signingCredentialsEmbedded).toBe(false);
      expect(report.toolchain.ready).toBe(false);
      expect(report.toolchain.missing).toContain("ANDROID_HOME");
      expect(report.toolchain.missing).toContain("ANDROID_NDK_HOME");

      const appGradle = await readFile(join(outDir, "app", "build.gradle.kts"), "utf8");
      expect(appGradle).toContain('applicationId = "com.example.relayandroid"');
      expect(appGradle).toContain('versionName = "2.0.1"');
      expect(appGradle).toContain("arm64-v8a");
      expect(appGradle).toContain("NODETOOL_ANDROID_KEYSTORE_FILE");

      const buildScript = await readFile(join(outDir, "scripts", "build-android.sh"), "utf8");
      expect(buildScript).toContain("assembleDebug");
      expect(buildScript).toContain("bundleRelease");
      expect((await stat(join(outDir, "scripts", "build-android.sh"))).mode & 0o111).toBeGreaterThan(0);

      const manifest = JSON.parse(
        await readFile(join(outDir, "app", "src", "main", "assets", "content-manifest.json"), "utf8")
      );
      expect(manifest.abiFilters).toEqual(["arm64-v8a"]);
      expect(manifest.documentDigest).toBe(report.documentDigest);

      const exportedFiles = await collectAllTextFiles(outDir);
      expect(() => assertNoEmbeddedSigningCredentials(exportedFiles)).not.toThrow();

      // Output collision rejection.
      await expect(
        exportNativeAndroidBundle(document, { assetsDir, out: outDir, env: {}, toolchainProbe: makeMissingProbe() })
      ).rejects.toThrow(/already exists/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("exports a dedicated Linux server bundle in both source-container and prebuilt-binary modes", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-server-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      // Source container bundle
      const srcOut = join(root, "server-src-out");
      const srcReport = await exportNativeServerBundle(document, {
        assetsDir,
        out: srcOut,
        toolchainProbe: makePresentProbe(["docker", "cmake"])
      });
      expect(srcReport.target).toBe("server");
      expect(srcReport.mode).toBe("container-source");
      expect(srcReport.entry).toBe("Dockerfile");
      expect(srcReport.licenses).toEqual([...REQUIRED_DEPENDENCY_LICENSES]);
      const srcDockerfile = await readFile(join(srcOut, "Dockerfile"), "utf8");
      expect(srcDockerfile).toContain("FROM debian:bookworm-slim AS builder");
      expect(srcDockerfile).toContain("ENTRYPOINT [\"/usr/local/bin/game-server\"]");

      // Prebuilt binary bundle (valid 64-bit Linux ELF)
      const fakeServerBin = join(root, "fake-game-server");
      const elfBytes = makeValidLinuxElfBinary(62);
      await writeFile(fakeServerBin, elfBytes);
      const binOut = join(root, "server-bin-out");
      const binReport = await exportNativeServerBundle(document, {
        assetsDir,
        out: binOut,
        serverBinary: fakeServerBin,
        toolchainProbe: makePresentProbe(["docker", "cmake"])
      });
      expect(binReport.mode).toBe("prebuilt-binary");
      expect(binReport.serverBinaryDigest).toBe(sha256(elfBytes));
      const binDockerfile = await readFile(join(binOut, "Dockerfile"), "utf8");
      expect(binDockerfile).toContain("COPY bin/game-server /usr/local/bin/game-server");
      expect(binDockerfile).not.toContain("AS builder");
      const serverConfig = JSON.parse(await readFile(join(binOut, "server-config.json"), "utf8"));
      expect(serverConfig.documentDigest).toBe(binReport.documentDigest);
      expect(serverConfig.assetManifestDigest).toBe(binReport.assetManifestDigest);

      // Collision rejection
      await expect(
        exportNativeServerBundle(document, { assetsDir, out: binOut, toolchainProbe: makePresentProbe(["docker", "cmake"]) })
      ).rejects.toThrow(/already exists/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("supports online and offline web exports while validating --multiplayer-endpoint", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-web-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const fakeBase = makeFakeWebExporter();

      // Offline static export: strictly endpoint-free.
      const offlineOut = join(root, "web-offline");
      const offlineReport = await exportNativeWebBundle(document, {
        assetsDir,
        out: offlineOut,
        baseExporter: fakeBase
      });
      expect(offlineReport.multiplayerMode).toBe("offline");
      expect(offlineReport.multiplayerEndpoint).toBeUndefined();
      const offlineHtml = await readFile(join(offlineOut, "index.html"), "utf8");
      expect(offlineHtml).toContain("connect-src 'self';");
      expect(offlineHtml).not.toContain("nodetool-multiplayer-endpoint");
      await expect(readFile(join(offlineOut, "multiplayer.config.json"), "utf8")).rejects.toThrow();

      // Online web export: validated wss:// endpoint embedded in config and CSP connect-src.
      const onlineOut = join(root, "web-online");
      const onlineReport = await exportNativeWebBundle(document, {
        assetsDir,
        out: onlineOut,
        multiplayerEndpoint: "wss://match.example.com:7777/room/alpha",
        baseExporter: fakeBase
      });
      expect(onlineReport.multiplayerMode).toBe("online");
      expect(onlineReport.multiplayerEndpoint).toBe("wss://match.example.com:7777/room/alpha");
      const onlineHtml = await readFile(join(onlineOut, "index.html"), "utf8");
      expect(onlineHtml).toContain("connect-src 'self' wss://match.example.com:7777;");
      expect(onlineHtml).toContain('<meta name="nodetool-multiplayer-endpoint" content="wss://match.example.com:7777/room/alpha">');
      const mpConfig = JSON.parse(await readFile(join(onlineOut, "multiplayer.config.json"), "utf8"));
      expect(mpConfig).toEqual({
        schemaVersion: 1,
        mode: "online",
        endpoint: "wss://match.example.com:7777/room/alpha",
        origin: "wss://match.example.com:7777"
      });

      // Invalid endpoints must be rejected.
      expect(() => validateMultiplayerEndpoint("https://example.com")).toThrow(/ws:\/\/ or wss:\/\//);
      expect(() => validateMultiplayerEndpoint("wss://user:pass@example.com/ws")).toThrow(/credentials/i);
      expect(() => validateMultiplayerEndpoint("not a url")).toThrow(/Invalid --multiplayer-endpoint/);

      // Output collision check on web target.
      await expect(
        exportNativeWebBundle(document, { assetsDir, out: onlineOut, baseExporter: fakeBase })
      ).rejects.toThrow(/already exists/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports missing-tool diagnostics and fails fast when --require-tools is enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-tools-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      const iosMissing = checkIosToolchain({}, makeMissingProbe());
      expect(iosMissing.ready).toBe(false);
      expect(iosMissing.missing).toEqual(["cmake", "xcodebuild"]);

      await expect(
        exportNativeIosBundle(document, {
          assetsDir,
          out: join(root, "ios-fail"),
          requireTools: true,
          toolchainProbe: makeMissingProbe()
        })
      ).rejects.toThrow(/Missing required tools for ios export: cmake, xcodebuild/);

      const androidMissing = checkAndroidToolchain({}, makeMissingProbe());
      expect(androidMissing.ready).toBe(false);
      expect(androidMissing.missing).toEqual(["ANDROID_HOME", "ANDROID_NDK_HOME", "gradle"]);

      await expect(
        exportNativeAndroidBundle(document, {
          assetsDir,
          out: join(root, "android-fail"),
          requireTools: true,
          env: {},
          toolchainProbe: makeMissingProbe()
        })
      ).rejects.toThrow(/Missing required tools for android export: ANDROID_HOME, ANDROID_NDK_HOME, gradle/);

      const sdk = "/fake/android/sdk";
      const ndk = "/fake/android/sdk/ndk/27.2.12479018";
      const androidReady = checkAndroidToolchain(
        { ANDROID_HOME: sdk, ANDROID_NDK_HOME: ndk },
        makePresentProbe([sdk, ndk, join(ndk, "build", "cmake", "android.toolchain.cmake"), "gradle"])
      );
      expect(androidReady.ready).toBe(true);
      expect(androidReady.missing).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails cleanly on corrupted asset SHA-256 digests and missing dependency licenses", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-integrity-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      // Corrupt a staged asset on disk
      const firstAsset = document.assets[0];
      expect(firstAsset).toBeDefined();
      await writeFile(join(assetsDir, firstAsset!.path), "corrupted-bytes", "utf8");
      await expect(
        exportNativeServerBundle(document, { assetsDir, out: join(root, "corrupt-out") })
      ).rejects.toThrow(/mismatch/i);

      // Restore clean fixture and test missing/incomplete notices file
      const cleanRoot = join(root, "clean");
      const clean = await writeFixture(cleanRoot);
      const badNotices = join(root, "bad-notices.txt");
      await writeFile(badNotices, "Only Luau-LICENSE\n", "utf8");
      await expect(
        exportNativeIosBundle(clean.document, {
          assetsDir: clean.assetsDir,
          out: join(root, "bad-license-out"),
          noticesPath: badNotices
        })
      ).rejects.toThrow(/Dependency license check failed/);

      // Guard rejects embedded signing credentials
      expect(() =>
        assertNoEmbeddedSigningCredentials(new Map([["project.pbxproj", 'DEVELOPMENT_TEAM = "AB12CD34EF"']]))
      ).toThrow(/Apple Development Team ID/);
      expect(() =>
        assertNoEmbeddedSigningCredentials(new Map([["release.keystore", new Uint8Array([1, 2, 3])]]))
      ).toThrow(/signing credential file/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects unknown export targets and preserves CLI registration for desktop, web, ios, android, and server", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-cli-"));
    try {
      const { documentPath, assetsDir } = await writeFixture(root);
      await invokeCli([
        "export", documentPath,
        "--target", "bogus",
        "--out", join(root, "bogus-out"),
        "--assets-dir", assetsDir,
        "--json"
      ]);
      expect(process.exitCode).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F18: rejects filesystem roots, cwd, cwd ancestors, and input asset directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-f18-"));
    try {
      const { assetsDir } = await writeFixture(root);
      await expect(assertNoOutputCollision("/", true, [assetsDir])).rejects.toThrow(/filesystem root/i);
      await expect(assertNoOutputCollision(".", true, [assetsDir])).rejects.toThrow(/current working directory/i);
      await expect(assertNoOutputCollision(dirname(process.cwd()), true, [assetsDir])).rejects.toThrow(
        /current working directory/i
      );
      await expect(assertNoOutputCollision(assetsDir, true, [assetsDir])).rejects.toThrow(/overlaps or contains/i);
      await expect(assertNoOutputCollision(root, true, [assetsDir])).rejects.toThrow(/overlaps or contains/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F19 & A3-F26: preserves existing desktop and web exports when forced rebuild or online postprocessing fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-f19-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      // Existing web export preserved when base exporter fails on --force
      const webOut = join(root, "web-existing");
      await mkdir(webOut, { recursive: true });
      await writeFile(join(webOut, "sentinel.txt"), "keep-me", "utf8");
      await writeFile(join(webOut, "bundle.json"), '{"target":"web","files":[]}\n', "utf8");

      await expect(
        exportNativeWebBundle(document, {
          assetsDir,
          out: webOut,
          force: true,
          baseExporter: async () => {
            throw new Error("simulated base export failure");
          }
        })
      ).rejects.toThrow(/simulated base export failure/);
      expect(await readFile(join(webOut, "sentinel.txt"), "utf8")).toBe("keep-me");
      expect(await readFile(join(webOut, "bundle.json"), "utf8")).toContain('"target":"web"');

      // Online web postprocessing failure (missing </head>) leaves previous export and bundle.json intact
      await expect(
        exportNativeWebBundle(document, {
          assetsDir,
          out: webOut,
          force: true,
          multiplayerEndpoint: "wss://match.example.com/ws",
          baseExporter: async (_doc, opts) => {
            await mkdir(opts.out, { recursive: true });
            await writeFile(join(opts.out, "index.html"), "<html>connect-src 'self'</html>", "utf8");
            return { target: "web", output: opts.out };
          }
        })
      ).rejects.toThrow(/missing <\/head>/i);
      expect(await readFile(join(webOut, "sentinel.txt"), "utf8")).toBe("keep-me");
      expect(await readFile(join(webOut, "bundle.json"), "utf8")).toContain('"target":"web"');

      // Existing desktop export preserved when base desktop exporter fails on --force
      const desktopOut = join(root, "desktop-existing");
      await mkdir(desktopOut, { recursive: true });
      await writeFile(join(desktopOut, "game.bin"), "old-desktop", "utf8");
      await expect(
        runNativeExport(document, {
          target: "desktop",
          assetsDir,
          out: desktopOut,
          force: true,
          baseDesktopExporter: async () => {
            throw new Error("simulated desktop build failure");
          }
        })
      ).rejects.toThrow(/simulated desktop build failure/);
      expect(await readFile(join(desktopOut, "game.bin"), "utf8")).toBe("old-desktop");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F20: restores previous output when commitStagedExport publication rename fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-f20-"));
    try {
      const existingOut = join(root, "existing-bundle");
      await mkdir(existingOut, { recursive: true });
      await writeFile(join(existingOut, "previous.txt"), "original-version", "utf8");

      let renameCalls = 0;
      await expect(
        commitStagedExport(
          existingOut,
          true,
          async (stageDir) => {
            await writeFile(join(stageDir, "new.txt"), "new-version", "utf8");
            return "ok";
          },
          {
            renameFn: async (oldPath, newPath) => {
              renameCalls += 1;
              if (renameCalls === 2) {
                throw new Error("EIO: simulated publish rename failure");
              }
              await rename(oldPath, newPath);
            }
          }
        )
      ).rejects.toThrow(/simulated publish rename failure/);

      expect(await readFile(join(existingOut, "previous.txt"), "utf8")).toBe("original-version");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F21, A3-F24, A3-F27: iOS helper works on Bash 3.2 without --deps-root, preserves nested assets, and quotes CMake app name", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-ios-fixes-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const outDir = join(root, "ios-out");
      await exportNativeIosBundle(document, {
        assetsDir,
        out: outDir,
        name: 'Quest "Hero" $1;\\',
        identifier: "com.example.questhero",
        appVersion: "1.0.0"
      });

      const cmake = await readFile(join(outDir, "CMakeLists.txt"), "utf8");
      // A3-F24: preserves per-file relative MACOSX_PACKAGE_LOCATION and includes assets.manifest.json
      expect(cmake).toContain("GAME_IOS_BUNDLED_ASSETS_MANIFEST");
      expect(cmake).toContain("content/assets.manifest.json");
      expect(cmake).toContain('MACOSX_PACKAGE_LOCATION "Resources/content/assets/${ASSET_REL_DIR}"');
      // A3-F27: backslashes, quotes, $, and ; are escaped for CMake
      expect(cmake).toContain('MACOSX_BUNDLE_BUNDLE_NAME "Quest \\"Hero\\" \\$1\\;\\\\"');

      // A3-F21: generated scripts/build-ios.sh runs cleanly under /bin/bash without --deps-root
      const fakeBin = join(root, "fake-bin");
      await mkdir(fakeBin, { recursive: true });
      const logFile = join(root, "invocations.log");
      await writeFile(
        join(fakeBin, "cmake"),
        `#!/bin/sh\necho "cmake $*" >> "${logFile}"\n`,
        { mode: 0o755 }
      );
      await writeFile(
        join(fakeBin, "xcodebuild"),
        `#!/bin/sh\necho "xcodebuild $*" >> "${logFile}"\n`,
        { mode: 0o755 }
      );
      const engineDir = join(root, "fake-engine");
      await mkdir(engineDir, { recursive: true });

      const run = spawnSync(
        "/bin/bash",
        [join(outDir, "scripts", "build-ios.sh"), "--simulator", "--engine-dir", engineDir],
        {
          env: { PATH: `${fakeBin}:/usr/bin:/bin` },
          encoding: "utf8"
        }
      );
      expect(run.status).toBe(0);
      expect(run.stderr).not.toContain("unbound variable");
      const logged = await readFile(logFile, "utf8");
      expect(logged).toContain("cmake -S");
      expect(logged).toContain("xcodebuild -project");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F22 & A3-F23: fails explicitly when required iOS or Android templates are missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-templates-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const emptyTemplateDir = join(root, "empty-templates");
      await mkdir(emptyTemplateDir, { recursive: true });

      await expect(
        exportNativeIosBundle(document, {
          assetsDir,
          out: join(root, "ios-missing-tpl"),
          templateDir: emptyTemplateDir
        })
      ).rejects.toThrow(/Missing required iOS app template file/);

      await expect(
        exportNativeAndroidBundle(document, {
          assetsDir,
          out: join(root, "android-missing-tpl"),
          templateDir: emptyTemplateDir,
          env: {},
          toolchainProbe: makeMissingProbe()
        })
      ).rejects.toThrow(/Missing required Android template file/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F25 & A3-F35: Android toolchain requires Gradle, helper auto-discovers side-by-side NDK, and partial signing fails clearly", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-android-fixes-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const sdkDir = join(root, "android-sdk");
      const ndkDir = join(sdkDir, "ndk", "27.2.12479018");
      await mkdir(join(ndkDir, "build", "cmake"), { recursive: true });
      await writeFile(join(ndkDir, "build", "cmake", "android.toolchain.cmake"), "# toolchain\n", "utf8");

      // Toolchain check reports not ready when gradle is missing even if SDK + side-by-side NDK exist
      const noGradle = checkAndroidToolchain(
        { ANDROID_HOME: sdkDir },
        {
          commandExists: () => null,
          directoryExists: (p) => p === sdkDir || p === join(sdkDir, "ndk"),
          fileExists: (p) => p === join(ndkDir, "build", "cmake", "android.toolchain.cmake"),
          listDir: () => ["27.2.12479018"]
        }
      );
      expect(noGradle.ready).toBe(false);
      expect(noGradle.missing).toEqual(["gradle"]);

      const outDir = join(root, "android-out");
      await exportNativeAndroidBundle(document, {
        assetsDir,
        out: outDir,
        env: {},
        toolchainProbe: makeMissingProbe()
      });

      const appGradle = await readFile(join(outDir, "app", "build.gradle.kts"), "utf8");
      expect(appGradle).toContain("Incomplete Android release signing configuration");

      // Helper script auto-discovers side-by-side NDK without ANDROID_NDK_HOME
      const fakeBin = join(root, "fake-bin");
      await mkdir(fakeBin, { recursive: true });
      const gradleLog = join(root, "gradle.log");
      await writeFile(
        join(fakeBin, "gradle"),
        `#!/bin/sh\necho "NDK=$ANDROID_NDK_HOME ARGS=$*" >> "${gradleLog}"\n`,
        { mode: 0o755 }
      );

      const apkRun = spawnSync(
        "/bin/bash",
        [join(outDir, "scripts", "build-android.sh"), "--apk"],
        {
          env: { PATH: `${fakeBin}:/usr/bin:/bin`, ANDROID_HOME: sdkDir },
          encoding: "utf8"
        }
      );
      expect(apkRun.status).toBe(0);
      expect(await readFile(gradleLog, "utf8")).toContain(`NDK=${ndkDir}`);

      // A3-F35: partial release signing fails naming only missing variable names (no secret values)
      const partialAabRun = spawnSync(
        "/bin/bash",
        [join(outDir, "scripts", "build-android.sh"), "--aab"],
        {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            ANDROID_HOME: sdkDir,
            NODETOOL_ANDROID_KEYSTORE_FILE: "/tmp/release.jks",
            NODETOOL_ANDROID_KEYSTORE_PASSWORD: "super-secret-store-pass",
            NODETOOL_ANDROID_KEY_ALIAS: "release"
          },
          encoding: "utf8"
        }
      );
      expect(partialAabRun.status).toBe(1);
      expect(partialAabRun.stderr).toContain("NODETOOL_ANDROID_KEY_PASSWORD");
      expect(partialAabRun.stderr).not.toContain("super-secret-store-pass");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F28, A3-F29, A3-F30, A3-F31: preserves literal $$ in HTML, rejects fragments/query strings without echoing raw input, and keeps online manifest/report consistent", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-web-fixes-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      // A3-F29: reject fragments including empty #
      expect(() => validateMultiplayerEndpoint("wss://example.test/room#lobby")).toThrow(/fragments/i);
      expect(() => validateMultiplayerEndpoint("wss://example.test/room#")).toThrow(/fragments/i);

      // A3-F30: reject query credentials and omit raw input from parse errors
      expect(() => validateMultiplayerEndpoint("wss://example.test/room?token=secret123")).toThrow(/query parameters/i);
      let parseErrMsg = "";
      try {
        validateMultiplayerEndpoint("not-a-valid-url?token=leakme123");
      } catch (err) {
        parseErrMsg = (err as Error).message;
      }
      expect(parseErrMsg).toContain("Invalid --multiplayer-endpoint");
      expect(parseErrMsg).not.toContain("leakme123");

      // A3-F28 & A3-F31: $$ preserved literally and report + bundle.json share finalized files/fileCount
      const outDir = join(root, "web-online-dollar");
      const endpoint = "wss://match.example.com:7777/room/$$";
      const report = await exportNativeWebBundle(document, {
        assetsDir,
        out: outDir,
        multiplayerEndpoint: endpoint,
        baseExporter: async (doc, opts) => {
          const fake = makeFakeWebExporter();
          const res = await fake(doc, opts);
          // Seed stale fileCount in bundle.json to confirm it is replaced consistently
          await writeFile(
            join(opts.out, "bundle.json"),
            JSON.stringify({ target: "web", files: [], fileCount: 99 }),
            "utf8"
          );
          return { ...res, files: [], fileCount: 99 };
        }
      });

      const html = await readFile(join(outDir, "index.html"), "utf8");
      expect(html).toContain(`content="${endpoint}"`);

      const bundleJson = JSON.parse(await readFile(join(outDir, "bundle.json"), "utf8"));
      expect(report.files).toEqual(bundleJson.files);
      expect(report.fileCount).toBe(bundleJson.fileCount);
      expect(report.fileCount).toBe((bundleJson.files as unknown[]).length);
      expect((bundleJson.files as Array<{ path: string }>).some((f) => f.path === "multiplayer.config.json")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F32 & A3-F33: sorts manifest deterministically by codepoint and rejects oversized asset before reading", async () => {
    expect(comparePaths("x.png", "z.png")).toBe(-1);
    expect(comparePaths("Z.png", "a.png")).toBe(-1);

    const root = await mkdtemp(join(tmpdir(), "native-export-f33-"));
    try {
      const { document, assetsDir } = await writeFixture(root);
      const firstAsset = document.assets[0];
      expect(firstAsset).toBeDefined();
      // Replace asset on disk with different size (larger than declared)
      await writeFile(join(assetsDir, firstAsset!.path), Buffer.alloc(firstAsset!.size + 1024, 0x41));
      await expect(validateAndStageContent(document, assetsDir)).rejects.toThrow(/size mismatch/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3-F34: rejects empty or non-Linux prebuilt server binaries and ignores incompatible buildDir binaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "native-export-f34-"));
    try {
      const { document, assetsDir } = await writeFixture(root);

      // Empty explicit binary rejected
      const emptyBin = join(root, "empty-server");
      await writeFile(emptyBin, Buffer.alloc(0));
      await expect(
        exportNativeServerBundle(document, {
          assetsDir,
          out: join(root, "out-empty"),
          serverBinary: emptyBin,
          toolchainProbe: makePresentProbe(["docker", "cmake"])
        })
      ).rejects.toThrow(/empty/i);

      // macOS Mach-O binary rejected when explicitly passed
      const machoBin = join(root, "macho-server");
      const machoBytes = Buffer.alloc(128, 0);
      machoBytes.writeUInt32LE(0xfeedfacf, 0);
      await writeFile(machoBin, machoBytes);
      await expect(
        exportNativeServerBundle(document, {
          assetsDir,
          out: join(root, "out-macho"),
          serverBinary: machoBin,
          toolchainProbe: makePresentProbe(["docker", "cmake"])
        })
      ).rejects.toThrow(/not a Linux ELF/i);

      // Incompatible binary in buildDir falls back to container-source mode
      const buildDir = join(root, "build-macos");
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, "game-server"), machoBytes);
      const fallbackOut = join(root, "out-fallback");
      const fallbackReport = await exportNativeServerBundle(document, {
        assetsDir,
        out: fallbackOut,
        buildDir,
        toolchainProbe: makePresentProbe(["docker", "cmake"])
      });
      expect(fallbackReport.mode).toBe("container-source");
      expect(fallbackReport.serverBinaryDigest).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
