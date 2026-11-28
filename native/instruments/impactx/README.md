# IMPACTX — Pure-DSP Cinematic Percussion, Taiko, Impacts & Trailer FX Synthesizer

**IMPACTX** is a 100% pure-DSP, zero-sample, physically-modeled cinematic percussion and trailer FX synthesizer plugin written in **C++20** and **JUCE 8** (`AU`, `VST3`, `Standalone`). Built for Action, Sci-Fi, Thriller, Horror, and Trailer film scoring (including automated MIDI scoring agents).

## Architecture Overview

### 12-Pad Velocity-Sensitive Cinematic Engine (`C2`–`B2` + Chromatic `C3`–`C6`)

| Row | MIDI | Pad | Physical DSP Engine |
| :--- | :---: | :--- | :--- |
| **Row 1: War Drums** | `C2` (36) | **O-DAIKO** | Sub War Drum — Coupled nonlinear Bessel-mode circular membrane (`1.00, 1.59, 2.14, 2.30, 2.65, 2.92`), tension pitch-drop, barrel shell cavity, leather beater |
| | `C#2` (37) | **TAIKO ENS** | Multi-Drummer Ensemble — 2–6 staggered drummers with `0–18 ms` micro-flam spread, pitch/velocity variance, and wide scoring-stage panning |
| | `D2` (38) | **GRAN CASSA** | Surdo / Orchestral Bass Drum — Deep resonant membrane boom with warm Helmholtz shell |
| | `D#2` (39) | **TOMS / RIM** | War Toms / Frame Drum (`STD`) or Hardwood Bachi Rim & Stick Ensemble (`ALT`) |
| **Row 2: Metals** | `E2` (40) | **ANVIL SLAM** | 12-mode inharmonic steel resonator bank + heavy low-end impact thud |
| | `F2` (41) | **SCRAP PIPE** | Industrial Steel Pipe (`STD`) or Brake Drum Clang (`ALT`) |
| | `F#2` (42) | **GONG SWELL** | Tam-Tam / Chau Gong with nonlinear Föppl-von Kármán high-frequency shimmer cascade |
| | `G2` (43) | **BOWED METAL** | Horror bowed metal / waterphone stinger with continuous stick-slip friction excitation |
| **Row 3: Trailer FX** | `G#2` (44) | **SUB DROP** | Seismic 808 Sub Drop — Phase-accurate downward sub-sine (`80 Hz -> 26 Hz`) + odd-harmonic sub-saturation |
| | `A2` (45) | **BRAAAM** | Zimmer-Style Hybrid Braaam — 5-osc PolyBLEP brass stack, nonlinear formant growl filter, sub-octave lock, stereo bell bloom (playable chromatically on `C3–C6`!) |
| | `A#2` (46) | **RISER BOOM** | Exponential pitch-swept filtered turbulence (`1–4 s` or tempo-synced) + harmonic tension swarm + optional climax boom |
| | `B2` (47) | **WHOOSH HIT** | Dual-filter Doppler stereo panner with swirling sub/mid turbulence + optional center pass-by slam |

### Scoring Stage Acoustic Engine & Master Slam Bus
- **8×8 Householder FDN Reverb** (`STUDIO`, `STAGE`, `CATHEDRAL`, `COLOSSEUM`) with pre-delay, HF damping, low-mid cinematic warmth, and per-pad sends.
- **Master Slam Bus**: Sub Weight low-shelf + `< 82 Hz` mono tightener, Transient Shaper, Parallel 8:1 Slam Compressor, Tape/Transformer Punch saturation, and 2 ms lookahead True-Peak Brickwall Limiter (`-0.5 dBFS` ceiling).

### Built-in 16-Step Cinematic Ostinato Sequencer & 16 Film-Scoring Kits
- 16 factory presets spanning Action Trailer, Dune War Drums, Cyberpunk Slams, Samurai Taiko Dojo, Dark Thriller, Industrial Scrapyard, Hans Braaam Showcase, Nordic Viking Ritual, Horror Bowed Metal, Spy Chase, Colosseum Gran Cassa, Minimalist Noir, Titan Seismic Drops, Orchestral Battle, Tension Risers & Whooshes, and Hybrid Trailer Tutti.
- 3 live intensity layers (`LOW`, `MED`, `EPIC`), click-to-cycle step velocity pads, and DAW BPM transport sync.

## Building from Source

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src

cmake --build build --target ImpactX_AU ImpactX_VST3 ImpactX_Standalone impactx_tests impactx_ui_capture
```

If `-DJUCE_PATH` is omitted, CMake automatically fetches JUCE 8.0.7 via `FetchContent`.

## Verification & Demo Generation

```bash
# Run automated DSP verification tests + render 18s 24-bit/48kHz multi-scene cinematic demo WAV
./build/impactx_tests ./build/impactx_demo.wav

# Capture 2x HiDPI offscreen UI screenshot
./build/impactx_ui_capture ./build/impactx_ui.png
```
