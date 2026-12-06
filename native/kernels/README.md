# Native kernel library

Pure C++20 buffer kernels with a C ABI for NodeTool's per-sample and per-pixel loops (decision D17 of the [realtime plan](../../docs/plans/graph-runner-realtime.md)). Node classes stay in TypeScript for types, properties, and validation, and call these functions for the inner loop.

[`include/nodetool/kernels.h`](include/nodetool/kernels.h) declares all 54 `NT_KERNEL_API` functions and their conventions. The library depends on the C++20 standard library only.

## Hosts and integration

The same sources build as a native static library and as a standalone WebAssembly module:

| Host | Build | Reached through |
|---|---|---|
| Graph runner | Static library `nodetool_kernels`, linked into `gr_kernel` | The `kernels` capability ([`src/host/kernels.cpp`](../graph-runner/src/host/kernels.cpp)) |
| Node server and browser | Standalone WebAssembly module, embedded as base64 | [`@nodetool-ai/kernels`](../../packages/kernels/README.md) |
| Native timeline | Static library `nodetool_kernels`, linked into `nodetool_timeline_audio` | Mixer filter and EQ inserts calling `nt_biquad_design_webaudio` ([`Effects.cpp`](../timeline-player/src/audio/effects/Effects.cpp)) |

## Targets and source layout

Top-level builds (`PROJECT_IS_TOP_LEVEL`) default to `Release` and define test and benchmark executables alongside the library:

| CMake target | Type | Purpose |
|---|---|---|
| `nodetool_kernels` | `STATIC` library | All 6 kernel translation units; exports `include/` publicly |
| `kernels_tests` | Test executable | Native unit, chunk-invariance, and hostile-double tests (`ctest`) |
| `kernels_bench` | Executable | Median runtime benchmark table (not registered with `ctest`) |

| Path | Role |
|---|---|
| [`include/nodetool/kernels.h`](include/nodetool/kernels.h) | Public `extern "C"` API, error codes, limits, and state-length constants |
| [`src/js_math.h`](src/js_math.h) | JS-parity rounding (`jsRound`), float32/uint8 clamping, and safe `double` casts |
| [`src/image.cpp`](src/image.cpp) | Histogram contrast, equalization, CLAHE, and rank filters |
| [`src/audio.cpp`](src/audio.cpp) | Signal utilities, batch and stateful audio effects, and windowed-sinc resampling |
| [`src/biquad.cpp`](src/biquad.cpp) | RBJ and Web Audio biquad coefficient design, Direct Form I filter, and VCF |
| [`src/pcm.cpp`](src/pcm.cpp) | Little-endian WAV PCM decoders (`U8`/`S16`/`S24`/`S32`/`F32`) and `PCM16` encoder |
| [`src/synth.cpp`](src/synth.cpp) | Oscillator, LFO, ADSR, gate pattern, VCA, and sample & hold |
| [`src/sampler.cpp`](src/sampler.cpp) | Polyphonic Catmull-Rom sample player with voice stealing and declick decay |
| [`scripts/build-wasm.mjs`](scripts/build-wasm.mjs) | Compiles `src/*.cpp` via Emscripten into `packages/kernels/src/generated/kernels-wasm.ts` |

## Kernel catalog

| Area | Functions | Source | Nodes / callers |
|---|---|---|---|
| Image enhance | `nt_image_auto_contrast`, `_equalize`, `_adaptive_contrast`, `_rank_filter` | `src/image.cpp` | `lib.image.enhance.*` |
| Signal utilities | `nt_signal_scale_offset`, `nt_signal_mix_add`, `nt_signal_extract_channel` | `src/audio.cpp` | Gain, Mixer, channel splits |
| PCM codecs | `nt_pcm_sample_bytes`, `nt_pcm_decode`, `nt_pcm16_encode` | `src/pcm.cpp` | WAV reader/writer ([`audio-wav.ts`](../../packages/audio-nodes/src/lib/audio-wav.ts)) |
| Batch audio effects | `nt_audio_bitcrush`, `_compress`, `_distortion`, `_limiter`, `_reverb`, `_noise_gate`, `_phaser`, `_delay_output_frames`, `_delay` | `src/audio.cpp` | `lib.audio.*` |
| Stateful audio | `nt_audio_<effect>_state_len`, `_init`, `_block` for `bitcrush`, `compress`, `limiter`, `noise_gate`, `phaser`, `reverb`, `delay` | `src/audio.cpp` | Clip effects and `nodetool.audio.realtime.Streaming*` |
| Resampling | `nt_resample_output_frames`, `nt_resample` | `src/audio.cpp` | Audio To Chunks |
| Biquad filters | `nt_biquad_design_rbj`, `nt_biquad_design_webaudio`, `nt_biquad_process`, `nt_vcf_process` | `src/biquad.cpp` | `lib.audio` filters, streaming filters, VCF, timeline EQ |
| Synthesis | `nt_osc_process`, `nt_lfo_process`, `nt_adsr_process`, `nt_gate_process`, `nt_vca_process`, `nt_sample_hold_process` | `src/synth.cpp` | `nodetool.audio.synth.*` |
| Sampler | `nt_sampler_state_len`, `nt_sampler_process` | `src/sampler.cpp` | `nodetool.audio.synth.Sampler` |

