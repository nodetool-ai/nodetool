# DREADX

**DREADX** is a 100% pure-DSP, zero-sample, physically-modeled **Horror & Psychological Tension Sound-Design Synthesizer** built in C++20 and JUCE 8 (`AU`, `VST3`, `Standalone`).

Inspired by the **Apprehension Engine**, **Waterphone**, **Bowed Metal & Spring Tanks**, **Hurdy-Gurdy Drones**, and **Shepard-Risset Tension Risers**, DREADX is engineered for scoring horror, psychological thrillers, and dark sci-fi (*A24*, *Arrival*, *Joker*, *Sicario*, *Chernobyl*).

---

## Pure-DSP Hybrid Physical-Tension Architecture

All sound is generated in real time from mathematical physical models — **zero samples, zero wavetables**:

1. **Layer A — Physical Bowed Metal / Waterphone / Ruler-Spring Exciter** (`src/dsp/BowedMetalEngine.h`)
   - **Waterphone**: Coupled-form Euler-Bernoulli cantilever beam modes (`1.00, 6.27, 17.55, 34.39` + adjacent sympathetic rods & bronze bowl) driven by a nonlinear Friedlander stick-slip bow exciter and pitch-warped simultaneously by a chaotic **sloshing water cavity**.
   - **Bowed Cymbal / Sheet Metal**: 10-mode dense inharmonic circular plate driven by stick-slip friction with **Föppl-von Kármán cubic shimmer coupling** transferring low-mode energy into piercing high-frequency metallic screech.
   - **Apprehension Rulers & Spring Tank**: Bowed/plucked stiff steel ruler modes coupled into a dual **8-stage dispersive allpass acoustic spring tank** for metallic twangs, chirps, and haunting reverberant groans.
2. **Layer B — Hurdy-Gurdy / Sub-Harmonic Dread Drone & Infinite Shepard Riser** (`src/dsp/DreadDroneEngine.h`)
   - **Hurdy-Gurdy / Cello Drone**: Rosined wooden crank wheel friction exciter with buzzing *trompette* bridge chatter, detuned cello/drone strings, body formants, beating tritone/minor-second partials (`DISSONANCE`), and visceral `24–65 Hz` pulsing **infrasonic sub rumble**.
   - **Infinite Shepard-Risset Tension Riser**: 8 octave-spaced Gaussian/raised-cosine windowed tones gliding seamlessly upward with zero wrap-around clicks, plus dissonant twin cluster voicing.
3. **Layer C — Microtonal Cluster & Atmospheric Horror Texture** (`src/dsp/HorrorTexture.h`)
   - Four zero-sample noise/resonance textures (`WIND`, `GEIGER`, `SCRAPE`, `STATIC`) sculpted by chaotically drifting high-Q stereo formant filters and eerie microtonal cluster ghosts.
4. **Master `DREAD` Macro + Warped Acoustic Effects** (`src/dsp/DreadEffects.h`)
   - **Giant Centerpiece `DREAD` Chaos Orb** (linked to MIDI CC1 Mod Wheel): Simultaneously escalates bow pressure/screech, dissonance detuning, tape corruption, infrasonic sub rumble, harmonic harshness, and abyssal feedback space.
   - **Corrupted Analog Tape Warper**: Chaotic wow/flutter, stochastic oxide dropout stutter, asymmetric dark oxide saturation, and head-wear rolloff.
   - **Pitch-Shifted Abyssal Cavern**: 8×8 orthogonal Householder FDN reverb with dual-head Hann-windowed **downward-detuned dark pitch-shift feedback** (`-1 st`, `-6 st`, `-12 st`) and infinite **Freeze** mode.

---

## 16 Film-Scoring Factory Presets

| # | Preset | Character |
|---|---|---|
| 01 | **Waterphone Nightmare** | Sloshing stainless-steel cantilever rods & eerie horror glissando |
| 02 | **Apprehension Engine Bow** | Bowed spring-steel rulers, dispersive spring tank & dark cello |
| 03 | **Chernobyl Geiger Drone** | Poisson radioactive Geiger crackle & seismic sub-harmonic reactor hum |
| 04 | **Infinite Shepard Riser** | Continuous 8-octave psychoacoustic thriller suspense climb |
| 05 | **Bowed Cymbal Screech** | 10-mode sheet-metal plate with Föppl-von Kármán cubic shimmer |
| 06 | **Sub-Bass Corridor Dread** | Subterranean pulsing infrasonic rumble & hollow corridor wind |
| 07 | **Rusted Spring Tank Groan** | Dispersive metallic spring chirp & haunting mechanical resonance |
| 08 | **Hurdy-Gurdy Folk Horror** | Rosined wheel drone strings with buzzing *trompette* bridge |
| 09 | **Tritone Abyss Swell** | Suffocating tritone cluster sinking into a `-12 st` cavern |
| 10 | **Haunted Tape Warble** | Heavy analog oxide wow/flutter, tape dropouts & radio static |
| 11 | **Joker Cello Detune** | Bleak solo cello drone weeping with slow microtonal sag |
| 12 | **Alien Monolith Hum** | Colossal bronze plate & sub-harmonic monolith cavern resonance |
| 13 | **Metallic Jump-Scare Stinger** | Razor-fast attack bowed sheet-metal & dissonance strike |
| 14 | **Frozen Abyssal Cavern** | Infinite spectral FDN Freeze with ghostly waterphone overtones |
| 15 | **Psychological Heartbeat Pulse** | Pulsing infrasonic beating sub & tense spring tick |
| 16 | **Dark Descent Cluster** | Dissonant Shepard riser & dense microtonal cluster abyss |

---

## Building

Requires CMake 3.22+, Ninja (or Make/Xcode), and a C++20 compiler. JUCE 8.0.7 is fetched automatically via `FetchContent`, or pass `-DJUCE_PATH=...` for a local JUCE checkout:

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src

cmake --build build --target DreadX_AU DreadX_VST3 DreadX_Standalone dreadx_tests dreadx_ui_capture
```

## Verification & Demo Rendering

Run the automated pure-DSP verification suite and render a multi-scene 48 kHz stereo horror scoring demo (`build/dreadx_demo.wav`):

```bash
./build/dreadx_tests ./build/dreadx_demo.wav
```

Render an offscreen HiDPI UI screenshot (`build/dreadx_ui.png`):

```bash
./build/dreadx_ui_capture ./build/dreadx_ui.png
```
