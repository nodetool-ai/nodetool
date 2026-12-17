# Audio I/O

Shared C++20 audio device, clock-feed, PCM ring, and callback CPU metering layer used by the [timeline player](../timeline-player/README.md) and the [realtime engine](../realtime/README.md), per [realtime design §14.4](../../docs/plans/graph-runner-realtime.md#144-project-layout).

It depends on the C++20 standard library, `Threads::Threads`, and vendored [miniaudio v0.11.22](third_party/miniaudio.h) only. No Qt, FFmpeg, or timeline code is allowed here. Source files keep the `src/audio/` and `src/playback/` layout of `native/timeline-player/src` so include paths stay identical across consumers.

## Targets

Defined in [`CMakeLists.txt`](CMakeLists.txt) (`CMAKE_CXX_STANDARD 20`, `CMAKE_CXX_SCAN_FOR_MODULES OFF`):

| Target | Kind | Include dirs | Link libraries & notes |
|---|---|---|---|
| `nodetool_audio_io` | `STATIC` | `PUBLIC`: `src`, `third_party` | `PUBLIC`: `Threads::Threads`. `PRIVATE`: platform libs (see below). AppleClang adds `INTERFACE` `-fexperimental-library`. `third_party` is public so `LoopbackCapture` and realtime spikes share the single compiled miniaudio TU. |
| `nodetool_audio_io_test_support` | `INTERFACE` | `INTERFACE`: `tests/support` | Provides `audio/TestAllocationCounter.h` and `audio/SanitizerBuild.h` for zero-allocation realtime tests. |
| `audio-io-test` | Executable (`CTest`: `audio-io`) | — | Built when `PROJECT_IS_TOP_LEVEL AND BUILD_TESTING`. Links `nodetool_audio_io` and `nodetool_audio_io_test_support`; 60 s test timeout. |

Platform libraries linked privately by `nodetool_audio_io`:

- **macOS (`APPLE`)**: `-framework CoreAudio`, `-framework AudioToolbox`, `-framework CoreFoundation`.
- **Linux / Unix (`UNIX`)**: `${CMAKE_DL_LIBS}` and `m` (miniaudio loads ALSA and PulseAudio at runtime).
- **Windows**: none beyond `Threads::Threads`.

[`src/audio/miniaudio.cpp`](src/audio/miniaudio.cpp) compiles `MINIAUDIO_IMPLEMENTATION` once with compiler warnings disabled (`-w` / `/w`) and defines `MA_NO_DECODING`, `MA_NO_ENCODING`, `MA_NO_GENERATION`, `MA_NO_RESOURCE_MANAGER`, `MA_NO_NODE_GRAPH`, and `MA_NO_ENGINE`. Only the device API and the null and system backends are compiled.

## Components

| File | Namespace & key types | Responsibility |
|---|---|---|
| [`src/audio/PlaybackDevice.h`](src/audio/PlaybackDevice.h), [`.cpp`](src/audio/PlaybackDevice.cpp) | `nt::audio::PlaybackDevice` (`Backend`, `Notification`, `Config`, `Callbacks`, `Selector`, `Latency`) | Mono or stereo `float32` miniaudio playback device with `Backend::Null` for automated checks. Owns the `ma_context` and `ma_device` and releases both in `close()` or its destructor. |
| [`src/audio/OutputLatency.h`](src/audio/OutputLatency.h), [`.cpp`](src/audio/OutputLatency.cpp) | `nt::audio::OutputLatency`, `queryCoreAudioOutputLatency` | Queries CoreAudio output latency properties (`deviceFrames`, `safetyFrames`, `streamFrames`, `bufferFrames`, `deviceRate`, `seconds`); returns `ok = false` off macOS or on property failure. |
| [`src/audio/PcmRing.h`](src/audio/PcmRing.h) | `nt::audio::PcmRing` | Lock-free single-producer, single-consumer stereo float ring indexed by absolute source frame. |
| [`src/audio/AudioCpuMeter.h`](src/audio/AudioCpuMeter.h), [`.cpp`](src/audio/AudioCpuMeter.cpp) | `nt::audio::AudioCpuThresholds`, `AudioCpuMeter`, `AudioCpuOverloadDetector`, `AudioOverloadReason`, `AudioOverloadEvent` | Pure C++20 callback CPU load metering and sustained-overload detection without OS clock calls. |
| [`src/playback/AudioClockFeed.h`](src/playback/AudioClockFeed.h), [`.cpp`](src/playback/AudioClockFeed.cpp) | `nt::playback::SeqLock<T>`, `RealtimeSeqLockReader<T, Attempts>`, `TransportCommand`, `AudioAnchor`, `CallbackState`, `DeviceInfo`, `AudioClockFeed`, `AudioReading`, `audibleTimeline`, `CallbackClockDriver` | Audio-master clock state (three single-writer seqlocks plus `AudioCpuMeter`), bounded realtime reader, callback protocol driver, and audible playhead interpolation. |
| [`src/audio/miniaudio.cpp`](src/audio/miniaudio.cpp) | miniaudio v0.11.22 | Single-TU miniaudio implementation for `nodetool_audio_io`. |
| [`tests/support/audio/TestAllocationCounter.h`](tests/support/audio/TestAllocationCounter.h) | `nt::testing::countAllocations`, `allocations`, `countsAnAllocation` | Per-thread heap allocation counter for realtime tests (`nodetool_audio_io_test_support`). |
| [`tests/support/audio/SanitizerBuild.h`](tests/support/audio/SanitizerBuild.h) | `NT_SANITIZED` | Defines `NT_SANITIZED` in ASan and TSan builds using both `__SANITIZE_*__` and `__has_feature` (required for Clang 18 on CI). |

### PlaybackDevice and OutputLatency

- `PlaybackDevice::open(config, callbacks, select, &error)` creates a stopped device and returns `nullptr` (populating `error`) if `callbacks.render` is null, `config.channels` is outside `[1, 2]`, or context/device creation fails.
- `Config` defaults: `Backend::Null`, `sampleRate = 48000` (`0` uses the device's own rate), `periodFrames = 480` (clamped to `>= 64`), `channels = 2`.
- Output buffers are configured with `noPreSilencedOutputBuffer = MA_TRUE` and `noClip = MA_TRUE`: `callbacks.render` must write all `frames * channels` samples.
- `Selector` runs once on the control thread inside `open()`, receiving the enumerated playback device names; returning `std::nullopt` selects the default device.
- `Callbacks::notify` maps miniaudio notifications to `Started`, `Stopped`, `Rerouted`, and `Other`.
- `Callbacks::overload` registers a CoreAudio `kAudioDeviceProcessorOverload` property listener on macOS when running on the CoreAudio backend and detaches it in `close()`.
- `stop()` halts callbacks while keeping the device open so `start()` can resume it; the backend reports `Notification::Stopped`, matching a self-stopped device. `close()` is idempotent.
- `outputLatency()` queries CoreAudio (`device + safety + first output stream + buffer` divided by `nominalSampleRate`) when available, and otherwise falls back to `(internalPeriodSizeInFrames * internalPeriods) / internalSampleRate()`.

### AudioClockFeed and CallbackClockDriver

`AudioClockFeed` splits shared clock state into three single-writer `SeqLock` fields plus an `audio::AudioCpuMeter cpu` member so writers never block each other:

- `command` (`SeqLock<TransportCommand>`): latest transport command (`seq`, `playing`, `rate`, `seekSeq`, `seekMs`, `seekIssuedNs`, `scrub`, `keepPitch`, `loopStartMs`, `loopEndMs`). Every command carries the newest `seekSeq` so a rate change cannot hide an unstarted seek.
- `callback` (`SeqLock<CallbackState>`): published at the start of each render buffer (`framesAtStart`, `hostTimeNs`, `bufferFrames`, and up to `kAnchorHistory = 32` oldest-first `AudioAnchor` entries).
- `device` (`SeqLock<DeviceInfo>`): `running`, `sampleRate`, `outputLatencySec`, and `generation` (bumped on each device start or reroute).

`RealtimeSeqLockReader<T, Attempts = 64>` exposes only bounded `tryLoad(T& out)` and `failedReads()`, with no blocking `load()` ([realtime design §11.4](../../docs/plans/graph-runner-realtime.md#114-bounds-and-reclamation)). If every attempt overlaps a write, `out` stays unchanged and `failedReads()` increments.

`CallbackClockDriver::beginBlock(hostTimeNs, frames, sampleRate, pcmReadyForSeek[, wrapReady])` reads `feed.command` with 64 bounded attempts (retaining the last coherent command on overlap), waits up to `kStartDeadlineNs` (300 ms) for seek PCM readiness before starting late, handles device-side loop wraps when `rate == 1.0`, `!keepPitch`, and `loopEndMs > loopStartMs >= 0`, publishes `CallbackState`, and advances `framesRendered()`.

`audibleTimeline(cb, device, nowNs)` interpolates elapsed time clamped to `cb.bufferFrames`, subtracts `device.outputLatencySec`, and sets `AudioReading::held = true` at the target time when a newer seek or play start is not yet audible.

### PcmRing

`PcmRing(capacityFrames, firstFrame)` rounds `capacityFrames` up to a power of two and allocates `capacity * 2` floats once at construction. The producer appends interleaved stereo frames with `write(stereo, frames)` and marks source EOF with `markEnd(endFrame)` (reads at or after `endFrame` are silence, not underruns). The consumer reads frames in `[readFloor(), readableEnd())` via `get(f, l, r)` and frees older frames with `release(frame)`.

### AudioCpuMeter and AudioCpuOverloadDetector

`AudioCpuThresholds` defines the single set of metering and stop constants:

| Constant | Value | Meaning |
|---|---|---|
| `kSmoothingWindowMs` | `300.0` ms | Exponential smoothing time constant (`1 - exp(-deadlineMs / 300)`). |
| `kWarnLoad` / `kErrorLoad` / `kOverloadLoad` | `0.70` / `0.90` / `1.00` | UI warning, error, and overload load fractions (`elapsedNs / deadlineNs`). |
| `kSustainedOverloadMs` | `500.0` ms | Continuous time with `smoothedLoad > 1.0` that triggers `AudioOverloadReason::SustainedLoad`. |
| `kOverloadDropoutCount` / `kOverloadDropoutWindowMs` | `3` in `2000.0` ms | Dropout count within the rolling window that triggers `AudioOverloadReason::Dropouts`. |
| `kUiPollIntervalMs` | `100` ms | Nominal GUI polling period (~10 Hz). |

`AudioCpuMeter` asserts lock-free `std::atomic<double>` and `std::atomic<std::uint64_t>` at compile time. `recordCallback(elapsedNs, deadlineNs)` updates smoothed load, CAS-updates peak load, increments `xruns` when `elapsedNs > deadlineNs`, and increments `callbacks`. `recordDeviceUnderrun()` atomically increments `xruns`. `readAndResetPeak()` returns a `Snapshot` and resets peak load to `0.0`. `reset()` zeroes all counters and increments `generation`.

`AudioCpuOverloadDetector` stores dropout timestamps in a fixed 256-entry ring (no heap allocation) and never triggers while `playing` is false.

### Test allocation counter

Include `audio/TestAllocationCounter.h` in exactly one `.cpp` file per test executable because it defines replaceable global `operator new` and `operator delete` in unsanitized builds. Under Clang sanitizers (`NT_SANITIZED`), it installs `__sanitizer_install_malloc_and_free_hooks` instead (unless `NT_TEST_MANUAL_ALLOCATION_HOOKS` is defined). Call `nt::testing::countsAnAllocation()` as a positive control before asserting zero allocations.

## Ownership and threading

- **Realtime thread rule**: Code running on the device callback or any realtime thread must not lock, allocate, block, or log. Read seqlocks through `RealtimeSeqLockReader`, never through blocking `SeqLock::load()`.
- **`PlaybackDevice`**: `open`, `start`, `stop`, and `close` run on one control thread. Accessors and `outputLatency()` may run on a non-realtime worker while the device is open; join that worker before `close()`. The render callback runs on the device's realtime thread. The notification callback runs on a miniaudio or backend thread, may call `outputLatency()` on `Rerouted`, and can run while `open()` is still executing before the caller holds the returned device. The optional `overload` callback runs on the CoreAudio property listener thread and must be lock-free and allocation-free. `Callbacks::user` must outlive the device; `close()` returns only after callbacks have stopped.
- **`AudioClockFeed` and `CallbackClockDriver`**: Each `SeqLock` has one writer (GUI/transport writes `command`, device callback writes `callback`, non-realtime engine writes `device`). `RealtimeSeqLockReader` and `CallbackClockDriver` each belong to one realtime thread, and the borrowed `SeqLock` or `AudioClockFeed` must outlive them.
- **`PcmRing`**: One producer thread (`write`, `writeEnd`, `freeFrames`, `markEnd`) and one consumer thread (`readableEnd`, `readFloor`, `endFrame`, `get`, `release`). `get(f, l, r)` requires `f` in `[readFloor(), readableEnd())`.
- **`AudioCpuMeter` and `AudioCpuOverloadDetector`**: `recordCallback()` is audio-callback-thread only; `recordDeviceUnderrun()` is safe from audio or device threads; `readAndResetPeak()` and all `AudioCpuOverloadDetector` methods are GUI-thread only; `AudioCpuMeter::reset()` runs on the control thread only while no audio callback is running.

## Integration

Add the directory from a parent `CMakeLists.txt` with a guard so multiple modules can share one target:

```cmake
if(NOT TARGET nodetool_audio_io)
    add_subdirectory(../audio-io ${CMAKE_CURRENT_BINARY_DIR}/audio-io)
endif()

target_link_libraries(my_audio_target PRIVATE nodetool_audio_io)
target_link_libraries(my_audio_test PRIVATE nodetool_audio_io nodetool_audio_io_test_support)
```

Minimal playback device setup on the null backend:

```cpp
#include "audio/PlaybackDevice.h"

void render(void* /*user*/, float* interleaved, std::uint32_t frames) {
    for (std::uint32_t i = 0; i < frames * 2; ++i) interleaved[i] = 0.0f;
}

nt::audio::PlaybackDevice::Config cfg{
    .backend = nt::audio::PlaybackDevice::Backend::Null,
    .sampleRate = 48000,
    .periodFrames = 480,
    .channels = 2,
};
nt::audio::PlaybackDevice::Callbacks cbs{.render = &render, .user = nullptr};
std::string error;
auto device = nt::audio::PlaybackDevice::open(cfg, cbs, {}, &error);
if (device && device->start()) {
    // ...
    device->close();
}
```

## Build and test

[`CMakePresets.json`](CMakePresets.json) defines three Ninja presets (`release`, `sanitize`, and `tsan`, each building in `build/<preset>` with 2 parallel jobs):

| Preset | `CMAKE_BUILD_TYPE` | Sanitizer flags |
|---|---|---|
| `release` | `Release` | None (runs allocation-counter checks in `audio-io-test`) |
| `sanitize` | `RelWithDebInfo` | `-fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=undefined` |
| `tsan` | `RelWithDebInfo` | `-fsanitize=thread -fno-omit-frame-pointer` |

From `native/audio-io` (tested on Linux CI; run all three presets after a change):

```sh
cmake --preset sanitize
cmake --build --preset sanitize
ctest --preset sanitize
```

Substitute `release` or `tsan` for the other presets.

[`audio-io-test`](tests/audio_io_test.cpp) verifies:

- `RealtimeSeqLockReader` exposes no blocking `load()` at compile time, returns immediately without modifying `out`, and increments `failedReads()` when a writer holds the lock via `holdWriteForTest()`, while unbounded `SeqLock::load()` waits until `releaseWriteForTest()`.
- `CallbackClockDriver::beginBlock` keeps the last coherent command under a held command lock and applies the new command after release.
- `PcmRing` rounds capacity up to a power of two and tracks `writeEnd()` and `freeFrames()`.
- `PlaybackDevice` on `Backend::Null` rejects invalid channel counts, runs `Selector`, reports sample rate, layout, internal period/rate, backend name, and buffer latency, does not render before `start()`, delivers `Started` and `Stopped` notifications across `stop()`/`start()` restart, stops calling back after `close()`, tolerates idempotent `close()`, and allocates nothing on the device thread between callbacks.

Allocation counting in `audio-io-test` runs in unsanitized builds only (`#ifndef NT_SANITIZED`), because sanitizers own the allocator and GCC does not ship `<sanitizer/allocator_interface.h>`.

## Related

- [Audio I/O agent rules](AGENTS.md)
- [Native ownership and sanitizer rules](../AGENTS.md)
- [Timeline player](../timeline-player/README.md)
- [Realtime engine](../realtime/README.md)
- [Realtime design §14.4](../../docs/plans/graph-runner-realtime.md#144-project-layout) and [§11.4](../../docs/plans/graph-runner-realtime.md#114-bounds-and-reclamation)
- Miniaudio license (public domain / MIT No Attribution): end of [`third_party/miniaudio.h`](third_party/miniaudio.h)
