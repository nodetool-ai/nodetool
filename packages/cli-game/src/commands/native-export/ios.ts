import { chmod, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import {
  buildContentManifest,
  collectDirectoryInventory,
  commitStagedExport,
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
  checkIosToolchain,
  type ToolchainCheckReport,
  type ToolchainProbe
} from "./toolchain.js";

export interface ExportIosOptions {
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

export interface ExportIosReport {
  readonly engine: string;
  readonly schemaVersion: number;
  readonly dimension: "2d" | "3d";
  readonly target: "ios";
  readonly output: string;
  readonly entry: string;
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

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function encodeCmakeString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/;/g, "\\;")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function buildInfoPlist(app: AppMetadata, multiplayerEndpoint?: string): string {
  const endpointSection = multiplayerEndpoint
    ? `  <key>NodeToolMultiplayerEndpoint</key>\n  <string>${escapeXml(multiplayerEndpoint)}</string>\n`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(app.name)}</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(app.identifier)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(app.name)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${escapeXml(app.version)}</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSRequiresIPhoneOS</key>
  <true/>
  <key>UILaunchStoryboardName</key>
  <string>LaunchScreen</string>
  <key>UIRequiredDeviceCapabilities</key>
  <array>
    <string>arm64</string>
    <string>metal</string>
  </array>
  <key>UISupportedInterfaceOrientations</key>
  <array>
    <string>UIInterfaceOrientationPortrait</string>
    <string>UIInterfaceOrientationLandscapeLeft</string>
    <string>UIInterfaceOrientationLandscapeRight</string>
  </array>
  <key>UISupportedInterfaceOrientations~ipad</key>
  <array>
    <string>UIInterfaceOrientationPortrait</string>
    <string>UIInterfaceOrientationPortraitUpsideDown</string>
    <string>UIInterfaceOrientationLandscapeLeft</string>
    <string>UIInterfaceOrientationLandscapeRight</string>
  </array>
  <key>UIStatusBarHidden</key>
  <true/>
${endpointSection}</dict>
</plist>
`;
}

function buildIosCmakeLists(app: AppMetadata): string {
  return `cmake_minimum_required(VERSION 3.22)

if(APPLE AND NOT DEFINED CMAKE_OSX_DEPLOYMENT_TARGET)
  if(CMAKE_SYSTEM_NAME STREQUAL "iOS")
    set(CMAKE_OSX_DEPLOYMENT_TARGET "16.4" CACHE STRING "Minimum iOS deployment target")
  endif()
endif()

project(NodeToolGameIOS VERSION ${app.version} LANGUAGES C CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Portable ARM64 iOS build: Luau interpreter only, zero Qt or desktop editor targets.
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(GAME_BUILD_DEPENDENCY_PROBES OFF CACHE BOOL "" FORCE)
set(GAME_LUAU_CODEGEN OFF CACHE BOOL "Disable Luau native CodeGen on iOS" FORCE)

if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

set(NODETOOL_GAME_ENGINE_DIR "" CACHE PATH "Path to NodeTool native/game engine source directory")
if(NOT NODETOOL_GAME_ENGINE_DIR OR NOT EXISTS "\${NODETOOL_GAME_ENGINE_DIR}/cmake/Portable.cmake")
  message(FATAL_ERROR "Set -DNODETOOL_GAME_ENGINE_DIR=<path/to/native/game> when configuring the iOS project")
endif()

set(GAME_SOURCE_DIR "\${NODETOOL_GAME_ENGINE_DIR}")
set(GAME_IOS_BUNDLED_DOCUMENT "\${CMAKE_CURRENT_SOURCE_DIR}/content/game.json" CACHE FILEPATH "Bundled game document")
set(GAME_IOS_BUNDLED_MANIFEST "\${CMAKE_CURRENT_SOURCE_DIR}/content/content-manifest.json" CACHE FILEPATH "Bundled SHA-256 content manifest")
set(GAME_IOS_BUNDLED_ASSETS_MANIFEST "\${CMAKE_CURRENT_SOURCE_DIR}/content/assets.manifest.json" CACHE FILEPATH "Bundled assets manifest")

include(FetchContent)
FetchContent_Declare(
  json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
)
set(JSON_BuildTests OFF CACHE INTERNAL "")
FetchContent_MakeAvailable(json)

include("\${GAME_SOURCE_DIR}/cmake/Portable.cmake")

add_library(nodetool_game_ios_runtime STATIC
  "\${GAME_SOURCE_DIR}/src/platform/ios/IosInputAdapter.cpp"
  "\${GAME_SOURCE_DIR}/src/platform/ios/IosAudioSession.cpp"
  "\${GAME_SOURCE_DIR}/src/platform/ios/IosAudioSessionBridge.mm"
  "\${GAME_SOURCE_DIR}/src/platform/ios/IosMetalHost.mm"
  "\${GAME_SOURCE_DIR}/src/platform/ios/IosPlatformAdapter.cpp"
)
target_include_directories(nodetool_game_ios_runtime PUBLIC "\${GAME_SOURCE_DIR}/src" "\${GAME_SOURCE_DIR}/generated")
target_compile_features(nodetool_game_ios_runtime PUBLIC cxx_std_20)
target_compile_options(nodetool_game_ios_runtime PRIVATE -Wall -Wextra "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>")
target_link_libraries(nodetool_game_ios_runtime PUBLIC game_core)

if(APPLE)
  target_link_libraries(nodetool_game_ios_runtime PUBLIC "-framework Foundation" "-framework Metal" "-framework QuartzCore")
  if(IOS)
    target_link_libraries(nodetool_game_ios_runtime PUBLIC "-framework UIKit" "-framework AVFoundation" "-framework GameController")
  endif()
endif()

if(IOS)
  file(GLOB_RECURSE GAME_BUNDLED_ASSETS CONFIGURE_DEPENDS "\${CMAKE_CURRENT_SOURCE_DIR}/content/assets/*")
  set(IOS_ROOT_RESOURCES
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/LaunchScreen.storyboard"
    "\${CMAKE_CURRENT_SOURCE_DIR}/THIRD_PARTY_NOTICES.txt"
  )
  set(IOS_CONTENT_RESOURCES
    "\${GAME_IOS_BUNDLED_DOCUMENT}"
    "\${GAME_IOS_BUNDLED_MANIFEST}"
    "\${GAME_IOS_BUNDLED_ASSETS_MANIFEST}"
  )
  set_source_files_properties(
    \${IOS_CONTENT_RESOURCES}
    PROPERTIES MACOSX_PACKAGE_LOCATION "Resources/content"
  )
  foreach(ASSET_FILE IN LISTS GAME_BUNDLED_ASSETS)
    file(RELATIVE_PATH ASSET_REL "\${CMAKE_CURRENT_SOURCE_DIR}/content/assets" "\${ASSET_FILE}")
    get_filename_component(ASSET_REL_DIR "\${ASSET_REL}" DIRECTORY)
    if(ASSET_REL_DIR STREQUAL "")
      set_source_files_properties("\${ASSET_FILE}" PROPERTIES MACOSX_PACKAGE_LOCATION "Resources/content/assets")
    else()
      set_source_files_properties("\${ASSET_FILE}" PROPERTIES MACOSX_PACKAGE_LOCATION "Resources/content/assets/\${ASSET_REL_DIR}")
    endif()
  endforeach()
  set(IOS_APP_RESOURCES
    \${IOS_ROOT_RESOURCES}
    \${IOS_CONTENT_RESOURCES}
    \${GAME_BUNDLED_ASSETS}
  )

  add_executable(NodeToolGameIOS MACOSX_BUNDLE
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/main.mm"
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/AppDelegate.h"
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/AppDelegate.mm"
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/GameViewController.h"
    "\${CMAKE_CURRENT_SOURCE_DIR}/App/GameViewController.mm"
    \${IOS_APP_RESOURCES}
  )
  target_compile_options(NodeToolGameIOS PRIVATE -Wall -Wextra "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>")
  target_link_libraries(NodeToolGameIOS PRIVATE nodetool_game_ios_runtime)

  set_target_properties(NodeToolGameIOS PROPERTIES
    MACOSX_BUNDLE_INFO_PLIST "\${CMAKE_CURRENT_SOURCE_DIR}/App/Info.plist"
    MACOSX_BUNDLE_BUNDLE_NAME "${encodeCmakeString(app.name)}"
    MACOSX_BUNDLE_GUI_IDENTIFIER "${app.identifier}"
    MACOSX_BUNDLE_SHORT_VERSION_STRING "${app.version}"
    MACOSX_BUNDLE_BUNDLE_VERSION "1"
    RESOURCE "\${IOS_ROOT_RESOURCES}"
    XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER "${app.identifier}"
    XCODE_ATTRIBUTE_TARGETED_DEVICE_FAMILY "1,2"
    XCODE_ATTRIBUTE_CLANG_ENABLE_OBJC_ARC "YES"
    XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET "\${CMAKE_OSX_DEPLOYMENT_TARGET}"
    # Signing credentials are never embedded in generated projects; supply them at archive time via CI/environment.
    XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED "NO"
    XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ""
  )
endif()
`;
}

function buildIosHelperScript(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODE="simulator"
ENGINE_DIR="\${NODETOOL_GAME_ENGINE_DIR:-}"
DEPS_ROOT="\${GAME_DEPS_ROOT:-}"
CONFIG="Release"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --simulator|--device|--archive) MODE="\${1#--}"; shift ;;
    --engine-dir) ENGINE_DIR="$2"; shift 2 ;;
    --deps-root) DEPS_ROOT="$2"; shift 2 ;;
    --config) CONFIG="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

for tool in cmake xcodebuild; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required tool: $tool" >&2
    exit 1
  fi
done

if [[ -z "$ENGINE_DIR" ]]; then
  echo "Pass --engine-dir <path/to/native/game> or export NODETOOL_GAME_ENGINE_DIR." >&2
  exit 2
fi

SYSROOT="iphonesimulator"
if [[ "$MODE" == "device" || "$MODE" == "archive" ]]; then
  SYSROOT="iphoneos"
fi

BUILD_DIR="$ROOT_DIR/build-\${MODE}"
CMAKE_ARGS=(
  -S "$ROOT_DIR"
  -B "$BUILD_DIR"
  -G Xcode
  -DCMAKE_SYSTEM_NAME=iOS
  -DCMAKE_OSX_SYSROOT="$SYSROOT"
  -DCMAKE_OSX_ARCHITECTURES=arm64
  -DCMAKE_OSX_DEPLOYMENT_TARGET=16.4
  -DGAME_LUAU_CODEGEN=OFF
  -DNODETOOL_GAME_ENGINE_DIR="$ENGINE_DIR"
)
if [[ -n "$DEPS_ROOT" ]]; then
  for pair in "FETCHCONTENT_SOURCE_DIR_JSON:json-src" "FETCHCONTENT_SOURCE_DIR_JOLT:jolt-src" "FETCHCONTENT_SOURCE_DIR_ENTT:entt-src" "FETCHCONTENT_SOURCE_DIR_LUAU:luau-src"; do
    var="\${pair%%:*}"
    sub="\${pair##*:}"
    if [[ -d "$DEPS_ROOT/$sub" ]]; then
      CMAKE_ARGS+=("-D\${var}=$DEPS_ROOT/$sub")
    fi
  done
fi

cmake "\${CMAKE_ARGS[@]}"

SIGN_ARGS=(CODE_SIGNING_ALLOWED=NO)
if [[ "$MODE" == "archive" && -n "\${NODETOOL_IOS_DEVELOPMENT_TEAM:-}" ]]; then
  SIGN_ARGS=(CODE_SIGNING_ALLOWED=YES "DEVELOPMENT_TEAM=\${NODETOOL_IOS_DEVELOPMENT_TEAM}")
fi

if [[ "$MODE" == "archive" ]]; then
  xcodebuild -project "$BUILD_DIR/NodeToolGameIOS.xcodeproj" \\
    -scheme NodeToolGameIOS \\
    -configuration "$CONFIG" \\
    -sdk iphoneos \\
    -arch arm64 \\
    -archivePath "$BUILD_DIR/NodeToolGameIOS.xcarchive" \\
    "\${SIGN_ARGS[@]}" \\
    archive
else
  xcodebuild -project "$BUILD_DIR/NodeToolGameIOS.xcodeproj" \\
    -scheme NodeToolGameIOS \\
    -configuration "$CONFIG" \\
    -sdk "$SYSROOT" \\
    -arch arm64 \\
    "\${SIGN_ARGS[@]}" \\
    build
fi
`;
}

function buildIosReadme(app: AppMetadata): string {
  return `# ${app.name} (iOS / iPadOS Native Export)

Bundle Identifier: \`${app.identifier}\`
Version: \`${app.version}\`

## Contents

- \`CMakeLists.txt\` — Reproducible ARM64 CMake/Xcode project (Luau interpreter mode, no Qt or desktop targets)
- \`App/\` — UIKit/Metal host application shell and \`Info.plist\`
- \`content/game.json\` — Validated native game document
- \`content/assets/\` and \`content/content-manifest.json\` — Bundled assets with SHA-256 digests
- \`THIRD_PARTY_NOTICES.txt\` — Required third-party dependency license notices
- \`scripts/build-ios.sh\` — Helper script for simulator, device, and archive builds

## Building

Signing credentials and team IDs are never embedded in this project.

\`\`\`sh
./scripts/build-ios.sh --simulator --engine-dir /path/to/native/game
./scripts/build-ios.sh --archive --engine-dir /path/to/native/game
\`\`\`

Supply signing identity only in CI or local archive environments via \`NODETOOL_IOS_DEVELOPMENT_TEAM\`.
`;
}

export async function exportNativeIosBundle(
  document: NativeGameDocument,
  options: ExportIosOptions
): Promise<ExportIosReport> {
  const toolchain = checkIosToolchain(options.env, options.toolchainProbe);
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

  const iosAppTemplateDir = options.templateDir ?? join(repoRootFromModule(), "native", "game", "ios", "App");
  const appTemplateFiles = [
    "main.mm",
    "AppDelegate.h",
    "AppDelegate.mm",
    "GameViewController.h",
    "GameViewController.mm",
    "LaunchScreen.storyboard"
  ];
  const templateContents = new Map<string, string>();
  const missingTemplates: string[] = [];
  for (const fileName of appTemplateFiles) {
    const templatePath = join(iosAppTemplateDir, fileName);
    if (!await pathExists(templatePath) || !(await stat(templatePath)).isFile()) {
      missingTemplates.push(templatePath);
      continue;
    }
    templateContents.set(fileName, await readFile(templatePath, "utf8"));
  }
  if (missingTemplates.length > 0) {
    throw new Error(
      `Missing required iOS app template file(s): ${missingTemplates.join(", ")}`
    );
  }

  return commitStagedExport(
    options.out,
    options.force === true,
    async (stageDir) => {
      const files = new Map<string, string | Uint8Array>();
      files.set("CMakeLists.txt", buildIosCmakeLists(app));
      files.set("App/Info.plist", buildInfoPlist(app, endpointInfo?.url));
      for (const [fileName, source] of templateContents) {
        files.set(`App/${fileName}`, source);
      }

    files.set("content/game.json", content.documentBytes);
    files.set("content/assets.manifest.json", content.assetsManifestBytes);
    for (const [assetRelPath, bytes] of content.stagedAssetFiles) {
      files.set(`content/assets/${assetRelPath}`, bytes);
    }
    const manifestExtra: { app: typeof app; multiplayerEndpoint?: string } = { app };
    if (endpointInfo) {
      manifestExtra.multiplayerEndpoint = endpointInfo.url;
    }
    const contentManifest = buildContentManifest(content, "ios", manifestExtra);
    files.set("content/content-manifest.json", `${JSON.stringify(contentManifest, null, 2)}\n`);
    files.set("THIRD_PARTY_NOTICES.txt", licenses.noticesText);
    files.set("scripts/build-ios.sh", buildIosHelperScript());
    files.set("README.md", buildIosReadme(app));

    await writeStagedFiles(stageDir, files);
    await chmod(join(stageDir, "scripts", "build-ios.sh"), 0o755);

    const inventory = await collectDirectoryInventory(stageDir);
    const reportBase: { -readonly [K in keyof ExportIosReport]: ExportIosReport[K] } = {
      engine: content.document.engine,
      schemaVersion: content.document.schemaVersion,
      dimension: content.document.dimension,
      target: "ios",
      output: options.out,
      entry: "CMakeLists.txt",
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
    const report: ExportIosReport = reportBase;

    const bundleMap = new Map<string, string | Uint8Array>([
      ["bundle.json", `${JSON.stringify(report, null, 2)}\n`]
    ]);
    await writeStagedFiles(stageDir, bundleMap);
    return report;
    },
    { protectedPaths: [options.assetsDir, options.noticesPath, iosAppTemplateDir] }
  );
}
