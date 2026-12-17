# Realtime engine

C++20 realtime audio, control, and render engine for NodeTool, built with no Qt
or QuickJS dependency in core targets. It implements the [plan IR and
loader](schema/README.md), [control](control.md) and [audio](audio.md)
executors, [render scheduler and offline GPU backend](render.md),
[offline export driver and CLI](offline.md), live session and surface render
loop, browser `AudioWorklet` Wasm audio bridge, and the standalone M0
preparation spikes. See [milestone status and deferred acceptance
work](M1_STATUS.md) and the [realtime implementation
plan](../../docs/plans/graph-runner-realtime-issues.md).

## Documentation

| Document | Scope |
|---|---|
| [schema/README.md](schema/README.md) | Plan IR (`plan-v1.schema.json`), loader validation, diagnostics |
| [control.md](control.md) | Control register machine, built-in ops, fixed-quantum state |
| [audio.md](audio.md) | Audio executor, C DSP ABI 1, built-in kernels, browser `AudioWorklet` Wasm bridge and parity (`wasm/`) |
| [render.md](render.md) | Render scheduling, texture retention/LRU, offline `wgpu-native` backend, [pipeline API limitation](render.md#native-pipeline-api-limitation) |
| [offline.md](offline.md) | Exact offline clock, `nodetool-realtime live` export command, local slots, `graph-runner` integration |
| [M1_STATUS.md](M1_STATUS.md) | [Current acceptance evidence](M1_STATUS.md#current-m1-acceptance-evidence), [M0 hardware spike status](M1_STATUS.md#m0-hardware-spike-status), deferred work ledger |
| [AGENTS.md](AGENTS.md) | Ownership, sanitizer, and validation rules for this package |
| [spike/browser/README.md](spike/browser/README.md) | WP10 browser executor comparison and Q8 C++/Wasm decision |
| [spike/audio-worklet/README.md](spike/audio-worklet/README.md) | WP03 native/Wasm/Chrome `AudioWorklet` comparison spike |
| [spike/sync/README.md](spike/sync/README.md) | WP04 click/flash recording analyzer |

## Targets and dependencies

Defined in [CMakeLists.txt](CMakeLists.txt) and
[cmake/offline-gpu.cmake](cmake/offline-gpu.cmake) (`CMAKE_CXX_STANDARD 20`,
`-fno-fast-math -ffp-contract=off` / `/fp:strict`):

| Target | Kind | Key dependencies & notes |
|---|---|---|
| `nodetool_realtime` | `STATIC` | `nlohmann_json` (fetched `v3.11.3` if absent). Embeds `schema/plan-v1.schema.json`. Plan loader, control/audio/render executors, C DSP ABI, offline clock. |
| `nodetool_realtime_offline` | `STATIC` | `nodetool_realtime`. Offline export driver, slot loader, CLI parser. Adds `offline_image.cpp`, `stb`, and `nodetool_realtime_offline_gpu` when `NT_REALTIME_OFFLINE_GPU=ON`. |
| `nodetool_realtime_live` | `STATIC` | `nodetool_realtime`, [`nodetool_audio_io`](../audio-io/README.md), `Threads::Threads`, `${CMAKE_DL_LIBS}`, plus `avrt` (Windows) or CoreAudio/AudioToolbox/CoreFoundation (macOS). Adds `wgpu_surface_presenter.cpp`, `live_bench_gpu.cpp`, and `nt_realtime_wgpu` when `NT_REALTIME_OFFLINE_GPU=ON`. |
| `nodetool-realtime` | Executable | `nodetool_realtime_offline`, `nodetool_realtime_live`. Exposes `live` (offline export) and `live bench`. |
| `nodetool_realtime_offline_gpu` | `STATIC` (optional) | Built when `NT_REALTIME_OFFLINE_GPU=ON`. Links `nodetool_realtime` and `nt_realtime_wgpu` (pinned `wgpu-native` `v29.0.1.1`). |
| `nodetool_realtime_surface_presenter` | `INTERFACE` (optional) | Built when `NT_REALTIME_OFFLINE_GPU=ON`. Forwards `nodetool_realtime_live` with `WgpuSurfacePresenter` and `WgpuHeadlessBackend`. |
| `realtime-gpu-catalog` | Custom target (optional) | Built when `NT_REALTIME_OFFLINE_GPU=ON`. Runs Node on [gpu-catalog.mjs](../graph-runner/guest/host/gpu-catalog.mjs) to export `gpu-catalog.json`. |
| `realtime-audio-spike`, `realtime-audio-conversion` | Executables (optional) | Built when `NT_REALTIME_BUILD_SPIKES=ON` (default `ON`). M0 buffered audio and conversion spikes (`nodetool_audio_io`). |
| `realtime-wp01-surface-spike`, `realtime-wp04-sync-spike` | Executables (optional) | Built on macOS when `NT_REALTIME_BUILD_SPIKES=ON`, `NT_REALTIME_OFFLINE_GPU=ON`, and `NT_REALTIME_BUILD_MACOS_SURFACE_SPIKE=ON`. Requires `Qt6::Widgets`. |

The same plan, control, and audio C++ sources also compile to `wasm32` via
[wasm/audio_wasm.cpp](wasm/audio_wasm.cpp) and
[wasm/build_audio_wasm.py](wasm/build_audio_wasm.py), tested natively by
`realtime-wasm-audio-bridge` and in headless Chromium by
[wasm/verify_audio_parity.mjs](wasm/verify_audio_parity.mjs) (see
[audio.md](audio.md#browser-audioworklet-and-parity)).

## Live session core

WP12 adds `LiveSession` in [live_session.h](include/nodetool/realtime/live_session.h)
and the handoffs of design section 11.4 in [live.h](include/nodetool/realtime/live.h).
A session owns a prepare thread, an audio render thread and a `PlaybackDevice`
from [native/audio-io](../audio-io/README.md). `update` queues plan JSON. The
prepare thread loads it, builds the audio plan and publishes it through a
single-slot handoff. The audio render thread takes it at a quantum boundary and
retires the old plan through a fixed-capacity queue that the prepare thread
drains. Only the prepare thread destroys plans and slot values. The buffered
driver keeps a ring lead of two device periods and at least 8 quanta. An underrun
plays silence, is counted and raises the lead by one quantum. A device reroute
flushes the ring, reads the new device's output latency and starts a new clock
generation. A device that stops on its own clears the device-running flag of
the audio-applied table. While it is stopped the audio render thread renders
nothing, keeps taking plans and synced params, and `predictAudioSeconds` holds
at the rendered frames. A restart flushes the ring under a new clock
generation. The `realtime-live` test runs these on the null device. The render thread and
surface (WP14, covered below), tap and capture rings (WP22, WP26) and live slot
replacement inside the executors (WP19) are not part of `LiveSession`.

## Params, synced changes and events

WP13 adds [params.h](include/nodetool/realtime/params.h). The session owns a
fixed param table of single-writer seqlocks. `setParam` writes it under a mutex
that no realtime thread takes, and the prepare thread writes each plan's values
before it publishes the plan. A value equal to the stored one keeps its
revision. Each plan param has a sync policy: `immediate` (render only),
`audio` (audio only) or `synced` (both). The loader rejects an audio kernel that
reads an `immediate` param with reason `param_sync`, and the session rejects a
slot outside its table with `param_slot`.

At each quantum start the audio render thread reads the slots its plan uses
once. For each synced change it writes the revision, value, stream frame and
clock generation to the audio-applied table. It also records the newest four
plan revisions it took, with the quantum that took each. A render thread reads
both tables with bounded reads. `RenderParamApplier` applies a synced value in
the first frame whose audible stream frame reaches the recorded one, or at once
after a clock generation change or with no running device. A render domain
built with staging (`live::Domain<Plan>(maxSlots, true)`) holds up to two taken
plans. A synced plan swaps when its sound is audible. A full stage keeps its
oldest plan and replaces the newer one. The newest staged plan swaps at once
when the device stops or the record of the oldest is gone. `sendEvent` queues
events for the audio render thread. A full queue drops the newest event, and a
batch the plan cannot take is dropped without stopping the sound.

## Surface presenter, visual clock and submit gate

WP14 implements the live render loop and GPU sharing seam of design sections
8 (D7c to D7f), 9.2, 9.3, 9.4, 9.7 and 17:

- [visual_clock.h](include/nodetool/realtime/visual_clock.h) implements the
  visual clock of design D7c to D7e. It anchors to the audio position predicted
  for the presentation time on play, reset, a device change, or the first
  active frame after an idle skip. It advances by whole refresh periods,
  removes 5% of its error each frame, and removes an error over half a period
  in one counted step. The refresh period starts at the display mode period and
  is refined from intervals between paced acquires. Presentation time is the
  acquire time plus one period plus the host offset for the output device.
- [submit_gate.h](include/nodetool/realtime/submit_gate.h) implements the gate
  of section 9.2 rules 1 and 2. The render thread submits its frame first.
  After present it submits at most one queued batch unit, and the next waits
  until the device reports the prior unit done.
- [render_loop.h](include/nodetool/realtime/render_loop.h) adds
  `SurfaceDescriptor` (Metal, Win32, Xlib, XCB and Wayland), `AdaptiveScale`
  (`1.0 -> 0.75 -> 0.5` step-down and recovery), `RenderTargetBackend` and
  `RenderLoop`. `RenderLoop` runs a dedicated render thread and a separate
  prepare/poll thread (the sole caller of device polling under section 9.2
  rule 5). It skips acquires when paused or when a graph has no volatile pass
  (F51) while still draining queued batch units, handles resize, expose,
  `Outdated`/`Lost`, `Occluded` and Wayland acquire timeouts (RT-R1),
  unconfigures the surface before `detachSurface()` returns (section 7), and
  stops rendering on device loss without interrupting live audio (section 17).
- [wgpu_surface_presenter.h](include/nodetool/realtime/wgpu_surface_presenter.h)
  (built when `NT_REALTIME_OFFLINE_GPU=ON`) provides `WgpuSurfacePresenter`
  for all five native surface kinds with adapter capability checks, `Fifo` on
  the first surface, `Mailbox` fallback on secondary surfaces, and bounded
  Wayland acquire timeouts, plus `WgpuHeadlessBackend` for offscreen real-GPU
  testing without opening a window.
- `gr::host::gpu::Device` in
  [gpu_device.h](../graph-runner/src/host/gpu_device.h) exposes
  `nativeContext()`, `attachBatchGate()`, `detachBatchGate()` and
  `pollEvents()`. While a live gate is attached, `upload()`, `run()`,
  `runInto()` and `read()` route queue writes and submits through the gate,
  skip device-wide error scopes (F44), and wait for completion and readback
  mapping driven by the prepare/poll thread. Async pipeline creation and shader
  compilation info (`RT-F44`) remain blocked by unimplemented stubs in pinned
  `wgpu-native` `v29.0.1.1` (see [render.md](render.md#native-pipeline-api-limitation)).

## State across plan swaps

WP18 adds the audio state store of design section 11.3 to
[audio.h](include/nodetool/realtime/audio.h). The live session owns one
`AudioStateStore`, and only its prepare thread touches it. A node of a new plan
links the state block of the running plan when its state key is equal: graph
node, kernel id, `state_version`, structural params (`delayFrames`,
`bufferSlot`), sample rate, quantum and channel layout. Each other node gets a
new block, initialized before the plan is published. New blocks enter the
store only when the plan is accepted, so a rejected candidate leaves the running
plan's state untouched. After each drain the
prepare thread removes the blocks that no plan names. A swapped plan continues
the session's stream frame, so an oscillator, a delay or a player advances once
for each quantum across the swap, and events keep their stream frames. The
smoothing memory of an audio param follows its graph node and field in the same
store, so a ramp or one-pole filter continues from the value it last rendered
when a host write differs from the plan's value.

[continuity.h](include/nodetool/realtime/continuity.h) holds the sink offset
ramp. The audio render thread keeps the last two samples of each device sink.
In the first quantum after a swap that changed a sink's `subgraphHash`, it
predicts the first sample from the prior slope and adds the difference with a
linear decay over 256 frames. A sink whose `subgraphHash` is unchanged passes
its samples through. A plan with more than 16 device sinks is rejected with
`sink_limit`. `realtime-swap-state` drives plans the way the session does, on
one thread.

## Live bench and the stall test

WP15 adds `live bench` to `nodetool-realtime` and to graph-runner builds with
`NODETOOL_GRAPH_RUNNER_REALTIME=ON`:

```sh
nodetool-realtime live bench plan.json --profile stall --seconds 600 --null-audio --null-gpu \
  --budget native/realtime/budgets/live-null.json --json result.json
```

It runs a live audio session and `RenderLoop` under one load profile of design
section 13 and prints worst values for both audio and frames: mean, maximum and
99.9th percentile quantum render time, quanta over one quantum of audio,
longest over-budget run, underruns, minimum ring fill once the ring first held
a device period, mean/p99.9/maximum frame interval, missed refreshes,
`SubmitGate` batch counts and `maxBatchesAheadOfFrame`. A worker thread writes
the plan's first param at 60 Hz. `busy` adds one spinning thread per core,
`stall` makes the worker sleep 500 ms every 5 s from 2 s on, `swap`
republishes the plan once a second, and `gpu` submits continuous compute
batches through `SubmitGate` on an offscreen `WgpuHeadlessBackend` (requires
`NT_REALTIME_OFFLINE_GPU=ON` or `--null-gpu`). `--fps N` selects the target
refresh rate, `--null-audio` uses the null audio device, and
`--audio-device NAME` selects a specific system output device (failing if
absent instead of falling back to default speakers).

With `--budget` the command exits 1 and prints each miss. A run also misses
when it rendered no quanta or no frames, when the GPU device is lost, or when a
`stall`, `swap`, or `gpu` run was too short to stall, swap, or complete a batch
unit. [budgets/live-null.json](budgets/live-null.json) holds the headless CI
budget and [budgets/live-reference.json](budgets/live-reference.json) holds the
reference-machine section 13 budget (10-minute macOS arm64 results live in
[wp15-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp15-macos-arm64.json)).
The ctest tests `realtime-live-stall` (the section 15 stall test),
`realtime-live-bench-swap`, `realtime-live-bench-gpu-null`, and (in GPU builds)
`realtime-live-bench-gpu` exercise the profiles, while
`realtime-live-bench-budget-check` and `realtime-live-bench-frame-budget-check`
prove unreachable audio and frame budgets fail.

## Build and test

For the core, offline, and live targets without spikes, Node, Qt, GPU, or a
hardware audio device (using vendored miniaudio's null backend from
[native/audio-io](../audio-io/README.md)):

```sh
cmake -S native/realtime -B native/realtime/build -DNT_REALTIME_BUILD_SPIKES=OFF
cmake --build native/realtime/build --config Release
ctest --test-dir native/realtime/build -C Release --output-on-failure
```

On Linux, from `native/realtime`, [CMakePresets.json](CMakePresets.json) defines
the `release`, `sanitize` and `tsan` Ninja presets (with
`NT_REALTIME_BUILD_SPIKES=OFF`). Run `cmake --preset sanitize`,
`cmake --build --preset sanitize`, then `ctest --preset sanitize`. The native
CI job runs all three configurations. Windows ASan uses the flags and developer
environment described below; TSan is not available with MSVC.

For the GPU targets (provisional offline GPU backend, PNG export,
`WgpuSurfacePresenter`, `WgpuHeadlessBackend`, and the `gpu` bench profile),
build the repository packages first for the shader catalog exporter, then
configure with `-DNT_REALTIME_OFFLINE_GPU=ON`:

```sh
cmake -S native/realtime -B native/realtime/build-gpu -DNT_REALTIME_BUILD_SPIKES=OFF -DNT_REALTIME_OFFLINE_GPU=ON
cmake --build native/realtime/build-gpu --config Release
ctest --test-dir native/realtime/build-gpu -C Release --output-on-failure
```

The GPU fixtures require a software adapter. Linux can use lavapipe as described
in the [headless GPU setup](../../docs/dev-environment.md#webgpu-on-a-headless-machine).
The default core CI presets leave `NT_REALTIME_OFFLINE_GPU` off.

To include the standalone M0 spikes, keep `NT_REALTIME_BUILD_SPIKES=ON`
(default). Build the repository packages first for the in-process media decoder
used by `spike/sync/analyze.mjs`, and use a C++20 compiler, CMake and the
repository Node version:

```sh
cmake -S native/realtime -B native/realtime/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/realtime/build --config Release
ctest --test-dir native/realtime/build -C Release --output-on-failure
npm run test:affected:native
```

On macOS, pass `-DNT_REALTIME_OFFLINE_GPU=ON -DNT_REALTIME_BUILD_MACOS_SURFACE_SPIKE=ON`
(with `Qt6::Widgets` available) to also build `realtime-wp01-surface-spike` and
`realtime-wp04-sync-spike`. On Windows, use a Visual Studio generator and put
CMake and CTest on `PATH`. Run the
[AudioWorklet comparison](spike/audio-worklet/README.md) separately.

## Buffered audio

`realtime-audio-spike` runs a 128-frame oscillator, biquad and gain chain on a
render thread. miniaudio's callback copies the SPSC PCM ring into the device
buffer. The lead is the larger of two converted device periods and eight
quanta. The default device is miniaudio's null backend.

```sh
native/realtime/build/realtime-audio-spike --seconds 10 --profile swap --rate 44100 --device null --wav swap.wav
native/realtime/build/realtime-audio-spike --seconds 10 --profile stall --rate 48000 --device null
```

For Visual Studio builds, use `native/realtime/build/Release/realtime-audio-spike.exe`.
`--device default` plays through the default hardware device. Supported profiles
are `idle`, `busy`, `stall`, `gpu` and `swap`. `busy` spins worker threads across
cores (`--busy-threads`), `swap` publishes a plan each second, and `stall`
sleeps an independent worker for 500 ms every five seconds. Duration is limited
to `0.25..605` seconds so recording and timing storage can be allocated before
playback.

The session owns the ring, DSP state, plan arena and fixed recording buffers.
Joined workers hold the session alive. miniaudio borrows it until device teardown
has finished. The prepare thread publishes plan indices through an atomic mailbox
and receives retired indices through an SPSC queue. Bounded seqlock reads retain
the previous parameters if the writer stalls. DSP state stays on the audio thread
across swaps. Changed subgraphs receive a 256-sample sink correction that starts
at the previous output's extrapolated slope.

The JSON report includes every rendered quantum, timing percentiles, underruns,
buffer fill, applied parameter revision and stream frame. The allocation counter
checks C++ `new` on the render thread with a positive control; on macOS,
Darwin's `malloc_logger` hook (with a positive control) also audits C
allocations on the render thread. It does not audit backend callback allocations
on other platforms. Allocation counting runs only in the ordinary build.
Sanitized reports set `render_new_allocations` to `null` and require a separate
allocation audit. The reused counter's sanitizer hook accesses TLS during
Windows thread teardown, so sanitized builds omit that hook while keeping the
audio driver instrumented. Windows uses MMCSS and a high-resolution waitable
timer; macOS uses `THREAD_TIME_CONSTRAINT_POLICY` and CoreAudio
`os_workgroup_join`.

### Offline sample-rate conversion

`realtime-audio-conversion` measures miniaudio's linear converter for stereo
float PCM in 128-frame input quanta. It compares 44.1-to-48 kHz conversion
with matching-rate baselines. The timed region contains only the converter
call. Input generation, output validation and initialization are outside it.
There is no warmup exclusion. Output checks cover frame count, tone frequency,
signal energy and opposite-polarity stereo channels.

```sh
native/realtime/build/realtime-audio-conversion
```

For Visual Studio builds, use
`native/realtime/build/Release/realtime-audio-conversion.exe`.
The JSON reports mean, maximum and 99.9th-percentile call durations, output
frames and converter latency. The converter and fixed PCM arrays belong to
the main thread and are destroyed after measurement. No worker or device is
started. This microbenchmark does not measure the device callback, backend
conversion, realtime scheduling or loaded hardware; end-to-end 48 kHz macOS
conversion measurements are recorded in
[wp02-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp02-macos-arm64.json).

## Recording analysis

The [click/flash analyzer](spike/sync/README.md) decodes a supplied recording and
reports picture-minus-sound offsets. Its test creates and decodes a synthetic
recording with an intentional stream offset. No physical recording is included.

## Visual clock preparation

`spike/visual-clock/clock.h` implements the arithmetic of D7c on the render
thread. Its caller supplies the predicted presentation-time audio or monotonic
position, measured refresh period, elapsed period count and re-anchor events.
Tests exercise missed refreshes, drift, callback jitter, discontinuities,
display-period changes and invalid inputs. The correction fraction is an
explicit experimental input, not a measured tuning decision.

This value object is the standalone M0 arithmetic prototype; it owns its state
and has no buffers, threads or callbacks, and is not connected to a surface or
device. Production visual-clock integration lives in
[visual_clock.h](include/nodetool/realtime/visual_clock.h) and
[render_loop.h](include/nodetool/realtime/render_loop.h), backed by the WP01
macOS measurements in
[wp01-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp01-macos-arm64.json).

## Remaining M0 work

| Issue | Completed here | Still required |
|---|---|---|
| [WP01](https://github.com/nodetool-ai/nodetool/issues/7392) | Portable visual-clock prototype, macOS Qt+wgpu Metal `Fifo` surface spike (`realtime-wp01-surface-spike`), `SubmitGate` vs ungated vs second-device and pipeline measurements ([wp01-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp01-macos-arm64.json)) | Non-macOS surface/hardware evidence where required |
| [WP02](https://github.com/nodetool-ai/nodetool/issues/7393) | Buffered driver, Windows MMCSS and macOS `THREAD_TIME_CONSTRAINT_POLICY` + `os_workgroup_join`, all five 10-minute CoreAudio profiles at 0 underruns and 0 C++/C allocations, 48 kHz conversion and swap WAV analysis ([wp02-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp02-macos-arm64.json)) | Signed macOS policy check and Windows/Linux hardware runs |
| [WP03](https://github.com/nodetool-ai/nodetool/issues/7394) | Native/Wasm/Chrome byte-identical comparison across 512 quanta ([wp03-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp03-macos-arm64.json)) and WP24 browser `AudioWorklet` bridge ([audio.md](audio.md#browser-audioworklet-and-parity)) | Any live-device qualification beyond the offline and Chromium parity fixtures |
| [WP04](https://github.com/nodetool-ai/nodetool/issues/7395) | Timestamp-preserving recording analyzer, synthetic fixture, and combined WP01+WP02 macOS click/flash producer (`realtime-wp04-sync-spike`, [wp04-macos-sync-telemetry.json](../../docs/plans/graph-runner-realtime-bench/wp04-macos-sync-telemetry.json)) | Calibrated physical camera-and-microphone recording for D7h |

R1 (macOS), R2, R9 (unsigned macOS), R11, Q3, and Q8 are answered from the
macOS M0 measurements and WP10 browser comparison (see
[M1_STATUS.md](M1_STATUS.md#m0-hardware-spike-status)). WP04's physical
recording for D7h remains open before full M0 qualification. AddressSanitizer,
UndefinedBehaviorSanitizer and ThreadSanitizer qualification must be recorded
for supported toolchains; TSan is unavailable on MSVC.

Run Windows AddressSanitizer builds from a Visual Studio x64 developer command
prompt so `clang_rt.asan_dynamic-x86_64.dll` is on `PATH`:

```bat
cmake -S native/realtime -B native/realtime/build-asan -DCMAKE_CXX_FLAGS="/EHsc /fsanitize=address /Zi"
cmake --build native/realtime/build-asan --config RelWithDebInfo
ctest --test-dir native/realtime/build-asan -C RelWithDebInfo --output-on-failure
```
