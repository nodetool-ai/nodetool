# HammondX B-3

A sample-free, physically & circuit-modeled Hammond B-3 Tonewheel Organ + AO-28 Tube Preamp + Leslie 122 Rotary Speaker + Vintage Spring Reverb synthesizer built with **JUCE** and pure C++17 DSP.

## Acoustic & Circuit Modeling Architecture

- **91-Tonewheel Electro-Mechanical Generator**:
  - 91 continuously spinning free-running tonewheels driven by authentic vintage 60 Hz Hammond integer gear ratios (A4 = 440.000 Hz exact, natural 0.1–0.7 cent vintage micro-beating across intervals).
  - Complex notched bass tonewheels (wheels 1–12, C1–B1) with rich 2nd–6th harmonics for thick, punchy low end.
  - Vintage wax-capacitor LC calibration curve (`Generator Age`: Recapped Mint → Classic '58 → Gritty Vintage), tonewheel bin crosstalk/leakage, and resistive busbar impedance loading.
  - Authentic lower (`16'`) and upper (`> wheel 91`) foldback.
- **9-Contact Staggered Keybed & Organic Key Click**:
  - Upper Manual (61 keys), Lower Manual (61 keys), and Pedalboard (25 keys) via MIDI channels 1/2/3 or built-in B3 keyboard split.
  - Individual per-drawbar staggered silver-palladium contact closure with phase-dependent RC transients and resonant busbar contact-arc click.
- **Authentic Harmonic Percussion**:
  - Single-trigger monophonic envelope, 2nd (`4'`) or 3rd (`2 2/3'`) harmonic, Fast/Slow RC decay, Normal/Soft level (with authentic Upper Manual volume drop and `1'` drawbar steal), routing outside the Scanner Vibrato just like a real B-3.
- **Scanner Vibrato & Chorus (`V1–V3`, `C1–C3`)**:
  - 6.89 Hz mechanical capacitive plate scanner sweeping an LC-voiced fractional delay line with independent Upper/Lower routing.
- **AO-28 Tube Preamp, Loudness-Contoured Swell Pedal & 6550 Power Stage**:
  - Authentic variable-loudness expression pedal curve.
  - 4x oversampled (polyphase elliptic halfband) asymmetric 12AX7 triode + matching transformer iron core saturation + 6550 push-pull power stage with dynamic power-supply sag.
- **Physical Leslie 122 Rotary Speaker & Louvered Wooden Cabinet**:
  - 800 Hz 4th-order Linkwitz-Riley crossover splitting Jensen V21 Treble Horn & C15L 15" Bass Drum.
  - Independent dual-inertia physical motors (`Stop` / `Slow` Chorale / `Fast` Tremolo).
  - Dual-mic stereo Doppler pitch shift (Hermite cubic delay), directional radiation lobes, angle-dependent HF acoustic dispersion, and louvered plywood cabinet early reflections.
- **Vintage 3-Spring Reverb Tank**:
  - 6-stage dispersive allpass coil chain feeding 3 cross-coupled damped stereo springs.

## MIDI Mapping

| MIDI Source | Target |
|---|---|
| Channel 1 / 2 / 3 | Upper Manual / Lower Manual / Pedalboard |
| CC 1 (Mod Wheel) | Leslie Speed (Slow / Fast) |
| CC 11 or CC 7 | Expression Swell Pedal |
| CC 64 | Sustain Pedal |
| CC 12–20 | Upper Drawbars (`16'` through `1'`) |

## Building

```bash
# Configure (pass -DJUCE_DIR=/path/to/JUCE to use a local JUCE 8 checkout, or omit to fetch via GitHub)
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release

# Build Standalone, VST3, AU (macOS), and DSP verification suite
cmake --build build

# Run DSP tests and generate offline demo render (build/hammondx_demo.wav)
ctest --test-dir build --output-on-failure
```
