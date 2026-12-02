# PROPHET-X 5

A 100% pure-DSP, zero-sample, circuit-modeled **Sequential Circuits Prophet-5 (Rev 2 / Rev 3)** polyphonic analog synthesizer plugin built in C++20 and JUCE 8.

## Architecture & Analog Circuit Modeling

- **5-Voice True Analog Polyphony + 10-Voice Prophet-10 Mode**: Round-robin allocation with oldest-voice stealing, plus classic **Unison** mode with controllable detune & stereo spread and monophonic last-note priority.
- **VINTAGE Control**: Per-voice factory calibration tolerances across VCO A/B tuning, VCF cutoff/resonance, Filter & Amp ADSR timing, and slow thermal pitch drift.
- **Dual-Character 24 dB/oct 4-Pole ZDF OTA Filter (`REV 2` vs `REV 3`)**:
  - **REV 2 (`SSM2040`)**: Creamy internal stage saturation, subtle even-harmonic warmth, bass retention under high resonance, and liquid self-oscillation.
  - **REV 3 (`CEM3320`)**: Punchier, tighter, cleaner core with sharper resonant edge and crisp brass bite.
  - 4× oversampled Zero-Delay Feedback nonlinear ladder with `OFF` / `HALF` / `FULL` keyboard tracking.
- **Dual Anti-Aliased Analog VCOs**:
  - **OSC A**: Simultaneously selectable Sawtooth + Pulse with Pulse Width and **OSC B → OSC A Hard Sync** (fractional-subsample PolyBLEP discontinuity correction).
  - **OSC B**: Simultaneously selectable Sawtooth + Triangle (PolyBLAMP) + Pulse, Coarse + Fine tune, `LO FREQ` sub-audio mode, and `KBD` tracking toggle.
- **Iconic Prophet-5 POLY-MOD & WHEEL-MOD**:
  - Per-voice bipolar `FILT ENV` and audio-rate `OSC B` routed to `FREQ A`, `PW A`, and `FILTER`.
  - Global LFO (`SAW` / `TRI` / `SQR`) + White Noise blended via `SRC MIX`, scaled by Mod Wheel (`CC1`) + `INIT AMT`, routed to `FREQ A`, `FREQ B`, `PW A`, `PW B`, and `FILTER`.
- **Dual CEM3310-Style Exponential ADSR Envelopes** with optional velocity sensitivity.
- **Companion Vintage Studio FX Strip**: Bypassable Stereo BBD Chorus, Warm Analog Tape Delay, and Vintage Plate Reverb.
- **16 Hand-Crafted Factory Presets** covering classic 1978 poly brass, hard-sync leads, audio-rate Poly-Mod FM bells, Rev 2 strings, unison bass, and vintage pads.

## Building

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src
cmake --build build --target ProphetX_AU ProphetX_VST3 ProphetX_Standalone prophetx_tests prophetx_ui_capture
```

If `-DJUCE_PATH` is omitted, CMake automatically fetches JUCE 8.0.7 via `FetchContent`.

## Verification & Demo Rendering

```bash
# Run automated DSP verification suite and render multi-preset demo WAV
./build/prophetx_tests ./build/prophetx_demo.wav

# Capture 2x HiDPI offscreen UI screenshot
./build/prophetx_ui_capture ./build/prophetx_ui.png
```
