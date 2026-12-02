# STRATA — Cinematic Granular Synthesizer (JUCE)

**STRATA** is a boutique cinematic granular synthesizer built in C++17 and JUCE 8 (AU, VST3, Standalone), inspired by modern film-scoring and textural instruments such as **Slate + Ash** (*Cycles*, *Landforms*, *Auras*, *Choreographs*), **Native Instruments** (*Straylight*, *Pharlight*), **Audio Damage Quanta 2**, **Steinberg Padshop 2**, and **Output Portal**.

## Key Features

- **Dual-Mode Granular Engine (8-Voice Polyphonic, 128 Simultaneous Grains)**
  - **CLOUD Mode**: Asynchronous stochastic grain cloud with jittered scheduling, density-aware overlap compensation, 4-point Hermite cubic interpolation, and per-grain Haas stereo micro-decorrelation.
  - **PULSE Mode**: Tempo-synced 8-step tactile rhythmic grain grid (*Cycles*-style) with per-step accent painting, rests, swing, and musical divisions (`1/2` to `1/16`).
  - **5 Cinematic Grain Windows**: Hann, Blackman-Harris, Tukey (flat-top), Gaussian, and Percussive pluck.
  - **Musical Pitch Quantizer & Harmonic Halo**: Quantize random pitch scatter to film-score scales (*Oct & 5th*, *Minor Pentatonic*, *Dorian*, *Natural Minor*, *Lydian*, *Major*, *Harmonic Minor*, *Chromatic*) and spawn probabilistic octave/fifth harmonic halo grains.
- **12 Built-In Procedural Cinematic & Orchestral Sources + Custom Audio Drag-and-Drop**
  - *Bowed Glass*, *Nordic Strings*, *Cathedral Choir*, *Felt Piano*, *Submerged Brass*, *Metallophone*, *Analog Tape Drift*, *Eolian Harp*, *Chamber Violins*, *Solo Cello Elegy*, *Alto Flutes & Winds*, and *Contrabass & Timpani* — synthesized as 48 kHz stereo buffers at startup with zero external asset dependencies.
  - Drag and drop `.wav`, `.aif/.aiff`, `.flac`, `.mp3`, or `.ogg` files directly onto the waveform stage (or click `LOAD`).
- **Tone, Sub & Expressive Modulation**
  - Velocity-tracking **Sub / Harmonic Resonance Layer** (`-2 Oct`, `-1 Oct`, `0 Oct`) to anchor ethereal clouds.
  - Stereo **Zero-Delay Feedback (ZDF) State-Variable Filter** (Lowpass, Bandpass, Highpass) with analog tanh drive, keytracking, and filter envelope.
  - **Sculptural Atmosphere XY Pad** (`MOTION` × `BLOOM`) with optional **Orbit Lissajous LFO** for hands-free evolving beds.
  - **2 Drift LFOs** (Sine, Triangle, smooth Perlin-like Drift, Sample & Hold) routable to Position, Filter, Grain Size, Spray, and Pitch.
  - Full MIDI expression: Velocity, Mod Wheel (CC1 → Bloom), Sustain Pedal (CC64), Channel Aftertouch, Pitch Bend, `HOLD` drone latch, and built-in `AUDITION` chord pad.
- **Boutique Cinematic Effects Chain**
  - **Analog Tape Warmth** (subtle stereo wow/flutter + soft saturation).
  - **Tempo-Synced Dark Stereo Ping-Pong Delay**.
  - **8×8 Householder FDN Shimmer Reverb** with 4-stage allpass diffusion, slow LFO delay modulation (zero metallic ringing), Freeze mode, and an integrated dual-tap octave-up granular shimmer pitch-shifter in the feedback loop.
  - **Mid/Side Stereo Width** and transparent master soft-clip limiter.
- **20 Production-Ready Factory Cinematic & Orchestral Presets**
  - *Nordic Horizon*, *Glass Cathedral*, *Cycles Pulse*, *Submerged Monolith*, *Pharlight Choir*, *Felt Nocturne*, *Auras Drift*, *Koto Rain*, *Dark Tension Bed*, *Frozen Glacier*, *Clockwork Dust*, *Solaris Bloom*, *Chamber Divisi*, *Solo Cello Elegy*, *Landforms Winds*, *Spiccato Ostinato*, *Abyssal Contrabass*, *Violin Sul Tasto*, *Orchestral Cathedral*, and *Nordic Woodwind Mist*.

## Building

```bash
# Configure (fetches JUCE 8.0.4 automatically, or pass -DJUCE_DIR=/path/to/JUCE)
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release

# Build Standalone, Audio Unit (AU), VST3, and verification suite
cmake --build build --target Strata_Standalone Strata_AU Strata_VST3 StrataTests -j 8

# Run DSP + UI verification suite
./build/StrataTests_artefacts/Release/StrataTests
```

Built plugins are output to:
- `build/Strata_artefacts/Release/Standalone/STRATA.app`
- `build/Strata_artefacts/Release/AU/STRATA.component`
- `build/Strata_artefacts/Release/VST3/STRATA.vst3`