## Conventions, ownership, and threading

- **Buffer layouts**: Images are row-major straight-alpha RGBA8 (`width * height * 4` bytes); kernels process RGB and copy alpha unchanged. Audio is interleaved `float32` (`frames * channels` samples). PCM codecs use little-endian byte order for `NT_PCM_U8`, `NT_PCM_S16`, `NT_PCM_S24`, `NT_PCM_S32`, and `NT_PCM_F32`.
- **Return codes and bounds**: Functions returning `int` return `NT_OK` (`0`) or `NT_ERR_ARGS` (`-1`), writing nothing on error (except `nt_sampler_process`, which returns the count of active voices and decays `>= 0` or `NT_ERR_ARGS`). Sample rates must be in `(0, NT_MAX_SAMPLE_RATE]` (`1536000` Hz). Other hard limits: `NT_IMAGE_MAX_GRID` (`256`), `NT_AUDIO_MAX_DELAY_SECONDS` (`60`), `NT_AUDIO_MAX_STREAM_DELAY_SECONDS` (`2`), `NT_SAMPLER_MAX_VOICES` (`32`), `NT_SAMPLER_MAX_CHANNELS` (`64`), and rank filter `size` clamped to `1..25`.
- **Aliasing**: Source and destination buffers must not overlap except for `nt_signal_scale_offset`, `nt_audio_distortion`, and `nt_biquad_process`, which allow `in == out`.
- **Caller-owned state**: Streaming kernels store state in a caller-owned `double` array. Fixed-size states (`NT_BIQUAD_STATE_LEN * channels`, `NT_OSC_STATE_LEN`, `NT_LFO_STATE_LEN`, `NT_ADSR_STATE_LEN`, `NT_SAMPLE_HOLD_STATE_LEN`) and sampler state (`nt_sampler_state_len(voices, channels)`) start zero-filled. Stateful audio effects must be sized with `nt_audio_<effect>_state_len` and initialized with `nt_audio_<effect>_init` before the first `_block` call (for example, limiter gain starts at `1`, and delay time is structural so changing it requires a new state array).
- **Allocation discipline**: No function retains a caller pointer, keeps global state, or allocates memory that outlives the call. All stateful `_block` kernels, `nt_audio_distortion`, biquad/VCF, synth, sampler, signal utilities, PCM codecs, and non-CLAHE image kernels do zero heap allocation. One-shot batch audio effects, `nt_resample`, and `nt_image_adaptive_contrast` allocate call-scoped scratch buffers that are freed before return.
- **Thread safety**: Every function is reentrant and thread-safe for distinct buffers and state arrays without external locking. Inside `graph-runner`, `__host.kernels.call` runs synchronously on the worker thread, validates every buffer length and integer range against its C type, and copies guest typed arrays in and out.

## Usage

Link against `nodetool_kernels` in CMake and include `"nodetool/kernels.h"`:

```cpp
#include "nodetool/kernels.h"
#include <vector>

// 1. Streaming Web Audio biquad filter (in-place allowed)
double coeffs[NT_BIQUAD_COEFFS_LEN];
if (nt_biquad_design_webaudio(NT_BIQUAD_LOWPASS, 48000.0, 1000.0, 0.0, 0.0, coeffs) == NT_OK) {
  double state[NT_BIQUAD_STATE_LEN * 2] = {};
  nt_biquad_process(coeffs, state, pcm, pcm, frames, 2);
}

// 2. Stateful streaming audio effect (allocates nothing in _block)
const size_t len = nt_audio_limiter_state_len(2, 48000.0, 0.0);
std::vector<double> limiterState(len);
if (nt_audio_limiter_init(limiterState.data(), 2, 48000.0, 0.0) == NT_OK) {
  nt_audio_limiter_block(limiterState.data(), in, out, frames, 2, 48000.0, -1.0, 50.0, 0);
}
```

