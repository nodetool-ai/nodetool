#include "dsp/HammondEngine.h"
#include "Presets.h"
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

using namespace hammondx;

static int gFailures = 0;

#define CHECK(cond, msg) do { \
    if (!(cond)) { \
        std::cerr << "[FAIL] " << msg << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
        ++gFailures; \
    } else { \
        std::cout << "[PASS] " << msg << "\n"; \
    } \
} while (0)

static void writeWav16Stereo(const std::string& path, const std::vector<float>& left, const std::vector<float>& right, int sampleRate) {
    const uint32_t numFrames = static_cast<uint32_t>(left.size());
    const uint16_t numChannels = 2;
    const uint16_t bitsPerSample = 16;
    const uint32_t byteRate = static_cast<uint32_t>(sampleRate) * numChannels * (bitsPerSample / 8);
    const uint16_t blockAlign = numChannels * (bitsPerSample / 8);
    const uint32_t dataSize = numFrames * blockAlign;
    const uint32_t chunkSize = 36 + dataSize;

    std::ofstream f(path, std::ios::binary);
    if (!f) {
        std::cerr << "Warning: could not open WAV file for writing: " << path << "\n";
        return;
    }

    auto writeU32 = [&](uint32_t v) { f.write(reinterpret_cast<const char*>(&v), 4); };
    auto writeU16 = [&](uint16_t v) { f.write(reinterpret_cast<const char*>(&v), 2); };

    f.write("RIFF", 4); writeU32(chunkSize); f.write("WAVE", 4);
    f.write("fmt ", 4); writeU32(16); writeU16(1); writeU16(numChannels);
    writeU32(static_cast<uint32_t>(sampleRate)); writeU32(byteRate);
    writeU16(blockAlign); writeU16(bitsPerSample);
    f.write("data", 4); writeU32(dataSize);

    for (uint32_t i = 0; i < numFrames; ++i) {
        auto toI16 = [](float x) -> int16_t {
            const float c = std::max(-1.0f, std::min(1.0f, x));
            return static_cast<int16_t>(std::lround(c * 32767.0f));
        };
        int16_t sL = toI16(left[i]);
        int16_t sR = toI16(right[i]);
        f.write(reinterpret_cast<const char*>(&sL), 2);
        f.write(reinterpret_cast<const char*>(&sR), 2);
    }
}

static HammondEngineParams presetToEngineParams(const HammondPreset& p) {
    HammondEngineParams ep;
    for (int i = 0; i < 9; ++i) {
        ep.tonewheel.upperDrawbars[i] = static_cast<float>(p.upperDrawbars[i]);
        ep.tonewheel.lowerDrawbars[i] = static_cast<float>(p.lowerDrawbars[i]);
    }
    ep.tonewheel.pedalDrawbars[0] = static_cast<float>(p.pedalDrawbars[0]);
    ep.tonewheel.pedalDrawbars[1] = static_cast<float>(p.pedalDrawbars[1]);
    ep.tonewheel.percOn = p.percOn;
    ep.tonewheel.percSoft = p.percSoft;
    ep.tonewheel.percFast = p.percFast;
    ep.tonewheel.percThird = p.percThird;
    ep.tonewheel.keyClick = p.keyClick;
    ep.tonewheel.leakage = p.leakage;
    ep.tonewheel.generatorAge = p.generatorAge;
    ep.tonewheel.lowerFoldback = p.lowerFoldback;

    ep.vibratoMode = static_cast<VibratoMode>(p.vibratoMode);
    ep.vibratoUpper = p.vibratoUpper;
    ep.vibratoLower = p.vibratoLower;
    ep.swell = p.swell;
    ep.drive = p.drive;
    ep.bodyWarmth = p.bodyWarmth;

    ep.leslie.bypass = p.leslieBypass;
    ep.leslie.speed = static_cast<LeslieSpeed>(p.leslieSpeed);
    ep.leslie.hornLevel = p.leslieHornLevel;
    ep.leslie.micDistance = p.leslieMicDist;
    ep.leslie.stereoWidth = p.leslieStereoWidth;
    ep.leslie.cabinetRes = p.leslieCabinetRes;

    ep.reverbMix = p.reverbMix;
    ep.reverbDecay = p.reverbDecay;
    ep.masterGain = p.masterGain;
    return ep;
}

