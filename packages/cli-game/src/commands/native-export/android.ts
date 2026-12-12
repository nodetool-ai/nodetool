import { chmod, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import {
  buildContentManifest,
  collectDirectoryInventory,
  commitStagedExport,
  copyDirectoryIfPresent,
  pathExists,
  repoRootFromModule,
  resolveAppMetadata,
  validateAndStageContent,
  validateMultiplayerEndpoint,
  verifyAndLoadDependencyLicenses,
  writeStagedFiles,
  type AppMetadata,
  type ExportFileDigest
} from "./common.js";
import {
  assertToolchainReady,
  checkAndroidToolchain,
  type ToolchainCheckReport,
  type ToolchainProbe
} from "./toolchain.js";

export interface ExportAndroidOptions {
  readonly assetsDir: string;
  readonly out: string;
  readonly force?: boolean;
  readonly requireTools?: boolean;
  readonly name?: string;
  readonly identifier?: string;
  readonly appVersion?: string;
  readonly multiplayerEndpoint?: string;
  readonly noticesPath?: string;
  readonly templateDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly toolchainProbe?: ToolchainProbe;
}

export interface ExportAndroidReport {
  readonly engine: string;
  readonly schemaVersion: number;
  readonly dimension: "2d" | "3d";
  readonly target: "android";
  readonly output: string;
  readonly entry: string;
  readonly abiFilters: readonly string[];
  readonly documentDigest: string;
  readonly assetManifestDigest: string;
  readonly assetBytes: number;
  readonly app: AppMetadata;
  readonly multiplayerEndpoint?: string;
  readonly signingCredentialsEmbedded: false;
  readonly licenses: readonly string[];
  readonly toolchain: ToolchainCheckReport;
  readonly files: readonly ExportFileDigest[];
}

function buildSettingsGradle(app: AppMetadata): string {
  return `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "${app.slug}"
include(":app")
`;
}

function buildRootGradle(): string {
  return `plugins {
    id("com.android.application") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
`;
}

function buildGradleProperties(): string {
  return `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
org.gradle.parallel=true
android.useAndroidX=true
kotlin.code.style=official
# Default ABI targets physical ARM64 Android devices.
nodetool.abiFilters=arm64-v8a
`;
}

function buildAppGradle(app: AppMetadata): string {
  return `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val requestedAbis = (project.findProperty("nodetool.abiFilters") as? String ?: "arm64-v8a")
    .split(",")
    .map { it.trim() }
    .filter { it.isNotEmpty() }

val optionalDepsRoot = (project.findProperty("nodetool.depsRoot") as? String)?.trim().orEmpty()
val optionalEngineDir = (project.findProperty("nodetool.engineDir") as? String)?.trim().orEmpty()

android {
    namespace = "ai.nodetool.game"
    compileSdk = 35

    defaultConfig {
        applicationId = "${app.identifier}"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "${app.version}"

        ndk {
            abiFilters.clear()
            abiFilters.addAll(requestedAbis)
        }

        externalNativeBuild {
            cmake {
                cppFlags("-std=c++20", "-fexceptions", "-frtti")
                val cmakeArgs = mutableListOf(
                    "-DANDROID_STL=c++_shared",
                    "-DGAME_LUAU_CODEGEN=OFF",
                    "-DBUILD_TESTING=OFF",
                    "-DGAME_BUILD_DEPENDENCY_PROBES=OFF",
                    "-DGAME_ANDROID_HOST_TESTS=OFF"
                )
                if (optionalEngineDir.isNotEmpty()) {
                    cmakeArgs.add("-DNODETOOL_GAME_ENGINE_DIR=$optionalEngineDir")
                }
                if (optionalDepsRoot.isNotEmpty()) {
                    val depsDir = file(optionalDepsRoot)
                    if (depsDir.resolve("jolt-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_JOLT=\${depsDir.resolve("jolt-src").absolutePath}")
                    }
                    if (depsDir.resolve("luau-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_LUAU=\${depsDir.resolve("luau-src").absolutePath}")
                    }
                    if (depsDir.resolve("json-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_JSON=\${depsDir.resolve("json-src").absolutePath}")
                    }
                    if (depsDir.resolve("entt-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_ENTT=\${depsDir.resolve("entt-src").absolutePath}")
                    }
                }
                arguments(*cmakeArgs.toTypedArray())
            }
        }
    }

    // Release signing credentials are read strictly from environment variables at packaging time.
    val signingEnvVars = linkedMapOf(
        "NODETOOL_ANDROID_KEYSTORE_FILE" to System.getenv("NODETOOL_ANDROID_KEYSTORE_FILE"),
        "NODETOOL_ANDROID_KEYSTORE_PASSWORD" to System.getenv("NODETOOL_ANDROID_KEYSTORE_PASSWORD"),
        "NODETOOL_ANDROID_KEY_ALIAS" to System.getenv("NODETOOL_ANDROID_KEY_ALIAS"),
        "NODETOOL_ANDROID_KEY_PASSWORD" to System.getenv("NODETOOL_ANDROID_KEY_PASSWORD")
    )
    val providedSigningVars = signingEnvVars.filterValues { !it.isNullOrBlank() }
    val missingSigningVars = signingEnvVars.filterValues { it.isNullOrBlank() }.keys
    if (providedSigningVars.isNotEmpty() && missingSigningVars.isNotEmpty()) {
        throw GradleException(
            "Incomplete Android release signing configuration. Missing environment variable(s): \${missingSigningVars.joinToString(", ")}"
        )
    }
    val hasReleaseSigning = providedSigningVars.size == signingEnvVars.size
    val releaseKeystorePath = signingEnvVars["NODETOOL_ANDROID_KEYSTORE_FILE"]
    val releaseKeystorePassword = signingEnvVars["NODETOOL_ANDROID_KEYSTORE_PASSWORD"]
    val releaseKeyAlias = signingEnvVars["NODETOOL_ANDROID_KEY_ALIAS"]
    val releaseKeyPassword = signingEnvVars["NODETOOL_ANDROID_KEY_PASSWORD"]

    signingConfigs {
        if (hasReleaseSigning) {
            create("releaseEnv") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            isDebuggable = true
            isJniDebuggable = true
        }
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("releaseEnv")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    bundle {
        abi {
            enableSplit = true
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
`;
}

function buildAndroidHelperScript(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TASK="assembleDebug"
ABI="arm64-v8a"
ENGINE_DIR="\${NODETOOL_GAME_ENGINE_DIR:-}"
DEPS_ROOT="\${GAME_DEPS_ROOT:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apk) TASK="assembleDebug"; shift ;;
    --aab) TASK="bundleRelease"; shift ;;
    --abi) ABI="$2"; shift 2 ;;
    --engine-dir) ENGINE_DIR="$2"; shift 2 ;;
    --deps-root) DEPS_ROOT="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