## Output parity and safety

Each kernel produces the exact samples or bytes of the TypeScript loop it replaced:

- **Strict floating-point flags (Rule N6)**: CMake and `build-wasm.mjs` compile with `-ffp-contract=off -fno-fast-math` (MSVC `/fp:precise`) so native and WebAssembly builds evaluate operations in the same order without fused multiply-add contraction.
- **JS rounding and narrowing**: [`src/js_math.h`](src/js_math.h) provides `jsRound` (ECMAScript `Math.round`, halves toward `+infinity`, unlike `std::round`), explicit `float32` stores (`f32`) matching `Float32Array` writes, and clamped `uint8_t` conversion (`u8`).
- **Web Audio and `DataView` parity**: `nt_biquad_design_webaudio` matches Web Audio `BiquadFilterNode` (`OfflineAudioContext` of `node-web-audio-api`). `nt_pcm_decode` with `NT_PCM_F32` quiets signaling NaNs to match `DataView.getFloat32`.
- **Parity test suite**: [`packages/kernels/tests/parity.test.ts`](../../packages/kernels/tests/parity.test.ts) compares the WebAssembly build against copies of the replaced TypeScript loops.
- **Hostile `double` safety**: Any `double` argument or state element (`NaN`, infinities, or out-of-range values) yields defined results with no undefined casts (`toUint32`, `saturatingFrames`). `testHostileDoubles`, `testStreamingHostileDoubles`, and `testSamplerHostileDoubles` in [`tests/kernels_tests.cpp`](tests/kernels_tests.cpp) enforce this under UBSan.

## Build, test, and benchmark

Build and run the native test suite:

```bash
cmake -S native/kernels -B native/kernels/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/kernels/build -j
ctest --test-dir native/kernels/build --output-on-failure
```

Configure sanitizer builds by passing `-DCMAKE_CXX_FLAGS`:

```bash
# AddressSanitizer + UndefinedBehaviorSanitizer
cmake -S native/kernels -B native/kernels/build-asan -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined"
cmake --build native/kernels/build-asan -j && ctest --test-dir native/kernels/build-asan --output-on-failure

# ThreadSanitizer
cmake -S native/kernels -B native/kernels/build-tsan -DCMAKE_CXX_FLAGS="-fsanitize=thread"
cmake --build native/kernels/build-tsan -j && ctest --test-dir native/kernels/build-tsan --output-on-failure
```

Run the native benchmark (mirrors [`packages/kernels/bench/kernels.bench.ts`](../../packages/kernels/bench/kernels.bench.ts)):

```bash
cmake --build native/kernels/build --target kernels_bench -j
./native/kernels/build/kernels_bench
```

Rebuild the WebAssembly module after changing any file in `src/` or `include/` (requires Emscripten `em++`/`emcc` on `PATH`) and commit the generated file:

```bash
node native/kernels/scripts/build-wasm.mjs          # writes packages/kernels/src/generated/kernels-wasm.ts
node native/kernels/scripts/build-wasm.mjs --check  # fails if stale (skips if emcc version differs)
```

Run the TypeScript parity and biquad tests against the WebAssembly build:

```bash
npm run test --workspace=packages/kernels
```

## Adding a kernel

Adding a new kernel requires updates in four steps:

1. Declare the `NT_KERNEL_API` function in [`include/nodetool/kernels.h`](include/nodetool/kernels.h), implement it in `src/`, and add native tests (including hostile-double coverage) in [`tests/kernels_tests.cpp`](tests/kernels_tests.cpp).
2. Add a bounds-checking adapter in the graph runner's [`kernels` capability](../graph-runner/src/host/kernels.cpp).
3. Add the typed wrapper method in [`packages/kernels/src/index.ts`](../../packages/kernels/src/index.ts).
4. Run `node native/kernels/scripts/build-wasm.mjs` and commit [`packages/kernels/src/generated/kernels-wasm.ts`](../../packages/kernels/src/generated/kernels-wasm.ts).

## Related

- [`@nodetool-ai/kernels`](../../packages/kernels/README.md) — TypeScript API and WebAssembly loader
- [`native/graph-runner`](../graph-runner/README.md) — native host capability binding (`__host.kernels.call`)
- [`native/timeline-player`](../timeline-player/README.md) — native audio mixer consumer of `nt_biquad_design_webaudio`
- [Graph runner realtime plan](../../docs/plans/graph-runner-realtime.md) — architecture decision D17
