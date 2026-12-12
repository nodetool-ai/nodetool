# Native Game iOS and iPadOS Host

Standalone Apple ARM64 CMake and Xcode host for the portable C++20 game engine
in [native/game/cmake/Portable.cmake](../cmake/Portable.cmake). This target
compiles the simulation runtime, Jolt physics, EnTT scene registry, and Luau
interpreter without desktop tools, Qt desktop widgets, editor modules, or
`Luau.CodeGen`.

## Architecture

- [`src/platform/ios/IosPlatformAdapter.{h,cpp}`](../src/platform/ios/IosPlatformAdapter.h):
  fixed 60 Hz step accumulator with delta clamp, offline `Session` ownership,
  multiplayer transport hooks, suspend/resume lifecycle, safe-area/orientation
  state, bundled asset reader, and bounded 16 KiB local save storage.
- [`src/platform/ios/IosInputAdapter.{h,cpp}`](../src/platform/ios/IosInputAdapter.h):
  multi-touch virtual movement stick, camera look drag impulse, safe-area action
  buttons, `GCController` hardware gamepad bridge, and `touchesCancelled` /
  suspend reset with zero stuck controls.
- [`src/platform/ios/IosAudioSession.{h,cpp}`](../src/platform/ios/IosAudioSession.h)
  and [`IosAudioSessionBridge.mm`](../src/platform/ios/IosAudioSessionBridge.mm):
  single-stream `AVAudioSession` interruption and route-change state machine
  that prevents duplicate audio streams across interruptions and backgrounding.
- [`src/platform/ios/IosMetalHost.{h,mm}`](../src/platform/ios/IosMetalHost.h):
  `CAMetalLayer` and `MTLDevice` surface lifecycle bridge handling resize,
  orientation, background suspension teardown, foreground surface rebuild, and
  Metal shader format compatibility reporting.
- [`App/`](App/GameViewController.mm): universal iPhone and iPad UIKit shell
  (`NTGameAppDelegate`, `NTGameViewController`, `NTMetalGameView`, `Info.plist`,
  `LaunchScreen.storyboard`) wiring touches, controllers, safe-area insets,
  `CADisplayLink`, audio interruptions, and bundled game documents. No signing
  credentials or team IDs are stored in this project.

## Building

Run the reproducible build script for ARM64 iOS Simulator, ARM64 iOS Device
(unsigned archive-ready), and Xcode Simulator bundle builds:

```bash
node native/game/ios/build-ios.mjs \
  --target all \
  --deps-root /path/to/native/game/build/_deps
```

Pass `--target simulator`, `--target device`, or `--target xcode-sim` to run a
single target, and `--keep-build` to inspect build outputs.

For signed device archives, generate the Xcode project and pass your signing
identity and team outside the repository:

```bash
cmake -S native/game/ios -B native/game/ios/build-xcode-archive -G Xcode \
  -DCMAKE_SYSTEM_NAME=iOS \
  -DCMAKE_OSX_SYSROOT=iphoneos \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DGAME_LUAU_CODEGEN=OFF
xcodebuild -project native/game/ios/build-xcode-archive/NodeToolGameIOS.xcodeproj \
  -scheme NodeToolGameIOS -configuration Release -sdk iphoneos \
  CODE_SIGNING_ALLOWED=YES DEVELOPMENT_TEAM=<YOUR_TEAM_ID> \
  -archivePath NodeToolGameIOS.xcarchive archive
```

## Host Adapter Tests

Run the deterministic host test suite (including AddressSanitizer and
UndefinedBehaviorSanitizer):

```bash
cmake -S native/game/ios/tests -B native/game/ios/build-host-tests -G Ninja \
  -DGAME_SANITIZERS=ON \
  -DFETCHCONTENT_SOURCE_DIR_JSON=/path/to/_deps/json-src \
  -DFETCHCONTENT_SOURCE_DIR_JOLT=/path/to/_deps/jolt-src \
  -DFETCHCONTENT_SOURCE_DIR_ENTT=/path/to/_deps/entt-src \
  -DFETCHCONTENT_SOURCE_DIR_LUAU=/path/to/_deps/luau-src
cmake --build native/game/ios/build-host-tests
ctest --test-dir native/game/ios/build-host-tests --output-on-failure
```

## Shader and Packaging Findings

- **Minimum iOS deployment target (`16.4`)**: `native/game/src/core/ScriptValue.cpp`
  uses floating-point `std::to_chars`, which Apple's libc++ introduced in iOS
  16.3. Both [CMakeLists.txt](CMakeLists.txt) and [build-ios.mjs](build-ios.mjs)
  default to `CMAKE_OSX_DEPLOYMENT_TARGET=16.4`.
- **Luau interpreter path**: `GAME_LUAU_CODEGEN=OFF` is enforced in
  [CMakeLists.txt](CMakeLists.txt) and [Dependencies.cmake](../cmake/Dependencies.cmake),
  excluding `Luau.CodeGen` and keeping `LUA_USE_LONGJMP=0` for C++ exception
  unwinding on iOS (JIT/W^X executable pages are disallowed on iOS).
- **QRhi Metal shaders**: All shaders under `native/game/src/render/shaders/`
  compile cleanly through Qt 6.12 `qsb` to both MSL 1.2 (`--msl 12`) and MSL 2.0
  (`--msl 20`). Offline `.metallib` precompilation via `xcrun -sdk iphoneos metal`
  requires installing the optional Xcode `MetalToolchain` component
  (`xcodebuild -downloadComponent MetalToolchain`); without it, QRhi Metal
  compiles MSL payloads at runtime through `MTLLibrary`.
- **Render target formats**: `Scene3D` uses `BGRA8Unorm` (swapchain),
  `RGBA16Float` (HDR scene), `RG16Float` (DFG LUT), `Depth32Float` (depth),
  `R8Unorm` (GTAO), and optional `R32Uint` (editor picking). All are supported
  on Apple A11+ Metal GPUs. Editor picking (`R32Uint`) and heavy post-processing
  can be disabled on mobile players to reduce memory bandwidth.
- **Qt for iOS packaging**: The portable C++ engine and Metal lifecycle host
  build without Qt. Integrating the full `game_render` QRhi renderer on iOS
  requires a Qt 6.12 for iOS cross-compiled SDK (not bundled in the macOS
  desktop Qt installation).

## Simulator vs Physical-Device Qualification

| Check | Simulator / Cross-Compile | Physical iPhone / iPad |
|---|---|---|
| ARM64 `iphoneos` static libs and unsigned app bundle | Automated via `build-ios.mjs --target device` | Requires signed archive install |
| ARM64 `iphonesimulator` libs and Xcode app bundle | Automated via `build-ios.mjs --target xcode-sim` | N/A |
| Lifecycle, multi-touch, `touchesCancelled`, audio interruptions, bundled assets, offline playground ticks | Automated via `IosAdapterTest.cpp` (ASan+UBSan) | Manual touch, call interruption, and app-switcher verification |
| Sustained frame time, memory pressure, thermal throttling, physical `GCController` latency | Not representative on simulator | Unverified (requires attached physical iPhone and iPad hardware) |
