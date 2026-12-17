# native/instruments

Static JUCE 8 instrument libraries and DSP-free FableSynth device editors used by the native timeline. The package compiles 19 in-process `juce::AudioProcessor` synths (15 instrument suites plus 4 Physix orchestral variants) against one shared JUCE static library, and provides the `fui` editor views (`BL-1`, `WT-1`, `DR-1`) for the timeline's native MIDI instruments.

Dependency boundaries stay strictly Qt-free: `native/instruments` depends only on C++20 and JUCE `8.0.17-security` pinned in [`../cmake/Juce.cmake`](../cmake/Juce.cmake). [`../juce-bridge`](../juce-bridge/README.md) links the 19 `nt_instrument_*` targets and `nt_instruments_juce` to host synths inside the timeline audio graph, and [`../timeline`](../timeline/README.md) links `nt_fablesynth_ui` into `timeline_qml` and `tst_fableeditor`.

## Targets & Dependencies

| Target | Kind | Dependencies | Purpose |
|---|---|---|---|
| `nt_instruments_juce` | `STATIC` | `juce::juce_audio_utils`, `juce::juce_dsp`, `juce::juce_gui_extra` (`PRIVATE`) | Compiles JUCE modules once; exports `${JUCE_MODULES_DIR}`, `include/`, and shared `JUCE_*` compile definitions (`PUBLIC`). |
| `nt_instrument_<name>` (15 targets) | `STATIC` | `nt_instruments_juce` (`PUBLIC`); `nt_instrument_physix` also links `PhysixAssets` (`PRIVATE`) | In-process synth processor, DSP, and editor for each top-level folder (`prophetx`, `rhodex`, `hammondx`, `grainy`, `dxxx`, `dreadx`, `junox`, `guitarx`, `choirx`, `moogx`, `bassx`, `drumx`, `impactx`, `physix`, `worldx`). |
| `nt_instrument_physix_<variant>` (4 targets) | `STATIC` | `nt_instruments_juce` (`PUBLIC`) | Physical-modeling orchestral variants from `physix/`: `strings`, `brass`, `percussion`, `plucked`. |
| `PhysixAssets` | Binary data (`juce_add_binary_data`) | JUCE binary data | Embeds `physix/ir/spruce_soundboard_fdtd.wav` and `physix/ir/piano_harp_sympathetic.wav` for `nt_instrument_physix`. |
| `nt_fablesynth_ui` | `STATIC` | `nt_instruments_juce` (`PUBLIC`) | JUCE UI components and editors (`fui::*`) for native timeline instruments (`bass`, `wavetable`, `drum`). No DSP. |
| `tst_instruments` | Console app (`juce_add_console_app`) | All 15 top-level `nt_instrument_*` targets (`PRIVATE`) | Headless audio rendering, parameter state round-trip, and peerless editor smoke tests. |

Two CMake options extend the target graph when enabled (both default to `OFF`):

- **`NT_INSTRUMENTS_PLUGIN_FORMATS`**: Defines the original `juce_add_plugin` wrapper targets (`ProphetX`, `Rhodex`, `HammondX`, `Strata`, `DXXX`, `DreadX`, `JunoX`, `GuitarX`, `ChoirX`, `MoogX`, `BassX`, `DRUMX`, `ImpactX`, `PhysixPiano`, `PhysixStrings`, `PhysixBrass`, `PhysixPercussion`, `PhysixPlucked`, `WorldX`) for `VST3`, `Standalone`, and `AU` on Apple. Each non-variant wrapper compiles `PluginEntry.cpp` to forward `createPluginFilter()` to `nt_create_<name>()`. Original upstream recipes are preserved beside each folder as `CMakeLists.original.cmake`.
- **`NT_INSTRUMENTS_HOST_TESTS`**: Adds `../vst-host` with `EXCLUDE_FROM_ALL`, `VSTHOST_BUILD_TEST_PLUGINS=OFF`, and `VSTHOST_TEST_FIXTURE_DIR=${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/build` so `vst_host_test` and `tst_vsthostprotocol` share the same JUCE checkout and reuse prebuilt fixture bundles.

