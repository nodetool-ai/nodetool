# WORLDX — Pure-DSP World & Ethnic Cinema Instrument Suite

**WORLDX** is a 100% pure-DSP, zero-sample, physically-modeled World & Ethnic Cinema Instrument Suite built in **C++20** and **JUCE 8** (`AU`, `VST3`, and `Standalone`). Designed for film scoring across Desert Sci-Fi (*Dune*), Historical Epics (*Gladiator*), Samurai/East Asian (*Shogun*), Spy Thrillers (*Sherlock Holmes*), and Folk/World Drama, every sound is synthesized in real time from acoustic waveguides, nonlinear exciters, and modal body resonators — with zero external audio samples.

---

## Pure-DSP Physical Models (6 Distinct Acoustic Engines)

1. **Duduk (`src/dsp/DudukVoice.h`)** — Armenian Apricot-Wood Double Reed
   - Closed-open cylindrical wooden bore waveguide (strong odd-harmonic hollow vocal spectrum) driven by a nonlinear cane double-reed pressure-flow reflection table.
   - Coupled to warm low-mid apricot-wood vocal formants (`340–1380 Hz`), expressive CC1/velocity breath dynamics, attack pitch scoop, and slow delayed Armenian vibrato.
2. **Shakuhachi (`src/dsp/ShakuhachiVoice.h`)** — Japanese Bamboo Flute
   - Open-open bamboo bore waveguide driven by a Bickley cubic air-jet deflection model.
   - Expressive **muraiki** breathy chiff and attack edge turbulence (`1.8–5.5 kHz`), breath-linked 2nd-harmonic overblow, bamboo wall modal resonances, and `meri`/`kari` pitch inflection.
3. **Erhu (`src/dsp/ErhuVoice.h`)** — Chinese Two-String Bowed Spike Fiddle
   - Two-segment stick-slip Helmholtz bowed string waveguide coupled to a resonant **python-skin hexagonal soundbox modal resonator** (`890–2280 Hz` singing nasal vocal formants), expressive portamento glide, and soulful vibrato.
4. **Oud (`src/dsp/OudVoice.h`)** — Middle Eastern Fretless Lute
   - Paired double-course plucked waveguide strings with staggered `risha` wooden plectrum sweep, subtle course detuning for lush acoustic shimmer, and a deep pear-shaped cedar/wood bowl cavity modal body.
5. **Koto & Sitar (`src/dsp/PluckedExoticVoice.h`)** — Dual Plucked Exotic Engine
   - **Koto**: Silk/nylon plucked waveguide with `oshide` tension attack inflection and hollow Paulownia wood body/bridge modes.
   - **Sitar**: Metallic plucked string interacting with a **parabolic curved bridge (`jawari` unilateral buzz collision nonlinearity)** coupled to a **6-string sympathetic `taraf` resonator bank** tuned to the active world scale.
6. **Cimbalom / Santoor (`src/dsp/CimbalomVoice.h`)** — Hammered Metallic Dulcimer
   - Triple-course hammered metallic strings with adjustable cotton-to-wooden-spoon mallet hardness, allpass string stiffness dispersion, and bright trapezoidal soundboard resonances.

---

## World Scales, Microtonal Maqam Tuning, Drone & Space

- **7 World Scales & Microtonal Quantizer (`src/dsp/WorldScales.h`)**:
  - `12-TET (Concert)`, `Hijaz (Phrygian Dom)`, `Bayati (Quarter-Tone Maqam)`, `Hirajoshi`, `In-Sen`, `Bhairav (Hindustani Raga)`, and `Dorian Desert`.
  - Playable 5-octave keyboard (`C2–C7`) highlights active scale degrees in burnished gold and microtonal quarter-tone degrees with terracotta `1/4` markers.
- **Physical Tanpura / Desert Drone (`TanpuraDrone`)**: 4 continuously re-plucked curved-bridge drone strings tuned to the active Root & Fifth (`Pa–Sa–Sa–Low Sa`) inside a warm gourd cavity resonator.
- **Temple / Canyon / Chamber Space (`src/dsp/WorldReverb.h`)**: 8-channel Walsh-Hadamard FDN reverb paired with a warm stereo ping-pong echo.
- **16 Film-Scoring Factory Presets (`src/synth/WorldPresets.h`)**: From *01 Desert Duduk Lament* and *02 Samurai Shakuhachi Wind* to *05 Sherlock Cimbalom Tension*, *07 Varanasi Sitar Jawari*, *11 Cairo Maqam Oud*, and *16 Nomad Ensemble Echo*.

---

## Building from Source

```bash
cmake -B build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/path/to/JUCE

cmake --build build --target WorldX_AU WorldX_VST3 WorldX_Standalone worldx_tests worldx_ui_capture
```

If `-DJUCE_PATH` is omitted, CMake automatically fetches JUCE 8.0.7 via `FetchContent`.

## Verification & Demo Rendering

```bash
# Run automated DSP verification suite & render 5-act cinema demo WAV
./build/worldx_tests ./build/worldx_demo.wav

# Capture 2x HiDPI offscreen UI screenshot
./build/worldx_ui_capture ./build/worldx_ui.png
```
