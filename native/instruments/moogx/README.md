# MOOGX D — Circuit-Modeled Minimoog Model D Synthesizer

**MOOGX D** is a 100% pure-DSP, zero-sample, circuit-modeled **Minimoog Model D** synthesizer plugin built in modern C++20 and JUCE 8 (AU, VST3, and Standalone).

## Circuit & DSP Highlights

- **3 Discrete Analog VCOs (`src/dsp/MoogVco.h`)**:
  - Authentic 6 waveforms per oscillator: Triangle, Sharktooth (Tri-Saw on Osc 1 & 2) / Reverse Sawtooth (Osc 3), Sawtooth (Ramp), Square (50%), Wide Pulse (~30%), and Narrow Pulse (~15%).
  - Bandlimited via PolyBLEP & PolyBLAMP with subtle discrete transistor core shaping and per-oscillator **Analog Thermal Drift**.
  - Hardware 6-position **Range** rotary switches (`LO`, `32'`, `16'`, `8'`, `4'`, `2'`), continuous ±7 semitone **Frequency** detune on Osc 2 & 3, and **Osc 3 Control** toggle for free-running audio-rate FM or sub-audio LFO modulation.
  - True exponential RC **Glide (Portamento)**, spring-return **Pitch Bend**, and **Mod Wheel** (`MOD MIX` blending Osc 3 with Dedicated LFO or Noise routed to `OSC MOD` and/or `FILTER MOD`).
- **CP3-Style Discrete Transistor Mixer + Overload Feedback (`src/dsp/MoogMixer.h`)**:
  - Independent level knobs & rocker switches for Osc 1, Osc 2, Osc 3, White/Pink Noise (7-pole Paul Kellet pinking filter), and **Headphone-Out → External-Input Overload Feedback** (`OVERLOAD`) with live Overload indicator LED.
  - Asymmetric discrete transistor clipping that warms above 5 and saturates thickly above 7 while preserving sub-bass weight.
- **4× Oversampled Zero-Delay Feedback 24 dB/oct Transistor Ladder Filter (`src/dsp/MoogLadderFilter.h`)**:
  - Nonlinear 4-pole trapezoidal ZDF ladder solved per oversampled sub-step via closed-form 4×4 Sherman-Morrison Newton-Raphson iterations (`tanh` per differential stage) with 4th-order Butterworth anti-aliasing decimation.
  - Accurate cutoff frequency without resonance frequency-warping, smooth pure-sine self-oscillation at high **Emphasis**, dual **Keyboard Tracking** switches (`1/3`, `2/3`, combined `1:1`), switchable vintage bass compensation, and **Audio-Rate Filter FM** from Osc 3.
- **Dual Authentic Minimoog ADS Contour Generators (`src/dsp/MoogContour.h`)**:
  - Exponential RC Attack (~1 ms snappy minimum), Decay, and Sustain curves for Filter & Loudness Contours, plus authentic left-hand **DECAY** rocker switch (Release = Decay when ON, crisp ~6 ms gate-off when OFF).
- **Playability & Studio Companion FX (`src/synth/MoogSynth.h`, `src/dsp/MoogFx.h`)**:
  - Classic **Monophonic** mode (Low / Last / High note priority, Single/Multi retrigger, legato glide), plus **4-Voice Polyphonic** and **3-Voice Paraphonic** modes.
  - Built-in **A-440** tuning oscillator and discreet, bypassable **Warm Analog Stereo Tape Delay** & **Studio Plate Reverb** in the top utility strip.
- **18 Hand-Crafted Factory Presets (`src/synth/MoogPresets.h`)**:
  - Classic leads, P-Funk rubber basses, CP3 overload growls, 1:1 tracked self-oscillating flute, audio-rate Filter FM bells, Berlin sequences, and 4-voice poly pads.

## Building

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src
cmake --build build --target MoogX_AU MoogX_VST3 MoogX_Standalone moogx_tests moogx_ui_capture
```

If `-DJUCE_PATH` is omitted, CMake automatically fetches JUCE 8.0.7 via `FetchContent`.

## Verification & Demo Rendering

```bash
# Run automated DSP verification suite + render multi-preset 48 kHz 24-bit stereo demo WAV
./build/moogx_tests ./build/moogx_demo.wav

# Capture offscreen 2x HiDPI UI screenshot
./build/moogx_ui_capture ./build/moogx_ui.png
```
