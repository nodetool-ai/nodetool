# RHODEX — Physical-Modeling Fender Rhodes Simulator (JUCE / C++20)

**RHODEX** is a 100% sample-free, real-time physical-modeling Rhodes electric piano synthesizer built with JUCE 8 and C++20. Instead of static samples or FM approximations, it models the electromechanical physics of a real Rhodes tine piano from the neoprene hammer impact to the nonlinear magnetic pickup, Suitcase/Dyno preamp, 12AX7/6L6 tube stage, speaker cabinets, and vintage optical effects.

## Physical Modeling & DSP Architecture

1. **Hertzian Neoprene Hammer Impact** (`Source/DSP/RhodesVoice.h`)
   - Velocity- and register-dependent nonlinear rubber contact pulse (`0.22–4.4 ms` body pulse + crisp flexural tine impact edge) with sample-rate-independent area normalization.
   - Mechanical keybed thump, hammer-on-tine click, and energy-responsive green felt damper release noise.
2. **Asymmetric Tuning-Fork Modal Resonator (5 Coupled Modes × 32 Voices)** (`Source/DSP/RhodesVoice.h`, `Source/DSP/RhodesSynth.h`)
   - Primary fundamental (`f1`) + detuned coupled tonebar companion (`f1 + Δf`) for authentic two-stage Rhodes decay and organic slow beating.
   - Cantilever 2nd bending mode (**Rhodes Bell**, `~5.9–6.4× f1`) and 3rd bending mode (**Glassy Chime**, `~15.1–16.7× f1`) with smooth Nyquist fade.
   - Tonebar woody transverse overtone (`~2.8–3.0× f1`), dynamic large-amplitude attack pitch bloom, gentle Railsback stretch tuning, deterministic per-key vintage variance, and open-harp sympathetic body resonance.
3. **4× Oversampled Nonlinear Magnetic Pickup (Faraday's Law)** (`Source/DSP/RhodesVoice.h`, `Source/DSP/DspUtils.h`)
   - Models the steel tine tip vibrating vertically across a fixed Alnico pole piece: $\Phi(y) = \frac{1}{d^2 + (y + y_0)^2}$, $V(t) = -\frac{d\Phi}{dt}$.
   - **Voicing** adjusts vertical offset $y_0$ (from growling asymmetric funk bark near pole center to pure inflection fundamental to glassy singing overtone).
   - **Bark** adjusts pickup gap $d$ (lowering bark threshold for velocity-responsive 2nd–5th harmonics and authentic bell-fundamental intermodulation that naturally melts into a pure singing fundamental during sustain).
   - Polyphase IIR halfband 4× oversampling keeps high-frequency aliasing below `-85 dB`.
4. **Preamp EQ, 4× Oversampled Tube Amp & Speaker Cabinets** (`Source/DSP/PreampAndCab.h`)
   - Suitcase Baxandall bass/treble shelving + dual-character Mid / Dyno-My-Piano scoop.
   - Asymmetric 12AX7 triode + 6L6 push-pull tube saturation with dynamic B+ power-supply sag that glues polyphonic jazz voicings together.
   - 4 Cabinet voicings: `Suitcase 4x12`, `Twin 2x12`, `Warm Studio`, `Direct DI`.
5. **Vintage Electromechanical Effects Rack** (`Source/DSP/VintageEffects.h`)
   - **Suitcase Opto-LDR Stereo Vibrato**: Incandescent lamp + asymmetric CdS photoresistor attack/decay lag for genuine stereo auto-pan.
   - **6-Stage Analog Optical Phaser**: Quadrature stereo Small Stone / Phase 90 sweep with soft-saturated feedback.
   - **BBD Tri-Stereo Chorus**: 3-phase Hermite-interpolated bucket-brigade chorus with warm lowpass filtering.
   - **Vintage Spring / Studio Plate FDN Reverb**: 4-channel Hadamard feedback delay network with input allpass diffusion and low/high damping.

## Building

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
```

*(If you already have a local JUCE 8 checkout, pass `-DRHODEX_JUCE_DIR=/path/to/JUCE` to skip fetching.)*

### Output Artifacts
- **Standalone App**: `build/Rhodex_artefacts/Release/Standalone/RHODEX.app`
- **Audio Unit (AU)**: `build/Rhodex_artefacts/Release/AU/RHODEX.component`
- **VST3**: `build/Rhodex_artefacts/Release/VST3/RHODEX.vst3`
- **Offline DSP Renderer**: `build/rhodex_render`

## Offline Acoustic Verification

```bash
./build/rhodex_render renders
python3 Tools/analyze_rhodes.py renders
```
