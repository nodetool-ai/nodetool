# Instrument libraries

Follow [native rules](../AGENTS.md) and [development standards](../../docs/DEVELOPMENT_STANDARDS.md).

Each named folder contains imported processor, editor, DSP and resource files.
`CMakeLists.original.cmake` preserves the source build recipe. The active
`CMakeLists.txt` builds `nt_instrument_<name>` without a plugin wrapper.
[Factories.h](Factories.h) exposes the JUCE processor factories. Adopt the
returned processor in `std::unique_ptr` immediately. Physix provides Piano plus Strings, Brass, Percussion and Plucked static
libraries. Static libraries define `NT_JUCE_IN_PROCESS` to omit editor keyboard
merging and telemetry locks. The [JUCE bridge](../juce-bridge/README.md) owns
their in-process timeline integration.

`fablesynth-ui/` builds `nt_fablesynth_ui`: the FableSynth BL-1, WT-1 and
DR-1 editors cut to the parameters of the native timeline instruments. It
has no DSP. Its controls bind through `fui::ParameterSource` to a
`fui::DeviceParameterBank`. The timeline fills the bank from
`FableDevices.cpp` and checks it with `ctest -R '^fable_editor_'`.

[Shared JUCE setup](../cmake/Juce.cmake) pins `8.0.17-security` for instruments
and the VST host. Offline builds use `FETCHCONTENT_SOURCE_DIR_JUCE` pointing
at that revision. Do not edit the external checkout.

Configure and run from the repository root:

```sh
QT_QPA_PLATFORM=offscreen cmake -S native/instruments -B native/instruments/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/instruments/build --target tst_instruments -j4
QT_QPA_PLATFORM=offscreen ctest --test-dir native/instruments/build -R '^instrument_|^editor_' --output-on-failure
```

Use the session's required build lock wrapper for configure, build and test
commands. Do not build plugin bundles or open windows during headless checks.
`tst_instruments` checks audio and non-default parameter state per processor.
Editor checks create components without attaching native window peers.
Linux and BSD skip editor checks without a display server.
Enable `NT_INSTRUMENTS_HOST_TESTS` to add `vst_host_test` and
`tst_vsthostprotocol` targets. Build them with `-j4` and run ctest with
`-R '^vst_host_test$|^vst_scanner_lifetime$'`. Host tests reuse existing fixture
bundles from `VSTHOST_TEST_FIXTURE_DIR`.
Tests that open editors need a separate interactive run.

`NT_INSTRUMENTS_PLUGIN_FORMATS` defaults to `OFF`. Enabling it defines the
original VST3, AU on Apple, and Standalone targets. It does not authorize
building bundles, signing, or accessing the Keychain.
