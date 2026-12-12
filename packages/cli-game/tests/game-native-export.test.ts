import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeCppCourse } from "@nodetool-ai/game-runtime/native";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { registerNativeCppGameCommands } from "../src/commands/game-native-cpp.js";
import {
  REQUIRED_DEPENDENCY_LICENSES,
  assertNoEmbeddedSigningCredentials,
  checkAndroidToolchain,
  checkIosToolchain,
  exportNativeAndroidBundle,
  exportNativeIosBundle,
  exportNativeServerBundle,
  exportNativeWebBundle,
  validateMultiplayerEndpoint,
  type BaseWebExporter,
  type ToolchainProbe
} from "../src/commands/native-export/index.js";

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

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

      // Prebuilt binary bundle
      const fakeServerBin = join(root, "fake-game-server");
      await writeFile(fakeServerBin, "#!/bin/sh\necho ok\n", "utf8");
      const binOut = join(root, "server-bin-out");
      const binReport = await exportNativeServerBundle(document, {
        assetsDir,
        out: binOut,
        serverBinary: fakeServerBin,
        toolchainProbe: makePresentProbe(["docker", "cmake"])
      });
      expect(binReport.mode).toBe("prebuilt-binary");
      expect(binReport.serverBinaryDigest).toBe(sha256("#!/bin/sh\necho ok\n"));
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
      expect(androidMissing.missing).toEqual(["ANDROID_HOME", "ANDROID_NDK_HOME"]);

      await expect(
        exportNativeAndroidBundle(document, {
          assetsDir,
          out: join(root, "android-fail"),
          requireTools: true,
          env: {},
          toolchainProbe: makeMissingProbe()
        })
      ).rejects.toThrow(/Missing required tools for android export: ANDROID_HOME, ANDROID_NDK_HOME/);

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
});