SDK_DIR="\${ANDROID_HOME:-\${ANDROID_SDK_ROOT:-}}"
if [[ -z "$SDK_DIR" || ! -d "$SDK_DIR" ]]; then
  echo "ANDROID_HOME (or ANDROID_SDK_ROOT) is not set or does not exist." >&2
  exit 1
fi

NDK_DIR="\${ANDROID_NDK_HOME:-}"
if [[ -z "$NDK_DIR" && -d "$SDK_DIR/ndk" ]]; then
  while IFS= read -r ver; do
    if [[ -n "$ver" && -f "$SDK_DIR/ndk/$ver/build/cmake/android.toolchain.cmake" ]]; then
      NDK_DIR="$SDK_DIR/ndk/$ver"
      break
    fi
  done < <(ls -1 "$SDK_DIR/ndk" 2>/dev/null | LC_ALL=C sort -r)
fi
if [[ -z "$NDK_DIR" && -f "$SDK_DIR/ndk-bundle/build/cmake/android.toolchain.cmake" ]]; then
  NDK_DIR="$SDK_DIR/ndk-bundle"
fi
if [[ -z "$NDK_DIR" || ! -f "$NDK_DIR/build/cmake/android.toolchain.cmake" ]]; then
  echo "Android NDK not found (checked ANDROID_NDK_HOME, $SDK_DIR/ndk/*, and $SDK_DIR/ndk-bundle for build/cmake/android.toolchain.cmake)." >&2
  exit 1
fi
export ANDROID_NDK_HOME="$NDK_DIR"