static void testGearRatiosAndFoldback() {
    const double a4 = getTonewheelFrequency(45, 440.0);
    CHECK(std::abs(a4 - 440.0) < 1e-6, "Gear ratio A4 (wheel 45) is exact 440.000 Hz");

    const double c4 = getTonewheelFrequency(36, 440.0);
    const double c4Equal = 440.0 * std::pow(2.0, -9.0 / 12.0);
    const double c4Cents = 1200.0 * std::log2(c4 / c4Equal);
    CHECK(std::abs(c4Cents) > 0.05 && std::abs(c4Cents) < 1.5,
          "C4 exhibits authentic vintage Hammond mechanical micro-detuning (~0.5 cents)");

    // Lower foldback: C2 (MIDI 36) 16' drawbar folds up to C2 (wheel 12) when enabled, wheel 0 when disabled
    CHECK(getFoldedTonewheelIndex(36, 0, true) == 12, "Lower foldback enabled folds C2 16' to wheel 12");
    CHECK(getFoldedTonewheelIndex(36, 0, false) == 0, "Lower foldback disabled unlocks C1 wheel 0");

    // Upper foldback: C7 (MIDI 96) 1' drawbar (+36 st -> raw 108) folds cleanly into <= 90
    const int highW = getFoldedTonewheelIndex(96, 8, true);
    CHECK(highW >= 79 && highW < kNumTonewheels, "Upper foldback keeps C7 1' inside 91 tonewheels");
}

static void testSingleTriggerPercussion() {
    TonewheelGenerator gen;
    gen.prepare(44100.0);

    TonewheelParams p;
    p.upperDrawbars = {0, 0, 0, 0, 0, 0, 0, 0, 8}; // Only 1' drawbar pulled to verify 1' steal!
    p.percOn = true;
    p.percSoft = false;
    p.percFast = true;
    p.percThird = true;
    p.percSteal1Foot = true;
    p.keyClick = 0.0f;
    p.leakage = 0.0f;
    gen.setParams(p);

    // Press C4 -> percussion should trigger, upper 1' drawbar should be stolen (silent)
    gen.noteOn(0, 60, 0.9f);
    float percPeak1 = 0.0f;
    float upperPeak = 0.0f;
    for (int i = 0; i < 44100; ++i) { // 1 second (fast perc decays to near zero)
        auto out = gen.processSample();
        percPeak1 = std::max(percPeak1, std::abs(out.percussionSignal));
        if (i > 1000) upperPeak = std::max(upperPeak, std::abs(out.upperSignal));
    }
    CHECK(percPeak1 > 0.05f, "Percussion fires strongly on initial Upper Manual note");
    CHECK(upperPeak < 1e-4f, "Authentic B-3 1' drawbar steal mutes 9th drawbar when Percussion ON");

    // Hold C4, press G4 legato -> single-trigger percussion MUST NOT retrigger!
    gen.noteOn(0, 67, 0.9f);
    float percPeakLegato = 0.0f;
    for (int i = 0; i < 4000; ++i) {
        auto out = gen.processSample();
        percPeakLegato = std::max(percPeakLegato, std::abs(out.percussionSignal));
    }
    CHECK(percPeakLegato < 1e-3f, "Legato note does NOT retrigger single-trigger B-3 percussion");

    // Release all keys, then press E4 -> percussion MUST re-arm and trigger!
    gen.noteOff(0, 60);
    gen.noteOff(0, 67);
    for (int i = 0; i < 200; ++i) gen.processSample();
    gen.noteOn(0, 64, 0.9f);
    float percPeakRearmed = 0.0f;
    for (int i = 0; i < 4000; ++i) {
        auto out = gen.processSample();
        percPeakRearmed = std::max(percPeakRearmed, std::abs(out.percussionSignal));
    }
    CHECK(percPeakRearmed > 0.05f, "Releasing all keys re-arms and fires harmonic percussion");
}

static void testTubePreampHarmonicsAndSafety() {
    TubePreamp preamp;
    preamp.prepare(44100.0);
    preamp.setSwell(1.0f);
    preamp.setDrive(0.85f);
    preamp.setBodyWarmth(0.75f);

    // Feed 220 Hz sine wave and measure 2nd & 3rd harmonic fatness via DFT bins!
    const int N = 44100;
    const double f0 = 220.0;
    double sumDc = 0.0;
    double re1 = 0, im1 = 0, re2 = 0, im2 = 0, re3 = 0, im3 = 0;
    float maxAbs = 0.0f;
    bool finiteOk = true;

    for (int n = 0; n < N; ++n) {
        const float x = 0.55f * static_cast<float>(std::sin(kTwoPi * f0 * n / 44100.0));
        const float y = preamp.processSample(x);
        if (!std::isfinite(y)) finiteOk = false;
        maxAbs = std::max(maxAbs, std::abs(y));
        if (n >= N / 2) {
            sumDc += y;
            const double t = kTwoPi * f0 * n / 44100.0;
            re1 += y * std::cos(t);       im1 += y * std::sin(t);
            re2 += y * std::cos(2.0 * t); im2 += y * std::sin(2.0 * t);
            re3 += y * std::cos(3.0 * t); im3 += y * std::sin(3.0 * t);
        }
    }

    const double m1 = std::hypot(re1, im1);
    const double m2 = std::hypot(re2, im2);
    const double m3 = std::hypot(re3, im3);
    const double dc = std::abs(sumDc / (N / 2));

    CHECK(finiteOk && maxAbs > 0.1f && maxAbs < 1.5f, "4x oversampled tube preamp output is finite and bounded");
    CHECK(dc < 0.01, "Inter-stage coupling cap blocks asymmetric tube DC offset (< 0.01)");
    CHECK(m2 / m1 > 0.02 && m3 / m1 > 0.05,
          "AO-28 + 6550 tube preamp generates rich even (2nd) AND odd (3rd) harmonic warmth");
}

