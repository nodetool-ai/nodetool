# JUNO-X 60 — Analog-Modeled Roland Juno-60 Synthesizer (JUCE)

**JUNO-X 60** is a pure-DSP, zero-sample Roland Juno-60 synthesizer simulator built with C++20 and JUCE (AU, VST3, and Standalone). Every stage of the iconic 1982 analog voice architecture is physically modeled from first principles.

## Authentic Circuit & DSP Modeling (Zero Samples)

- **DCO (`src/dsp/JunoDco.h`)**: Phase-locked digital clock driving an analog RC-curved charging-capacitor sawtooth ramp (PolyBLEP anti-aliased + finite discharge slew), comparator-derived phase-locked Pulse/PWM (`4.5%–50%` hardware duty range, LFO / MAN / ENV modes), ÷2 flip-flop Sub-Oscillator (`f₀/2`), and warm transistor avalanche White Noise.
- **4-Position HPF (`src/dsp/JunoHpf.h`)**: Models the real Juno-60's iconic **Position 0 Bass Boost** (`~+4.7 dB` around 95–115 Hz), Position 1 Flat, Position 2 (`~225 Hz` 6 dB/oct), and Position 3 (`~720 Hz` 6 dB/oct) with click-free mode crossfading.
- **Roland IR3109 24 dB/oct Quad-OTA VCF (`src/dsp/JunoVcf.h`)**: 2× oversampled Zero-Delay Feedback (ZDF) nonlinear 4-pole OTA-C ladder solved via Newton-Raphson iteration, with differential-pair `tanh` saturation, feedback-path resonance limiting, exact 1V/oct keyboard tracking, and pure sine self-oscillation even with all DCO sources muted.
- **Roland IR3R01 Exponential RC ADSR + BA662 VCA (`src/dsp/JunoEnv.h`, `src/synth/JunoVoice.h`)**: Exponential capacitor-charging attack with overshoot punch (`1.2 ms–3.0 s`), asymptotic RC decay/release (`2 ms–12 s`), ENV/GATE VCA modes, and warm asymmetric OTA soft clipping.
- **Panasonic MN3009 Dual-BBD Stereo Chorus (`src/dsp/JunoChorus.h`)**: Authentic **OFF / I / II / I+II** stereo chorus using 180° anti-phase dual Bucket Brigade delay lines, pre-/de-emphasis, multi-pole anti-aliasing & reconstruction filters, cubic Hermite interpolation, and controllable vintage BBD noise floor.
- **6-Voice Analog Polyphony + Unison + Hardware Arpeggiator (`src/synth/JunoSynth.h`, `src/synth/JunoArpeggiator.h`)**: Authentic 6-voice Roland circular allocation with per-voice analog component calibration spread (`AGE`), 6-voice detuned Unison mode, and UP / UP&DOWN / DOWN arpeggiator with 1–3 octave range, HOLD latch, and DAW tempo sync.
- **16 Hand-Crafted Factory Presets (`src/synth/JunoPresets.h`)**: Classic Juno-60 patches (`11`–`28`), from *Warm Juno Strings* and *1982 Poly Brass* to *Rotary Organ I+II* and *IR3109 Sine Flute*.

## Building

```bash
# Configure (fetches JUCE 8 automatically, or pass -DJUCE_PATH=/path/to/JUCE)
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release

# Build AU, VST3, Standalone, and verification suite
cmake --build build --target JunoX_AU JunoX_VST3 JunoX_Standalone junox_tests junox_ui_capture

# Run automated DSP verification tests & render showcase WAV
./build/junox_tests ./build/juno60_demo.wav
```

## Outputs

After building, binaries are placed in:
- **Standalone App**: `build/JunoX_artefacts/Release/Standalone/JUNO-X 60.app`
- **Audio Unit (AU)**: `build/JunoX_artefacts/Release/AU/JUNO-X 60.component`
- **VST3 Plugin**: `build/JunoX_artefacts/Release/VST3/JUNO-X 60.vst3`