## Instrument Libraries & Factories

[`Factories.h`](Factories.h) declares the 19 processor factories and `AudioProcessorValueTreeState` accessors. Each library renames `createPluginFilter` to `nt_create_<id>` at compile time so all 19 link into one binary without symbol collisions.

| Library target | Plugin name | Factory / APVTS accessor | Synthesis model |
|---|---|---|---|
| `nt_instrument_prophetx` | `PROPHET-X 5` | `nt_create_prophetx` / `nt_parameters_prophetx` | Circuit-modeled Prophet-5 analog polysynth |
| `nt_instrument_rhodex` | `RHODEX` | `nt_create_rhodex` / `nt_parameters_rhodex` | Physical-modeling Rhodes tine electric piano |
| `nt_instrument_hammondx` | `HammondX B-3` | `nt_create_hammondx` / `nt_parameters_hammondx` | Tonewheel organ, AO-28 preamp, Leslie 122, spring reverb |
| `nt_instrument_grainy` | `STRATA` | `nt_create_grainy` / `nt_parameters_grainy` | Granular synthesizer with factory sample bank |
| `nt_instrument_dxxx` | `DXXX` | `nt_create_dxxx` / `nt_parameters_dxxx` | 6-operator DX7-style FM synth with SysEx import |
| `nt_instrument_dreadx` | `DREADX` | `nt_create_dreadx` / `nt_parameters_dreadx` | Physical-modeling horror and tension sound-design synth |
| `nt_instrument_junox` | `JUNO-X 60` | `nt_create_junox` / `nt_parameters_junox` | Analog-modeled Roland Juno-60 polysynth |
| `nt_instrument_guitarx` | `GUITARX` | `nt_create_guitarx` / `nt_parameters_guitarx` | Physical-modeling electric guitar and amp/swell rig |
| `nt_instrument_choirx` | `CHOIRX` | `nt_create_choirx` / `nt_parameters_choirx` | Formant and acoustic-modeled choir and solo vocal synth |
| `nt_instrument_moogx` | `MOOGX D` | `nt_create_moogx` / `nt_parameters_moogx` | Circuit-modeled Minimoog Model D monosynth |
| `nt_instrument_bassx` | `BassX` | `nt_create_bassx` / `nt_parameters_bassx` | Physical-modeling electric bass, tube amp, and cabinet |
| `nt_instrument_drumx` | `DRUMX` | `nt_create_drumx` / `nt_parameters_drumx` | Multi-kit synthesized drum machine |
| `nt_instrument_impactx` | `IMPACTX` | `nt_create_impactx` / `nt_parameters_impactx` | Physical-modeling cinematic percussion and trailer impacts |
| `nt_instrument_physix` | `Physix Piano` | `nt_create_physix` / `nt_parameters_physix` | Physical-modeling piano with FDTD soundboard and harp IRs |
| `nt_instrument_physix_strings` | `Physix Strings` | `nt_create_physix_strings` / `nt_parameters_physix_strings` | Physical-modeling bowed strings |
| `nt_instrument_physix_brass` | `Physix Brass` | `nt_create_physix_brass` / `nt_parameters_physix_brass` | Physical-modeling brass |
| `nt_instrument_physix_percussion` | `Physix Percussion` | `nt_create_physix_percussion` / `nt_parameters_physix_percussion` | Physical-modeling pitched and unpitched percussion |
| `nt_instrument_physix_plucked` | `Physix Plucked` | `nt_create_physix_plucked` / `nt_parameters_physix_plucked` | Physical-modeling plucked strings |
| `nt_instrument_worldx` | `WORLDX` | `nt_create_worldx` / `nt_parameters_worldx` | Physical-modeling world instruments (oud, erhu, duduk, shakuhachi, cimbalom) |

## Shared Headers & `fablesynth-ui` API

### Shared headers (`include/`)

