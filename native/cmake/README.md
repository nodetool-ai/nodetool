# Shared Native CMake Helpers (`native/cmake`)

`native/cmake` holds shared CMake dependency modules, compiler-cache wiring, and patch helpers used across C++ targets under `native/`. It has no `CMakeLists.txt`, builds no targets of its own, and carries no Qt or runtime dependencies — consumers include individual `.cmake` files directly. `native/timeline`, `native/timeline-player`, and `native/node-editor` consume `Immer.cmake`; `native/timeline` consumes `CompilerCache.cmake`; `native/instruments` (and transitively `native/juce-bridge` and `native/timeline`) plus `native/vst-host` consume `Juce.cmake`.

## Modules and Files

| File | Kind | Defines / Provides | Direct Consumers |
|---|---|---|---|
| [`Immer.cmake`](Immer.cmake) | CMake module (`include_guard(GLOBAL)`) | `INTERFACE` target `immer` via `FetchContent` (`arximboldi/immer` `v0.9.1`, shallow clone, patched) | `native/timeline-player`, `native/timeline`, `native/node-editor` (`cmake/Schema.cmake`) |
| [`immer-inner-node-size.patch`](immer-inner-node-size.patch) | Unified diff (`immer/detail/rbts/node.hpp`) | Floors packed RBTS node allocations to `sizeof(impl_t)` / `sizeof(relaxed_t)` for UBSan | Applied by `Immer.cmake` via `ApplyPatchOnce.cmake` |
| [`ApplyPatchOnce.cmake`](ApplyPatchOnce.cmake) | CMake script (`-P`) | Idempotent, shell-free `git apply` wrapper (`-DPATCH=<file>`) | `PATCH_COMMAND` in `Immer.cmake` |
| [`Juce.cmake`](Juce.cmake) | CMake module (`include_guard(GLOBAL)`) | Upstream `JUCE` targets and helpers via `FetchContent` (`juce-framework/JUCE` `8.0.17-security`, shallow clone) | `native/instruments`, `native/vst-host` |
| [`CompilerCache.cmake`](CompilerCache.cmake) | CMake module | Option `NT_COMPILER_CACHE` (`ON`); sets C/C++/ObjC++ compiler launchers to `ccache` | `native/timeline` |

## Helpers, Variables, and Patches

### `Immer.cmake` and `immer-inner-node-size.patch`

| Item | Detail |
|---|---|
| Target | `immer` (`INTERFACE` library, `SYSTEM INTERFACE` include dir `${immer_SOURCE_DIR}`) |
| Pinned source | `https://github.com/arximboldi/immer.git` tag `v0.9.1` (`GIT_SHALLOW TRUE`, `SOURCE_SUBDIR immer`, Boost license) |
| Offline override | `-DFETCHCONTENT_SOURCE_DIR_IMMER=<dir>` (skips `FetchContent` download and `PATCH_COMMAND`) |
| Guarding | `include_guard(GLOBAL)` and `if(NOT TARGET immer)` allow nested subprojects (`timeline` + `timeline-player`) to include it safely |

`immer` v0.9.1 constructs RBTS leaf and inner nodes as a whole `node_t` (`impl_t`) and relaxed blocks as a whole `relaxed_t`. For large element types such as generated timeline and node-editor schema structs, the packed byte size can be smaller than `sizeof(impl_t)` or `sizeof(relaxed_t)`, causing UndefinedBehaviorSanitizer to report insufficient storage during placement construction. [`immer-inner-node-size.patch`](immer-inner-node-size.patch) patches `immer/detail/rbts/node.hpp` (adding `<algorithm>`) to clamp three size helpers with `std::max`:

- `sizeof_packed_leaf_n(count_t)` → `std::max(sizeof(impl_t), ...)`
- `sizeof_packed_inner_n(count_t)` → `std::max(sizeof(impl_t), ...)`
- `sizeof_packed_relaxed_n(count_t)` → `std::max(sizeof(relaxed_t), ...)`

### `ApplyPatchOnce.cmake`

Invoked via `cmake -DPATCH=<file> -P ApplyPatchOnce.cmake` inside a git checkout. Requires `find_package(Git REQUIRED)`. Runs `git apply --reverse --check "${PATCH}"` quietly first; if the reverse check returns non-zero, runs `git apply "${PATCH}"` and raises `FATAL_ERROR` on failure. Because it invokes Git directly from CMake script mode without `sh`, it runs identically on macOS, Linux, and Windows.

### `Juce.cmake`

| Item | Detail |
|---|---|
| Targets exposed | Upstream JUCE module targets (`juce::juce_audio_utils`, `juce::juce_dsp`, `juce::juce_gui_extra`, `juce::juce_audio_processors`, etc.) and functions (`juce_add_console_app`, `juce_add_plugin`, `JUCE_MODULES_DIR`) |
| Pinned source | `https://github.com/juce-framework/JUCE.git` tag `8.0.17-security` (`GIT_SHALLOW TRUE`) |
| Offline override | `-DFETCHCONTENT_SOURCE_DIR_JUCE=<dir>` pointing at a `8.0.17-security` checkout |
| Guarding | `include_guard(GLOBAL)` prevents duplicate `FetchContent` population when `instruments` and `vst-host` share one configure (`NT_INSTRUMENTS_HOST_TESTS=ON`) |

### `CompilerCache.cmake`