if [[ "$TASK" == "bundleRelease" ]]; then
  SIGNING_VARS=(
    NODETOOL_ANDROID_KEYSTORE_FILE
    NODETOOL_ANDROID_KEYSTORE_PASSWORD
    NODETOOL_ANDROID_KEY_ALIAS
    NODETOOL_ANDROID_KEY_PASSWORD
  )
  SET_COUNT=0
  MISSING_VARS=""
  for var in "\${SIGNING_VARS[@]}"; do
    val="\${!var:-}"
    if [[ -n "$val" ]]; then
      SET_COUNT=$((SET_COUNT + 1))
    else
      if [[ -n "$MISSING_VARS" ]]; then
        MISSING_VARS="$MISSING_VARS, $var"
      else
        MISSING_VARS="$var"
      fi
    fi
  done
  if [[ "$SET_COUNT" -gt 0 && -n "$MISSING_VARS" ]]; then
    echo "Incomplete Android release signing configuration. Missing environment variable(s): $MISSING_VARS" >&2
    exit 1
  fi
fi

GRADLE_CMD="gradle"
if [[ -x "$ROOT_DIR/gradlew" ]]; then
  GRADLE_CMD="$ROOT_DIR/gradlew"
elif ! command -v gradle >/dev/null 2>&1; then
  echo "Neither ./gradlew nor system gradle found in PATH." >&2
  exit 1
fi

ARGS=(":app:\${TASK}" "-Pnodetool.abiFilters=\${ABI}")
if [[ -n "$ENGINE_DIR" ]]; then
  ARGS+=("-Pnodetool.engineDir=\${ENGINE_DIR}")
fi
if [[ -n "$DEPS_ROOT" ]]; then
  ARGS+=("-Pnodetool.depsRoot=\${DEPS_ROOT}")
fi

cd "$ROOT_DIR"
exec "$GRADLE_CMD" "\${ARGS[@]}"
`;
}

function buildAndroidReadme(app: AppMetadata): string {
  return `# ${app.name} (Android NDK Native Export)

Application ID: \`${app.identifier}\`
Version: \`${app.version}\`
Default ABI: \`arm64-v8a\`

## Contents

- \`settings.gradle.kts\`, \`build.gradle.kts\`, \`gradle.properties\` — Gradle project configuration
- \`app/build.gradle.kts\` — Android NDK CMake build targeting \`arm64-v8a\`
- \`app/src/main/assets/game.json\` — Validated native game document
- \`app/src/main/assets/content-manifest.json\` — SHA-256 content manifest
- \`THIRD_PARTY_NOTICES.txt\` — Required third-party dependency license notices
- \`scripts/build-android.sh\` — Helper recipe for debug APK (\`assembleDebug\`) and release AAB (\`bundleRelease\`)

## Building

Release signing credentials are never embedded in this project. Provide them via environment variables when building a signed release AAB:
\`NODETOOL_ANDROID_KEYSTORE_FILE\`, \`NODETOOL_ANDROID_KEYSTORE_PASSWORD\`, \`NODETOOL_ANDROID_KEY_ALIAS\`, \`NODETOOL_ANDROID_KEY_PASSWORD\`.

\`\`\`sh
./scripts/build-android.sh --apk --engine-dir /path/to/native/game
./scripts/build-android.sh --aab --engine-dir /path/to/native/game
\`\`\`
`;
}