- **[`include/JuceHeader.h`](include/JuceHeader.h)**: Umbrella header including `juce_audio_utils`, `juce_dsp`, and `juce_gui_extra` for imported instrument translation units.
- **[`include/nt/FrozenConvolution.h`](include/nt/FrozenConvolution.h)**: `nt::FrozenConvolution`, a zero-latency stereo partitioned convolver (256-sample direct FIR head plus 512-point overlap-add FFT tail). Used by `nt_instrument_physix` under `NT_JUCE_IN_PROCESS=1` in place of `juce::dsp::Convolution` to avoid per-block engine-swap locks on the audio thread.

### FableSynth editors (`fablesynth-ui/`, namespace `fui`)

| Header | Public types & functions | Role |
|---|---|---|
| [`fablesynth-ui/Parameter.h`](fablesynth-ui/Parameter.h) | `Curve`, `Kind`, `Unit`, `ParamInfo`, `normToValue`, `valueToNorm`, `Parameter`, `Parameter::Listener`, `DeviceParameterBank` | Editor-side normalized (`0..1`) parameter model with curve conversion, snapping, gesture tracking, and document-load suppression (`DeviceParameterBank::load`). |
| [`fablesynth-ui/ParameterSource.h`](fablesynth-ui/ParameterSource.h) | `ParameterSource` | Copyable non-owning lookup handle into a `DeviceParameterBank`. |
| [`fablesynth-ui/Controls.h`](fablesynth-ui/Controls.h) | `BoundControl`, `Knob` (`Lg`/`Md`/`Sm`/`Xs`), `Stepper`, `PowerButton` | JUCE components bound to a `Parameter` ID; emit gestures on drag/click and repaint from `Parameter::Listener`. |
| [`fablesynth-ui/DeviceEditors.h`](fablesynth-ui/DeviceEditors.h) | `DevicePanel`, `DeviceEditor`, `BassEditor`, `WavetableEditor`, `DrumEditor`, `createDeviceEditor` | Fixed-size rack editors for native timeline devices: `BassEditor` (`BL-1`, 1180×470), `WavetableEditor` (`WT-1`, 1180×690), `DrumEditor` (`DR-1`, 1000×430, 4×4 pad grid + per-pad strip). |
| [`fablesynth-ui/Theme.h`](fablesynth-ui/Theme.h), [`Format.h`](fablesynth-ui/Format.h), [`LookAndFeel.h`](fablesynth-ui/LookAndFeel.h) | `col::*`, `Accent`, `drawPanel`, `drawDisplayBox`, `drawSpaced`, `formatParam`, `DarkLNF` | Machined-dark panel styling, unit-aware value formatting, and `LookAndFeel_V4` overrides. |

## Ownership, Threading & Lifecycle

- **Factory ownership**: Every `nt_create_*` function transfers heap ownership of a raw `juce::AudioProcessor*` to the caller. Adopt it in `std::unique_ptr<juce::AudioProcessor>` immediately per [`../AGENTS.md`](../AGENTS.md).
- **`NT_JUCE_IN_PROCESS=1` contract**: All 19 `nt_instrument_*` static libraries compile with `NT_JUCE_IN_PROCESS=1`. This disables plugin-only audio-thread locks and standalone hooks (on-screen `keyboardState` MIDI merging, built-in demo MIDI players, and patch/sample/telemetry spinlocks) and switches `nt_instrument_physix` to `nt::FrozenConvolution`.
- **`nt::FrozenConvolution` threading**: The control thread calls `loadImpulseResponse()` and `prepare()`. A single audio thread calls `process()` and `reset()`. The owner must retire rendering before destroying the convolver.
- **`fui::*` thread affinity and lifetime**: Every class in `fablesynth-ui/` is JUCE message-thread only. `DeviceParameterBank` owns its `Parameter` instances and must outlive every `ParameterSource`, `DeviceEditor`, and `BoundControl` referencing it. Destroy the editor before the bank. `DeviceParameterBank::load()` skips parameters with `inGesture() == true` and notifies controls to repaint without firing `onValue`.
- **Headless editor safety**: Creating an editor via `AudioProcessor::createEditorAndMakeActive()` must not attach a native window peer (`editor->getPeer() == nullptr`). On Linux and BSD without `DISPLAY`, `tst_instruments <name> --editor` exits with code `77` (CTest skip).