| Variable | Default | Behavior |
|---|---|---|
| `NT_COMPILER_CACHE` | `ON` | Enables automatic `ccache` lookup. Pass `-DNT_COMPILER_CACHE=OFF` to disable. |
| `CMAKE_CXX_COMPILER_LAUNCHER` | (unset) | If already set (for example `sccache` from [`.github/actions/native-compiler-cache/action.yml`](../../.github/actions/native-compiler-cache/action.yml)), `CompilerCache.cmake` makes no changes. |
| `NT_CCACHE_PROGRAM` | (auto-found) | Path returned by `find_program(NT_CCACHE_PROGRAM ccache)`. Applied to `CMAKE_C_COMPILER_LAUNCHER`, `CMAKE_CXX_COMPILER_LAUNCHER`, and `CMAKE_OBJCXX_COMPILER_LAUNCHER`. |

## Ordering, Offline Builds, and Policy Checks

- **Include `CompilerCache.cmake` before `project()`:** CMake binds compiler launchers during language initialization in `project()`. Including it afterward leaves `CMAKE_*_COMPILER_LAUNCHER` unused on first configure.
- **Offline `immer` checkouts are not auto-patched:** Setting `FETCHCONTENT_SOURCE_DIR_IMMER` bypasses `FetchContent`'s `PATCH_COMMAND`. Apply `immer-inner-node-size.patch` to that local checkout before running ASan/UBSan builds, or pass the already-patched `${immer_SOURCE_DIR}` from a parent build (as `native/timeline/CMakeLists.txt` does for `timeline_player_first_configure`).
- **Offline `JUCE` checkouts must stay unmodified at `8.0.17-security`:** Both `native/instruments` and `native/vst-host` expect that exact revision; see [native/instruments/AGENTS.md](../instruments/AGENTS.md).
- **Dependency-boundary allowlist:** [`native/ui_primitives/tools/check_dependencies.py`](../ui_primitives/tools/check_dependencies.py) explicitly allowlists `${CMAKE_CURRENT_LIST_DIR}/../cmake/Immer.cmake` and target `immer` for `timeline-player`. Adding another include from `native/cmake` into `timeline-player` requires updating that allowlist.
- **Affected-test and CI triggers:** [`scripts/test-affected-native.mjs`](../../scripts/test-affected-native.mjs) lists `native/cmake` under `timeline.sharedDirs`, so edits here mark `timeline` affected in `npm run test:affected:native`. [`.github/workflows/native-timeline.yml`](../../.github/workflows/native-timeline.yml) also triggers on `native/cmake/Juce.cmake`.

## Usage

### Compiler cache and pinned dependencies

```cmake
cmake_minimum_required(VERSION 3.24)

# Must precede project() so C/C++/ObjC++ compiler launchers take effect.
include(${CMAKE_CURRENT_LIST_DIR}/../cmake/CompilerCache.cmake)
project(ExampleNative LANGUAGES CXX)

include(${CMAKE_CURRENT_LIST_DIR}/../cmake/Immer.cmake)
add_library(example_model STATIC model.cpp)
target_link_libraries(example_model PUBLIC immer)
```

### Shared JUCE pin

```cmake
include(${CMAKE_CURRENT_LIST_DIR}/../cmake/Juce.cmake)

juce_add_console_app(example_audio PRODUCT_NAME "ExampleAudio")
target_link_libraries(example_audio PRIVATE juce::juce_audio_processors)
```

### Standalone idempotent patch application

```sh
cmake -DPATCH=/path/to/native/cmake/immer-inner-node-size.patch \
      -P /path/to/native/cmake/ApplyPatchOnce.cmake
```

## Verification and Testing

`native/cmake` has no standalone CTest suite; verify changes through the consuming builds and affected-test runner from the repository root.

### Verify `Juce.cmake` (`native/instruments` and `native/vst-host`)

```sh
QT_QPA_PLATFORM=offscreen cmake -S native/instruments -B native/instruments/build \
  -DCMAKE_BUILD_TYPE=Release
cmake --build native/instruments/build --target tst_instruments -j4
QT_QPA_PLATFORM=offscreen ctest --test-dir native/instruments/build \
  -R '^instrument_|^editor_' --output-on-failure
```

Add `-DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE` for offline configures. Pass `-DNT_INSTRUMENTS_HOST_TESTS=ON` to validate single-configure JUCE sharing between `native/instruments` and `native/vst-host` (`vst_host_test` and `tst_vsthostprotocol`).

### Verify `Immer.cmake`, `immer-inner-node-size.patch`, `ApplyPatchOnce.cmake`, and `CompilerCache.cmake`

```sh
# Confirm nested timeline + timeline-player configure reuses immer_SOURCE_DIR
ctest --test-dir native/timeline/build -R '^timeline_player_first_configure$' --output-on-failure

# Run the timeline ASan/UBSan preset (exercises patched RBTS node sizing)
cd native/timeline
cmake --preset sanitize
cmake --build --preset sanitize
QT_QPA_PLATFORM=offscreen NT_NO_HW_DECODE=1 ctest --preset sanitize --output-on-failure
```

To disable `ccache` during a configure check, pass `-DNT_COMPILER_CACHE=OFF`. After any edit under `native/cmake/`, run `npm run test:affected:native` (add `--dry-run` to inspect selection first).

## Related

- [Native C++ and Qt Agent Rules](../AGENTS.md)
- [Timeline](../timeline/README.md) and [Typed Document Design (D11–D12)](../timeline/docs/typed-document.md)
- [Timeline Player](../timeline-player/README.md)
- [Node Editor](../node-editor/README.md)
- [Instruments](../instruments/README.md) and [Instrument Library Rules](../instruments/AGENTS.md)
- [JUCE Bridge](../juce-bridge/README.md)
- [VST Host](../vst-host/README.md)
- [Dependency Checker](../ui_primitives/tools/check_dependencies.py)
- [Affected Native Test Selector](../../scripts/test-affected-native.mjs)
