# BassX — Physical Modeling Bass Simulator (JUCE)

**BassX** is a 100% zero-sample, real-time physical-modeling bass instrument built in C++20 and JUCE 8 (**AU**, **VST3**, and **Standalone**). Every sound—from wound-string vibration and flesh/pick/slap transients to magnetic pickup nonlinearity, carved wood body acoustics, all-tube bass amp saturation, and speaker cabinet enclosure physics—is synthesized mathematically in real time with **zero audio samples or static IR files**.

## DSP Signal Chain Architecture

1. **5-String Ergonomic Fretboard Engine (`Source/DSP/BassVoiceEngine.h`)**
   - Standard 5-string bass tuning (`B0`, `E1`, `A1`, `D2`, `G2`) with realistic left-hand fretboard allocation and mono-per-string re-articulation.
   - Automatic legato hammer-on / pull-off / fret slide gliding (`slideTimeMs`) with wound-string slide zip noise.
   - Bridge-coupled sympathetic string resonance, pitch bend (±2 semitones), mod-wheel finger vibrato, sustain pedal (CC64), and release palm-mute thump.

2. **Bidirectional Dual-Polarization Waveguide String (`Source/DSP/PhysicalString.h`)**
   - Separate coupled **Vertical** (perpendicular to fretboard) and **Horizontal** (parallel) traveling-wave waveguides (`fwd` + `bwd` rails) with cubic Lagrange fractional delay interpolation and analytical filter phase-delay compensation for sub-cent concert tuning from B0 (30.87 Hz) to G4.
   - 3-stage cascaded allpass stiffness dispersion filters for realistic thick-wound-string partial stretch.
   - Physical speaking-length scaling (`34" = 863.6 mm`): fretting higher notes shifts relative pickup coordinates naturally along the speaking length.
   - Attack-only tension modulation nonlinearity (organic pitch bloom/drop on hard plucks) and one-sided vertical fretboard collision barrier (velocity-sensitive fret buzz & slap clack).

3. **Physical Pluck / Pick / Slap / Mute Exciter (`Source/DSP/StringExciter.h`)**
   - Zero-sample asymmetric release pulses + band-limited wound-string friction scrape + resonant mechanical thump tailored to **Finger**, **Pick**, **Slap** (double-impulse thumb fret bounce), and **Palm Mute** styles across **Steel Roundwound**, **Nickel Roundwound**, **Flatwound**, and **Tapewound** strings.

4. **Electromagnetic Pickup & Active Preamp (`Source/DSP/PickupModel.h`)**
   - Instrument-specific dual pickup geometry & finite pole-piece aperture spatial integration for **P-Bass**, **J-Bass**, **MusicMan**, **Upright**, and **Modern 5**.
   - Nonlinear magnetic flux reluctance ($\propto 1/(1 - k y)^2$) for warm asymmetric 2nd-harmonic thickness, tone-pot RLC resonant lowpass, hotter-wound bridge compensation, and 3-band onboard active preamp.

5. **10-Mode Wood & Acoustic Cavity Resonator (`Source/DSP/BodyResonator.h`)**
   - Parallel biquad modal bank driven by bridge force, modeling solid-body alder/ash/maple resonances and carved acoustic double bass modes (Helmholtz f-hole A0 cavity ~63.5 Hz, spruce top dipole T1 ~112 Hz, back plate B1 ~176 Hz).

6. **Analog Sub-Octaver & Optical/FET Compressor (`Source/DSP/StudioEffects.h`, `Source/DSP/BassCompressor.h`)**
   - Zero-latency OC-2-style Schmitt-trigger flip-flop analog frequency divider (`Sub Weight`).
   - Dual-stage optical/FET studio bass compressor with 85 Hz sidechain HPF, variable transient `Punch`, and gain-reduction metering.

7. **4x Oversampled All-Tube Amp & Zero-Sample Cabinet (`Source/DSP/TubeAmpModel.h`, `Source/DSP/CabinetModel.h`)**
   - **SVT Classic**, **B-15 FlipTop**, **Modern Clean**, and **DarkGrit Bi-Amp** (clean sub <165 Hz + overdriven highs >165 Hz) with dynamic cathode-bias 12AX7 triodes, 6550 push-pull stage, hysteretic iron output transformer bass bloom, and `Ultra Lo` / `Ultra Hi` tone stack.
   - Algorithmic Thiele-Small + multi-band cabinet modeling (**8x10 Fridge**, **1x15 Vintage**, **4x10 + Horn**, **Studio DI**, **Upright Mic**) with woofer excursion compression and parallel DI/Cab blend.
   - Complementary phase-coherent 150 Hz crossover keeping sub-bass 100% mono while applying high-passed stereo BBD bass chorus, 4-line Hadamard FDN studio room ambience, and brickwall safety limiting.

## Factory Presets

- **Fat P-Bass Studio** — Classic studio split-coil P-Bass into SVT Classic + 8x10 Fridge
- **Motown Flatwound B-15** — Palm-muted flatwounds into vintage B-15 FlipTop + 1x15
- **J-Bass Bridge Growl** — Singing bridge-pickup fusion growl with subtle stereo bass chorus
- **Funk Slap Machine** — Aggressive StingRay thumb slap & pop through 4x10 + Horn
- **Picked SVT 8x10** — Bi-amp DarkGrit rock/punk pick grind
- **Jazz Upright Double Bass** — Carved Helmholtz wood body + tapewounds + condenser mic
- **Modern 5-String Sub** — Extended-range low B0 clarity with analog sub weight
- **Dub / Neo-Soul Sub** — Deep cushiony flat/tapewound fundamental + OC-2 sub weight

## Building

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --target BassX_Standalone BassX_AU BassX_VST3 BassXTest -j 8
```

Built artifacts are placed in `build/BassX_artefacts/Release/`:
- `Standalone/BassX.app`
- `AU/BassX.component`
- `VST3/BassX.vst3`

## Automated Verification & Demo Rendering

```bash
./build/BassXTest_artefacts/Release/BassXTest renders
python3 Tests/analyze_audio.py renders
```