export async function exportNativeAndroidBundle(
  document: NativeGameDocument,
  options: ExportAndroidOptions
): Promise<ExportAndroidReport> {
  const toolchain = checkAndroidToolchain(options.env, options.toolchainProbe);
  if (options.requireTools) {
    assertToolchainReady(toolchain);
  }

  const endpointInfo = options.multiplayerEndpoint
    ? validateMultiplayerEndpoint(options.multiplayerEndpoint)
    : undefined;
  const content = await validateAndStageContent(document, options.assetsDir);
  const licenses = await verifyAndLoadDependencyLicenses(options.noticesPath);
  const app = resolveAppMetadata(content.document, {
    name: options.name,
    identifier: options.identifier,
    version: options.appVersion
  });

  const androidRoot = options.templateDir ?? join(repoRootFromModule(), "native", "game", "android");
  const androidAppSrc = join(androidRoot, "app", "src");
  const proguardSrc = join(androidRoot, "app", "proguard-rules.pro");
  const requiredAndroidTemplates = [
    join(androidAppSrc, "main", "AndroidManifest.xml"),
    join(androidAppSrc, "main", "cpp", "CMakeLists.txt"),
    join(androidAppSrc, "main", "kotlin", "ai", "nodetool", "game", "MainActivity.kt"),
    join(androidAppSrc, "main", "kotlin", "ai", "nodetool", "game", "NativeBridge.kt"),
    join(androidAppSrc, "main", "kotlin", "ai", "nodetool", "game", "GameSurfaceView.kt"),
    join(androidAppSrc, "main", "kotlin", "ai", "nodetool", "game", "TouchInputController.kt")
  ];
  const missingTemplates: string[] = [];
  if (!await pathExists(androidAppSrc) || !(await stat(androidAppSrc)).isDirectory()) {
    missingTemplates.push(androidAppSrc);
  }
  for (const requiredPath of requiredAndroidTemplates) {
    if (!await pathExists(requiredPath) || !(await stat(requiredPath)).isFile()) {
      missingTemplates.push(requiredPath);
    }
  }
  if (missingTemplates.length > 0) {
    throw new Error(
      `Missing required Android template file(s): ${missingTemplates.join(", ")}`
    );
  }

  return commitStagedExport(
    options.out,
    options.force === true,
    async (stageDir) => {
      const copied = await copyDirectoryIfPresent(androidAppSrc, join(stageDir, "app", "src"));
      if (!copied) {
        throw new Error(`Failed to copy Android template directory: ${androidAppSrc}`);
      }

      const files = new Map<string, string | Uint8Array>();
      files.set("settings.gradle.kts", buildSettingsGradle(app));
      files.set("build.gradle.kts", buildRootGradle());
      files.set("gradle.properties", buildGradleProperties());
      files.set("app/build.gradle.kts", buildAppGradle(app));
      files.set(
        "app/proguard-rules.pro",
        await pathExists(proguardSrc) ? await readFile(proguardSrc, "utf8") : "-keep class ai.nodetool.game.** { *; }\n"
      );

    files.set("app/src/main/assets/game.json", content.documentBytes);
    files.set("app/src/main/assets/assets.manifest.json", content.assetsManifestBytes);
    for (const [assetRelPath, bytes] of content.stagedAssetFiles) {
      files.set(`app/src/main/assets/assets/${assetRelPath}`, bytes);
    }
    const manifestExtra: { app: typeof app; abiFilters: string[]; multiplayerEndpoint?: string } = {
      app,
      abiFilters: ["arm64-v8a"]
    };
    if (endpointInfo) {
      manifestExtra.multiplayerEndpoint = endpointInfo.url;
    }
    const contentManifest = buildContentManifest(content, "android", manifestExtra);
    files.set("app/src/main/assets/content-manifest.json", `${JSON.stringify(contentManifest, null, 2)}\n`);
    files.set("THIRD_PARTY_NOTICES.txt", licenses.noticesText);
    files.set("scripts/build-android.sh", buildAndroidHelperScript());
    files.set("README.md", buildAndroidReadme(app));

    await writeStagedFiles(stageDir, files);
    await chmod(join(stageDir, "scripts", "build-android.sh"), 0o755);

    const inventory = await collectDirectoryInventory(stageDir);
    const reportBase: { -readonly [K in keyof ExportAndroidReport]: ExportAndroidReport[K] } = {
      engine: content.document.engine,
      schemaVersion: content.document.schemaVersion,
      dimension: content.document.dimension,
      target: "android",
      output: options.out,
      entry: "app/build.gradle.kts",
      abiFilters: ["arm64-v8a"],
      documentDigest: content.documentDigest,
      assetManifestDigest: content.assetManifestDigest,
      assetBytes: content.assetBytes,
      app,
      signingCredentialsEmbedded: false,
      licenses: licenses.verifiedLicenses,
      toolchain,
      files: inventory
    };
    if (endpointInfo) {
      reportBase.multiplayerEndpoint = endpointInfo.url;
    }
    const report: ExportAndroidReport = reportBase;

    await writeStagedFiles(
      stageDir,
      new Map<string, string | Uint8Array>([["bundle.json", `${JSON.stringify(report, null, 2)}\n`]])
    );
    return report;
    },
    { protectedPaths: [options.assetsDir, options.noticesPath, androidRoot] }
  );
}