## Usage

### CMake integration

```cmake
if(NOT TARGET nt_instruments_juce)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../instruments
        ${CMAKE_CURRENT_BINARY_DIR}/instruments EXCLUDE_FROM_ALL)
endif()

# Audio host linking in-process synths (see native/juce-bridge/CMakeLists.txt):
target_link_libraries(my_audio_host
    PUBLIC nt_instruments_juce
    PRIVATE nt_instrument_prophetx nt_instrument_physix nt_instrument_physix_strings)

# UI host linking FableSynth device editors (see native/timeline/CMakeLists.txt):
target_link_libraries(my_ui_host PUBLIC nt_fablesynth_ui)
```

### Instantiating an instrument or FableSynth editor

```cpp
#include "../instruments/Factories.h"
#include "DeviceEditors.h"

std::unique_ptr<juce::AudioProcessor> proc(nt_create_prophetx());
auto& apvts = nt_parameters_prophetx(*proc);

fui::DeviceParameterBank bank(catalog);
bank.onValue = [&](fui::Parameter& p, bool inGesture) { /* preview or commit */ };
auto editor = fui::createDeviceEditor("bass", bank.source());
// Destroy editor before bank.
```

## Build & Test

Configure, build, and run all 30 headless instrument tests from the repository root (`FETCHCONTENT_SOURCE_DIR_JUCE` can point to a local `8.0.17-security` checkout for offline builds):

```sh
QT_QPA_PLATFORM=offscreen cmake -S native/instruments -B native/instruments/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/instruments/build --target tst_instruments -j4
QT_QPA_PLATFORM=offscreen ctest --test-dir native/instruments/build -R '^instrument_|^editor_' --output-on-failure
```

Test suites covering targets in this package:

- **`instrument_<name>` (15 tests in `tst_instruments`)**: Renders 1 second at 48 kHz / 512-sample blocks (MIDI note 36 for `drumx`, note 60 for others), verifies finite non-silent output, sets non-default values on every parameter, and checks `getStateInformation` / `setStateInformation` round-trip accuracy within `1e-5`.
- **`editor_<name>` (15 tests in `tst_instruments`)**: Instantiates each processor's editor with `ScopedJuceInitialiser_GUI` and verifies `editor->getPeer() == nullptr` (skips with exit code `77` on Linux/BSD when `DISPLAY` is unset).
- **Physix variants and bridge integration**: Verified by `tst_juceinstruments` (`juce_instrument_physix-*`) in [`../juce-bridge`](../juce-bridge/README.md).
- **`nt_fablesynth_ui` editors**: Verified by `tst_fableeditor` (`ctest -R '^fable_editor_'`) in [`../timeline`](../timeline/README.md).
- **Optional VST host tests**: Configure with `-DNT_INSTRUMENTS_HOST_TESTS=ON`, build `vst_host_test` and `tst_vsthostprotocol` with `-j4`, and run `ctest --test-dir native/instruments/build -R '^vst_host_test$|^vst_scanner_lifetime$'`.

## Related

- [`AGENTS.md`](AGENTS.md) — Instrument library build, headless test, and plugin-wrapper constraints
- [`../AGENTS.md`](../AGENTS.md) — Native C++ ownership, threading, and verification rules
- [`../cmake/README.md`](../cmake/README.md) — Shared `Juce.cmake` pin (`8.0.17-security`) and CMake helpers
- [`../juce-bridge/README.md`](../juce-bridge/README.md) — Timeline `BlockProcessor` adapter, SPSC parameter queue, and `JuceEditorWindows`
- [`../timeline/README.md`](../timeline/README.md) — Timeline host consuming `nt_fablesynth_ui` via `FableDeviceWindow` and `FableDevices`
- [`../vst-host/README.md`](../vst-host/README.md) — Out-of-process VST3/AU host sharing the JUCE checkout
- [`../../docs/DEVELOPMENT_STANDARDS.md`](../../docs/DEVELOPMENT_STANDARDS.md) — Repository engineering standards
