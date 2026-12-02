# CHOIRX — Pure-DSP Symphonic Choir & Solo Vocal Synthesizer

**CHOIRX** is a 100% pure-DSP, zero-sample, physically and acoustically modeled **Symphonic Choir & Solo Vocal Synthesizer** written in C++20 and JUCE 8 (`AU`, `VST3`, `Standalone`).

Designed for modern film scoring (including automated MIDI scoring via NodeTool agents) across **Fantasy**, **Sci-Fi**, **Horror**, **Sacred Drama**, and **Intimate Cinema**, CHOIRX synthesizes organic, velvety choral ensembles and expressive solo vocalists completely from first-principles acoustic modeling—without a single recorded audio sample.

---

## Acoustic Pure-DSP Architecture

1. **Glottal Excitation & Breath Turbulence (`src/dsp/GlottalSource.h`)**
   - Anti-aliased Rosenberg / LF-style glottal pulse flow derivative with controllable **Open Quotient / Softness** (`SOFTNESS`) and dynamic **Spectral Tilt / Effort** (`EFFORT`, scaling expressively with Velocity & CC1 Dynamics so `pp` is warm/breathy and `ff` excites upper singing formants).
   - Pink-filtered micro pitch jitter (`~0.12–0.25%`) and amplitude shimmer for lifelike vocal fold motion.
   - Cycle-modulated aspiration noise, note-onset `"H"` breath puff, and continuous equal-power **Whisper** (`WHISPER`) crossfade from voiced singing to unvoiced choral whisper.

2. **5-Formant Vocal-Tract Resonator Bank & 2D Vowel Morphing (`src/dsp/FormantBank.h`)**
   - 5 parallel Cytomic TPT/ZDF state-variable bandpass resonators (`F1`–`F5`, including the ~2.8–3.2 kHz **singer's formant cluster** and authentic high-register **soprano F1 jaw-opening tracking**), plus warm chest floor and nasal antiformant notch.
   - Continuous 2D Vowel Morph plane interpolating in log-Hz space across **6 vowels**: `OO` (`/u/`), `MM` (nasal hum), `EE` (`/i/`), `OH` (`/o/`), `AH` (`/ɑ/`), and `EH` (`/ɛ/`), with modulation from `DYNAMICS`, `ENVELOPE`, `LFO`, or `MOD+ENV`.
   - Register-aware **`AUTO SATB`** section mode (`< E3` Bass, `E3–C4` Tenor, `C4–A4` Alto, `> A4` Soprano with smooth crossfading), plus `SOPRANO`, `ALTO`, `TENOR`, `BASS`, `BOYS`, `SOLO`, and continuous **Tract / Gender** formant shifting (`-40%` to `+40%`).

3. **Multi-Singer Ensemble Engine (`src/synth/ChoirVoice.h`, `src/synth/ChoirSynth.h`)**
   - 12-voice polyphony with selectable **1 / 2 / 4 / 8 independent virtual singers per note** (`SOLO`, `CHAMBER`, `SYMPHONIC`, `MASSIVE`).
   - Every virtual singer has uncorrelated pitch micro-detune, slow pitch drift, independent delayed human vibrato (`4.8–6.1 Hz`, natural onset delay), individual vocal-tract length scatter (`±3–7%` to eliminate comb-filtering buzz), and stereo choir-loft placement.
   - Smooth **CC1 Dynamics / CC11 Expression** control and optional **Mono Legato / Portamento Glide** for expressive solo vocal lines.

4. **Scoring Stage & Cathedral Space (`src/dsp/CathedralReverb.h`)**
   - 6-tap stereo early reflections (`CHAMBER`, `SCORING STAGE`, `CATHEDRAL`, `ABYSS`) feeding a modulated **8×8 Householder Feedback Delay Network (FDN)** with warm HF air damping, optional dual-window **Celestial Octave-Up Shimmer**, and a transparent mastering soft-limiter.

5. **16 Film-Scoring Factory Presets (`src/synth/ChoirPresets.h`)**
   - `01 Cathedral SATB Aah` · `02 Nordic Ethereal Ooh` · `03 Epic Trailer Fortissimo` · `04 Vowel Swell (Oo->Ah)`
   - `05 Solo Soprano Lament` · `06 Angelic Boys Choir` · `07 Dark Gregorian Basses` · `08 Gothic Whisper Cluster`
   - `09 Sacred Hum (Mmm)` · `10 Dune Desert Chant` · `11 Sci-Fi Celestial Shimmer` · `12 Intimate Chamber Ensemble`
   - `13 Horror Ligeti Cluster` · `14 Celtic Solo Alto` · `15 Cathedral Requiem Tutti` · `16 Breath of Mist Pad`

---

## Building from Source

Requires CMake 3.22+, Ninja (or Make/Xcode), a C++20 compiler, and either a local JUCE 8 checkout via `-DJUCE_PATH=...` or internet access for automatic FetchContent of JUCE 8.0.7.

```bash
cmake -S /Users/mg/dev/choirx -B /Users/mg/dev/choirx/build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DJUCE_PATH=/Users/mg/dev/fablesynth/juce/build/_deps/juce-src

cmake --build /Users/mg/dev/choirx/build --target \
  ChoirX_AU ChoirX_VST3 ChoirX_Standalone \
  choirx_tests choirx_ui_capture choirx_demo_video
```

### Verification & Showcase Deliverables

```bash
# 1. Run pure-DSP verification suite & render multi-preset demo WAV
/Users/mg/dev/choirx/build/choirx_tests /Users/mg/dev/choirx/build/choirx_demo.wav

# 2. Capture high-DPI (2x Retina) UI screenshot
/Users/mg/dev/choirx/build/choirx_ui_capture /Users/mg/dev/choirx/build/choirx_ui.png

# 3. Render synchronized 1080p 30fps HD showcase video (48 kHz stereo AAC)
/Users/mg/dev/choirx/build/choirx_demo_video /Users/mg/dev/choirx/build/choirx_demo.mp4
```

### Build Outputs
- **AU Plugin**: `build/ChoirX_artefacts/Release/AU/CHOIRX.component`
- **VST3 Plugin**: `build/ChoirX_artefacts/Release/VST3/CHOIRX.vst3`
- **Standalone App**: `build/ChoirX_artefacts/Release/Standalone/CHOIRX.app`
- **Demo Audio**: `build/choirx_demo.wav`
- **UI Capture**: `build/choirx_ui.png`
- **1080p Demo Video**: `build/choirx_demo.mp4`
