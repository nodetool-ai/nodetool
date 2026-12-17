# Native Android Game Host

Native Android player host for NodeTool games. Compiles [Portable.cmake](../cmake/Portable.cmake) and `src/platform/android/*` into `libnodetool_game_android.so` via Android NDK and Gradle, targeting `arm64-v8a` with optional `x86_64` emulator builds.

## Prerequisites

- Android SDK platform 35 and build-tools 35.0.0 (`ANDROID_HOME` or `ANDROID_SDK_ROOT`)
- Android NDK r26+ or r27 (`ANDROID_NDK_HOME`, or installed under `$ANDROID_HOME/ndk/`)
- Android CMake 3.22.1 (`sdkmanager "cmake;3.22.1"`)
- JDK 17 and Gradle 8.7+

Check local environment readiness:

```bash
node native/game/android/build-android.mjs --check
```

## Build Commands

Installable debug APK (`arm64-v8a`):

```bash
node native/game/android/build-android.mjs --apk
```

Debug APK with x86_64 emulator ABI included:

```bash
node native/game/android/build-android.mjs --apk --abi arm64-v8a,x86_64
```

Release Android App Bundle (`.aab`):

```bash
node native/game/android/build-android.mjs --aab
```

Pass `--deps-root <path>` to reuse a pre-populated FetchContent `_deps` directory (`jolt-src`, `luau-src`, `json-src`, `entt-src`) and `--document <file>` to package a specific game document as `assets/game.json`. By default, `app/build.gradle.kts` stages `native/game/benchmarks/multiplayer-playground.json`.

### Release Signing

No keystore files, passwords, or machine-specific paths live in this project. To sign a release AAB in CI or a local release shell, export:

- `NODETOOL_ANDROID_KEYSTORE_FILE`
- `NODETOOL_ANDROID_KEYSTORE_PASSWORD`
- `NODETOOL_ANDROID_KEY_ALIAS`
- `NODETOOL_ANDROID_KEY_PASSWORD`

When unset, `:app:bundleRelease` builds an unsigned AAB.

## Host-Side C++ Verification

The portable Android C++ adapters compile and run on macOS and Linux without the Android NDK:

```bash
cmake -S native/game/src/platform/android -B native/game/build-android-host \
  -G Ninja -DGAME_SANITIZERS=ON \
  -DFETCHCONTENT_SOURCE_DIR_JOLT=<deps>/jolt-src \
  -DFETCHCONTENT_SOURCE_DIR_LUAU=<deps>/luau-src \
  -DFETCHCONTENT_SOURCE_DIR_JSON=<deps>/json-src \
  -DFETCHCONTENT_SOURCE_DIR_ENTT=<deps>/entt-src
cmake --build native/game/build-android-host --target game-android-adapter-tests
ctest --test-dir native/game/build-android-host --output-on-failure
```

## Vulkan vs GLES3 Fallback Policy

`evaluateAndroidGraphicsPolicy` in [AndroidGraphicsHost.cpp](../src/platform/android/AndroidGraphicsHost.cpp) selects the rendering backend at startup and exposes `GraphicsFeatureCaps` to the presentation layer.

| Condition | Selected Backend | Shadow Map | MSAA | Render Scale | Bloom / HDR |
|---|---|---|---|---|---|
| API >= 28, Vulkan 1.1+, swapchain + hardware level 1, RAM >= 4096 MiB | `Vulkan` | 2048 | 4x | 1.0 | On / On |
| API >= 28, Vulkan 1.1+, swapchain + hardware level 1, 2048–4095 MiB RAM | `Vulkan` | 1024 | 2x | 0.85 | Off / On |
| Vulkan unavailable, API < 28, denylisted driver, RAM < 2048 MiB, or `prefer_gles3` extra | `Gles3` | 512 | 1x | 0.75 | Off / Off |
| Neither Vulkan 1.1+ nor GLES3 available | `Unavailable` | 0 | 0 | 0.0 | Off / Off |

`AndroidManifest.xml` declares `android.hardware.vulkan.version` and `android.hardware.vulkan.level` with `android:required="false"` and `glEsVersion="0x00030000"` with `android:required="true"`, so GLES3 fallback devices can still install the APK/AAB.

## Emulator vs Physical-Device Qualification Matrix

| Check | Host C++ Suite | Android Emulator (`x86_64`) | Physical Mid-Tier ARM64 | Physical Low-Memory ARM64 |
|---|---|---|---|---|
| Fixed 60 Hz step + suspend zero-delta | Verified (host + ASan/UBSan) | Unverified (requires SDK/AVD) | Unverified (requires device) | Unverified (requires device) |
| Multi-touch + `ACTION_CANCEL` zero stuck input | Verified (host + ASan/UBSan) | Unverified (requires SDK/AVD) | Unverified (requires device) | Unverified (requires device) |
| Audio focus loss/duck/gain + single stream | Verified (host + ASan/UBSan) | Unverified (requires SDK/AVD) | Unverified (requires device) | Unverified (requires device) |
| Vulkan 1.1 vs GLES3 policy + `OUT_OF_DATE` rebuild | Verified (host + ASan/UBSan) | Unverified (SwiftShader/host GPU) | Unverified (Vulkan 1.1 hardware) | Unverified (GLES3 fallback hardware) |
| `AAssetManager` APK/AAB asset reads | Unverified (requires NDK/APK) | Unverified (requires APK) | Unverified (requires APK/AAB) | Unverified (requires APK/AAB) |
| Sustained 15 min frame time & thermal budget | N/A | N/A (host-bound) | Unverified (requires device) | Unverified (requires device) |