static void testLeslieDualInertiaAndStereo() {
    LeslieSimulator leslie;
    leslie.prepare(44100.0);

    LeslieParams lp;
    lp.bypass = false;
    lp.speed = LeslieSpeed::Fast;
    lp.stereoWidth = 0.90f;
    lp.micDistance = 0.30f;
    leslie.setParams(lp);

    // Run 1.0 second of ramp from Chorale (~48/41 RPM) toward Tremolo (~409/355 RPM)
    float diffEnergy = 0.0f;
    float sumEnergy = 0.0f;
    for (int n = 0; n < 44100; ++n) {
        const float x = 0.3f * static_cast<float>(std::sin(kTwoPi * 440.0 * n / 44100.0)
                                                 + std::sin(kTwoPi * 1320.0 * n / 44100.0));
        auto f = leslie.processSample(x);
        const float diff = f.left - f.right;
        const float sum = f.left + f.right;
        diffEnergy += diff * diff;
        sumEnergy += sum * sum;
    }

    const float hornAfter1s = leslie.getHornRpm();
    const float drumAfter1s = leslie.getDrumRpm();
    CHECK(hornAfter1s > 280.0f && drumAfter1s < 200.0f,
          "Leslie horn accelerates significantly faster than heavy wooden 15-inch bass drum");
    CHECK(diffEnergy > sumEnergy * 0.04f,
          "Leslie dual-mic stereo simulator creates rich 3D L/R spatial decorrelation");

    // Run 6 more seconds -> both rotors should reach target Tremolo RPMs
    for (int n = 0; n < 44100 * 6; ++n) {
        leslie.processSample(0.0f);
    }
    CHECK(std::abs(leslie.getHornRpm() - 409.2f) < 6.0f && std::abs(leslie.getDrumRpm() - 355.2f) < 15.0f,
          "Leslie rotors settle accurately at classic 122 Tremolo speeds (~409 Horn / ~355 Drum RPM)");
}

