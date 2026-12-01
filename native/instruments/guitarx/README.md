# GUITARX — Pure-DSP Electric Guitar & Amp/Swell Rig

**GUITARX** is a 100% pure-DSP, zero-sample, physically-modeled **Electric Guitar & Amp/Swell Rig** synthesizer plugin (AU, VST3, Standalone) written in C++20 and JUCE 8, designed for cinematic film scoring — from Spaghetti Western twang and Surf spring drip to Post-Rock shimmer swells, Noir jazz archtop, and British Plexi rock.

## Architecture (Zero Samples, Zero Static IRs)

- **6-String Ergonomic Fretboard & Dual-Polarization Waveguide** (`src/dsp/GuitarString.h`, `src/synth/GuitarEngine.h`)
  - Standard 6-string tuning (`E2`, `A2`, `D3`, `G3`, `B3`, `E4`) with hand-position-aware polyphonic fretboard allocation, mono-per-string re-articulation, automatic chord strum micro-delay (`STRUM MS`), legato hammer-on/pull-off/slide glide, pitch bend (±2 semitones), mod-wheel vibrato, sustain pedal (CC64), and sympathetic bridge coupling.
  - Bidirectional vertical + horizontal string waveguides with 3rd-order Lagrange fractional delay, exact analytical phase-delay compensation for concert-accurate tuning across all 24 frets, cascaded allpass steel-string stiffness dispersion, velocity-sensitive fret buzz, and variable palm-mute bridge damping.
- **Multi-Articulation Exciter & Harmonic Feedback** (`src/dsp/GuitarExciter.h`)
  - **Pick**, **Fingerstyle**, **Palm Mute**, and **Volume Swell / E-Bow** (eliminating pick transients for smooth violin-like post-rock cinema swells), plus continuous acoustic speaker-to-string **Harmonic Feedback**.
- **Electric Guitar Pickup & Body Voicing Model** (`src/dsp/PickupModel.h`)
  - 5 Guitar Architectures: *S-Style Single-Coil (Strat)*, *T-Style Twang (Tele)*, *LP Humbucker*, *Jazz Archtop Hollowbody*, and *Baritone Western*.
  - 5-Way Pickup Selector (`Neck`, `Neck+Mid`, `Mid`, `Bridge+Mid`, `Bridge`) using physical spatial comb-filtering along the fretted speaking length, dual-coil aperture width, nonlinear magnetic flux reluctance, passive RLC pickup resonance, and interactive tone pot loading.
- **4× Oversampled Tube Amp & Parametric Speaker Cabinet** (`src/dsp/AmpAndCab.h`)
  - Polyphase halfband 4× oversampled tube modeling with 4 iconic amps (*Twin Clean*, *AC Chime*, *Plexi Crunch*, *High-Gain Lead*), dynamic B+ power-supply sag, interactive passive 3-band tone stack (`BASS`, `MID`, `TREBLE`) + `PRESENCE`, and 4 parametric IIR speaker cabinets (*2x12 Open*, *1x12 Tweed*, *4x12 Closed*, *Direct DI*).
- **Cinematic Guitar Pedalboard** (`src/dsp/GuitarPedals.h`)
  - Optical/Bias **Tremolo**, Stereo BBD **Chorus**, Analog **Tape Delay** (ping-pong, dark tape saturation, wow & flutter), and Dual-Mode **Spring / Shimmer Reverb** (dispersive 3-spring surf drip tank vs 8-line Hadamard FDN +1-octave ambient shimmer hall).
- **16 Film-Scoring Factory Presets** (`src/synth/GuitarPresets.h`)
  - Spanning Spaghetti Western, Post-Rock Swell, Noir Jazz Archtop, Indie Strat, Surf Drip, Baritone Desert Tremolo, Blues, Plexi Rock, E-Bow Pad, Thriller Palm Mute, Shoegaze, and Action Power Chords.

## Building

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src
cmake --build build --target GuitarX_AU GuitarX_VST3 GuitarX_Standalone guitarx_tests guitarx_ui_capture
```

If `-DJUCE_PATH` is omitted, CMake automatically fetches JUCE `8.0.7` via `FetchContent`.

## Verification & Demo Rendering

```bash
# Run DSP test suite & render multi-preset cinematic demo WAV
./build/guitarx_tests ./build/guitarx_demo.wav

# Render 2x HiDPI UI verification screenshot
./build/guitarx_ui_capture ./build/guitarx_ui.png
```