static void renderAndAuditDemoWav() {
    const int sr = 44100;
    const int totalSec = 10;
    const int totalSamples = sr * totalSec;

    HammondEngine engine;
    engine.prepare(sr);
    const auto& presets = getFactoryPresets();

    std::vector<float> outL(static_cast<size_t>(totalSamples), 0.0f);
    std::vector<float> outR(static_cast<size_t>(totalSamples), 0.0f);

    // Part 1 (0..3.5s): 888 Jimmy Jazz + Perc chord & blues lick
    auto epJazz = presetToEngineParams(presets[0]);
    // Part 2 (3.5..7.0s): Gospel Shout C3 ramping Leslie Slow -> Fast
    auto epGospel = presetToEngineParams(presets[1]);
    epGospel.leslie.speed = LeslieSpeed::Slow;
    // Part 3 (7.0..10.0s): Deep Purple Growl overdriven rock riff
    auto epRock = presetToEngineParams(presets[2]);

    engine.setParams(epJazz);

    double rmsSum = 0.0;
    double dcL = 0.0, dcR = 0.0;
    double diffSum = 0.0;
    float peak = 0.0f;
    bool allFinite = true;

    for (int n = 0; n < totalSamples; ++n) {
        // Musical scripted performance
        if (n == 2000) {
            // Left hand lower comp + Pedal bass + Right hand jazz 9th chord
            engine.handleMidiNoteOn(3, 36, 0.9f); // C2 pedal
            engine.handleMidiNoteOn(2, 48, 0.8f); // C3 lower
            engine.handleMidiNoteOn(2, 52, 0.8f); // E3 lower
            engine.handleMidiNoteOn(2, 58, 0.8f); // Bb3 lower
            engine.handleMidiNoteOn(1, 64, 0.9f); // E4 upper
            engine.handleMidiNoteOn(1, 67, 0.9f); // G4 upper
            engine.handleMidiNoteOn(1, 74, 0.9f); // D5 upper
        }
        if (n == sr * 1) {
            engine.handleMidiNoteOff(1, 64); engine.handleMidiNoteOff(1, 67); engine.handleMidiNoteOff(1, 74);
        }
        if (n == static_cast<int>(sr * 1.15)) {
            engine.handleMidiNoteOn(1, 72, 0.95f); // Percussive blues staccato
        }
        if (n == static_cast<int>(sr * 1.55)) {
            engine.handleMidiNoteOff(1, 72);
        }
        if (n == static_cast<int>(sr * 1.70)) {
            engine.handleMidiNoteOn(1, 70, 0.92f);
            engine.handleMidiNoteOn(1, 76, 0.92f);
        }
        if (n == static_cast<int>(sr * 3.2)) {
            engine.allNotesOff();
        }

        // Part 2: Gospel Shout C3 + Leslie Slow -> Fast spin-up!
        if (n == static_cast<int>(sr * 3.5)) {
            engine.setParams(epGospel);
            engine.handleMidiNoteOn(3, 29, 0.95f); // F1 pedal sub!
            engine.handleMidiNoteOn(2, 41, 0.85f);
            engine.handleMidiNoteOn(2, 48, 0.85f);
            engine.handleMidiNoteOn(1, 57, 0.95f);
            engine.handleMidiNoteOn(1, 60, 0.95f);
            engine.handleMidiNoteOn(1, 65, 0.95f);
            engine.handleMidiNoteOn(1, 69, 0.95f);
        }
        if (n == static_cast<int>(sr * 4.5)) {
            epGospel.leslie.speed = LeslieSpeed::Fast;
            engine.setParams(epGospel);
        }
        if (n == static_cast<int>(sr * 6.7)) {
            engine.allNotesOff();
        }

        // Part 3: Deep Purple Growl overdriven rock organ!
        if (n == static_cast<int>(sr * 7.0)) {
            engine.setParams(epRock);
            engine.handleMidiNoteOn(1, 43, 1.0f); // G2
            engine.handleMidiNoteOn(1, 50, 1.0f); // D3
            engine.handleMidiNoteOn(1, 55, 1.0f); // G3
            engine.handleMidiNoteOn(1, 58, 1.0f); // Bb3
            engine.handleMidiNoteOn(1, 62, 1.0f); // D4
        }
        if (n == static_cast<int>(sr * 9.3)) {
            engine.allNotesOff();
        }

        auto f = engine.processSample();
        if (!std::isfinite(f.left) || !std::isfinite(f.right)) allFinite = false;

        outL[static_cast<size_t>(n)] = f.left;
        outR[static_cast<size_t>(n)] = f.right;

        peak = std::max(peak, std::max(std::abs(f.left), std::abs(f.right)));
        rmsSum += 0.5 * (f.left * f.left + f.right * f.right);
        dcL += f.left;
        dcR += f.right;
        const double d = f.left - f.right;
        diffSum += d * d;
    }

    const double rms = std::sqrt(rmsSum / totalSamples);
    const double rmsDb = 20.0 * std::log10(std::max(1e-9, rms));
    const double peakDb = 20.0 * std::log10(std::max(1e-9, static_cast<double>(peak)));
    const double stereoRatio = std::sqrt(diffSum / totalSamples) / std::max(1e-9, rms);

    std::cout << "\n--- Offline Audio Quality Audit (10s Jazz + Gospel + Rock Demo) ---\n";
    std::cout << "  Peak Level  : " << peakDb << " dBFS (" << peak << ")\n";
    std::cout << "  RMS Level   : " << rmsDb << " dBFS\n";
    std::cout << "  DC Offset   : L=" << (dcL / totalSamples) << ", R=" << (dcR / totalSamples) << "\n";
    std::cout << "  Stereo Width: " << stereoRatio << " (L-R / RMS)\n";

    CHECK(allFinite, "Full 10s multi-preset render has zero NaN/Inf samples");
    CHECK(peak <= 1.0f && peak > 0.25f, "Master output sits in healthy headroom without hard clipping");
    CHECK(rmsDb > -24.0 && rmsDb < -5.0, "Organ output has fat, musical studio loudness");
    CHECK(std::abs(dcL / totalSamples) < 0.005 && std::abs(dcR / totalSamples) < 0.005,
          "Stereo master output has negligible DC offset");
    CHECK(stereoRatio > 0.25, "Leslie stereo image has spacious, vivid width");

    writeWav16Stereo("hammondx_demo.wav", outL, outR, sr);
    std::cout << "  Wrote demo audio: hammondx_demo.wav\n";
}

int main() {
    std::cout << "=== HammondX B-3 Physical Modeling DSP Verification ===\n";
    testGearRatiosAndFoldback();
    testSingleTriggerPercussion();
    testTubePreampHarmonicsAndSafety();
    testLeslieDualInertiaAndStereo();
    renderAndAuditDemoWav();

    if (gFailures > 0) {
        std::cerr << "\nFAILED with " << gFailures << " failure(s).\n";
        return 1;
    }
    std::cout << "\nALL DSP & AUDIO TESTS PASSED!\n";
    return 0;
}
