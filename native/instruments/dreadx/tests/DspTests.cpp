#include "synth/DreadEngine.h"
#include "synth/DreadPresets.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

namespace {

constexpr double kSampleRate = 48000.0;
constexpr int kBlockSize = 256;

struct AudioStats {
    float peak = 0.0f;
    float rms = 0.0f;
    bool allFinite = true;
    int denormalCount = 0;
    float maxDelta = 0.0f;
};

AudioStats analyzeBuffer(const std::vector<float>& L, const std::vector<float>& R) {
    AudioStats s;
    double sumSq = 0.0;
    float prevL = 0.0f;
    float prevR = 0.0f;
    for (size_t i = 0; i < L.size(); ++i) {
        const float l = L[i];
        const float r = R[i];
        if (!std::isfinite(l) || !std::isfinite(r)) {
            s.allFinite = false;
            continue;
        }
        if ((l != 0.0f && std::abs(l) < 1.0e-30f) || (r != 0.0f && std::abs(r) < 1.0e-30f)) {
            ++s.denormalCount;
        }
        s.peak = std::max(s.peak, std::max(std::abs(l), std::abs(r)));
        sumSq += 0.5 * (static_cast<double>(l) * l + static_cast<double>(r) * r);
        if (i > 0) {
            s.maxDelta = std::max(s.maxDelta, std::max(std::abs(l - prevL), std::abs(r - prevR)));
        }
        prevL = l;
        prevR = r;
    }
    s.rms = static_cast<float>(std::sqrt(sumSq / std::max<size_t>(1, L.size())));
    return s;
}

// Computes spectral centroid (Hz) and high-frequency energy (> 1800 Hz) via JUCE FFT
struct SpectralMetrics {
    float centroidHz = 0.0f;
    float peakFreqHz = 0.0f;
    float highEnergyRatio = 0.0f;
    float totalEnergy = 0.0f;
};

SpectralMetrics measureSpectrum(const std::vector<float>& mono, size_t startSample, int fftOrder = 12) {
    const int fftSize = 1 << fftOrder;
    juce::dsp::FFT fft(fftOrder);
    std::vector<float> buf(static_cast<size_t>(fftSize * 2), 0.0f);

    for (int i = 0; i < fftSize; ++i) {
        const size_t idx = startSample + static_cast<size_t>(i);
        const float x = (idx < mono.size()) ? mono[idx] : 0.0f;
        // Hann window
        const float w = 0.5f * (1.0f - std::cos(dreadx::dsp::kTwoPi * static_cast<float>(i) / static_cast<float>(fftSize - 1)));
        buf[static_cast<size_t>(i)] = x * w;
    }

    fft.performFrequencyOnlyForwardTransform(buf.data());

    double weightedFreq = 0.0;
    double magSum = 0.0;
    double highSum = 0.0;
    double totalPow = 0.0;
    float maxMag = -1.0f;
    int maxBin = 1;

    const float binHz = static_cast<float>(kSampleRate) / static_cast<float>(fftSize);
    for (int b = 2; b < fftSize / 2; ++b) {
        const float mag = buf[static_cast<size_t>(b)];
        const float freq = static_cast<float>(b) * binHz;
        weightedFreq += static_cast<double>(mag) * freq;
        magSum += mag;
        totalPow += static_cast<double>(mag) * mag;
        if (freq >= 1800.0f) highSum += static_cast<double>(mag) * mag;
        if (mag > maxMag && freq >= 80.0f) {
            maxMag = mag;
            maxBin = b;
        }
    }

    SpectralMetrics m;
    m.centroidHz = (magSum > 1.0e-9) ? static_cast<float>(weightedFreq / magSum) : 0.0f;
    m.peakFreqHz = static_cast<float>(maxBin) * binHz;
    m.highEnergyRatio = (totalPow > 1.0e-12) ? static_cast<float>(highSum / totalPow) : 0.0f;
    m.totalEnergy = static_cast<float>(totalPow);
    return m;
}

void renderSegment(dreadx::DreadEngine& engine,
                   std::vector<float>& outL,
                   std::vector<float>& outR,
                   int numSamples,
                   std::function<void(int)> perBlockCallback = nullptr) {
    int done = 0;
    std::vector<float> tmpL(kBlockSize), tmpR(kBlockSize);
    while (done < numSamples) {
        const int chunk = std::min(kBlockSize, numSamples - done);
        if (perBlockCallback) perBlockCallback(done);
        engine.process(tmpL.data(), tmpR.data(), chunk);
        outL.insert(outL.end(), tmpL.begin(), tmpL.begin() + chunk);
        outR.insert(outR.end(), tmpR.begin(), tmpR.begin() + chunk);
        done += chunk;
    }
}

bool writeStereoWav(const juce::File& file, const std::vector<float>& L, const std::vector<float>& R) {
    file.deleteFile();
    std::unique_ptr<juce::FileOutputStream> stream(file.createOutputStream());
    if (!stream) return false;

    juce::WavAudioFormat wav;
    auto* writer = wav.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0);
    if (!writer) return false;
    stream.release(); // owned by writer

    juce::AudioBuffer<float> buf(2, static_cast<int>(L.size()));
    std::copy(L.begin(), L.end(), buf.getWritePointer(0));
    std::copy(R.begin(), R.end(), buf.getWritePointer(1));
    const bool ok = writer->writeFromAudioSampleBuffer(buf, 0, buf.getNumSamples());
    delete writer;
    return ok;
}

} // namespace

int main(int argc, char* argv[]) {
    const juce::String demoPath = (argc > 1) ? juce::String(argv[1]) : juce::String("./dreadx_demo.wav");
    int failures = 0;

    auto check = [&](bool cond, const std::string& msg) {
        if (cond) {
            std::cout << "[PASS] " << msg << "\n";
        } else {
            std::cerr << "[FAIL] " << msg << "\n";
            ++failures;
        }
    };

    std::cout << "=== DREADX Pure-DSP Verification Suite ===\n";

    // -------------------------------------------------------------------------
    // Test 1: All 16 Horror & Tension Presets finite, denormal-free, clip-safe, audible
    // -------------------------------------------------------------------------
    {
        const auto& presets = dreadx::getFactoryPresets();
        bool allPresetsPass = true;
        for (int i = 0; i < dreadx::kNumPresets; ++i) {
            dreadx::DreadEngine engine;
            engine.prepare(kSampleRate, kBlockSize);
            engine.setParams(presets[static_cast<size_t>(i)].params);
            engine.noteOn(48, 0.85f); // C3

            std::vector<float> L, R;
            renderSegment(engine, L, R, static_cast<int>(kSampleRate * 1.4));
            engine.noteOff(48);
            renderSegment(engine, L, R, static_cast<int>(kSampleRate * 0.6));

            const auto st = analyzeBuffer(L, R);
            const bool ok = st.allFinite && st.denormalCount == 0 && st.peak <= 0.995f && st.rms >= 0.015f;
            if (!ok) {
                std::cerr << "  Preset failed: " << presets[static_cast<size_t>(i)].name
                          << " finite=" << st.allFinite
                          << " denorm=" << st.denormalCount
                          << " peak=" << st.peak
                          << " rms=" << st.rms << "\n";
                allPresetsPass = false;
            }
        }
        check(allPresetsPass, "All 16 factory presets are finite, denormal-free, clip-safe (<=0.995), and audible");
    }

    // -------------------------------------------------------------------------
    // Test 2: Waterphone sloshing pitch-modulation & inharmonic metallic peaks
    // -------------------------------------------------------------------------
    {
        dreadx::DreadEngine engine;
        engine.prepare(kSampleRate, kBlockSize);
        auto p = dreadx::getFactoryPresets()[0].params; // 01 Waterphone Nightmare
        p.layerMetal = 1.0f;
        p.layerDrone = 0.0f;
        p.layerTexture = 0.0f;
        p.sloshWarp = 0.95f;
        p.fxMix = 0.0f;
        p.tapeCorrupt = 0.0f;
        engine.setParams(p);
        engine.noteOn(50, 0.9f); // D3 (~146.8 Hz)

        std::vector<float> L, R;
        renderSegment(engine, L, R, static_cast<int>(kSampleRate * 2.5));

        std::vector<float> mono(L.size());
        for (size_t i = 0; i < L.size(); ++i) mono[i] = 0.5f * (L[i] + R[i]);

        // Measure spectral centroid & dominant frequency motion across time (sloshing water glissando!)
        float minCentroid = 1.0e9f, maxCentroid = 0.0f;
        float maxHighRatio = 0.0f;
        for (int w = 0; w < 8; ++w) {
            const size_t pos = static_cast<size_t>(kSampleRate * (0.35 + w * 0.22));
            const auto sp = measureSpectrum(mono, pos, 12);
            minCentroid = std::min(minCentroid, sp.centroidHz);
            maxCentroid = std::max(maxCentroid, sp.centroidHz);
            maxHighRatio = std::max(maxHighRatio, sp.highEnergyRatio);
        }
        const float centroidSpan = maxCentroid - minCentroid;
        std::cout << "  Waterphone centroid range: " << minCentroid << " - " << maxCentroid
                  << " Hz (span=" << centroidSpan << " Hz), highRatio=" << maxHighRatio << "\n";
        check(centroidSpan > 45.0f && maxCentroid > 700.0f,
              "Waterphone exhibits sloshing pitch/spectral modulation and inharmonic metallic upper peaks");
    }

    // -------------------------------------------------------------------------
    // Test 3: Shepard Riser continuous upward spectral motion without discontinuity clicks
    // -------------------------------------------------------------------------
    {
        dreadx::DreadEngine engine;
        engine.prepare(kSampleRate, kBlockSize);
        auto p = dreadx::getFactoryPresets()[3].params; // 04 Infinite Shepard Riser
        p.layerMetal = 0.0f;
        p.layerDrone = 1.0f;
        p.layerTexture = 0.0f;
        p.sloshWarp = 0.85f;
        p.tapeCorrupt = 0.0f;
        p.fxMix = 0.0f;
        p.attack = 0.05f;
        engine.setParams(p);
        engine.noteOn(36, 0.9f); // C2

        std::vector<float> L, R;
        renderSegment(engine, L, R, static_cast<int>(kSampleRate * 4.5));

        // Skip initial 0.25s attack, inspect steady-state continuity for click-free wrap
        std::vector<float> steadyL(L.begin() + static_cast<ptrdiff_t>(kSampleRate * 0.25), L.end());
        std::vector<float> steadyR(R.begin() + static_cast<ptrdiff_t>(kSampleRate * 0.25), R.end());
        const auto st = analyzeBuffer(steadyL, steadyR);

        // Verify continuous upward pitch motion of dominant Shepard spectral peak over short windows
        std::vector<float> mono(steadyL.size());
        for (size_t i = 0; i < steadyL.size(); ++i) mono[i] = 0.5f * (steadyL[i] + steadyR[i]);

        int upwardSteps = 0;
        float prevPeak = 0.0f;
        for (int i = 0; i < 12; ++i) {
            const size_t pos = static_cast<size_t>(i) * static_cast<size_t>(kSampleRate * 0.28);
            const auto sp = measureSpectrum(mono, pos, 13);
            if (i > 0 && sp.peakFreqHz > prevPeak * 1.005f) {
                ++upwardSteps;
            }
            prevPeak = sp.peakFreqHz;
        }
        std::cout << "  Shepard steady maxDelta=" << st.maxDelta
                  << ", rms=" << st.rms
                  << ", upwardPeakSteps=" << upwardSteps << "/11\n";
        check(st.allFinite && st.maxDelta < 0.22f && st.rms > 0.05f && upwardSteps >= 5,
              "Shepard Riser glides continuously upward with zero wrap discontinuity clicks");
    }

    // -------------------------------------------------------------------------
    // Test 4: DREAD Macro escalation (low Dread vs high Dread energy & harmonic harshness)
    // -------------------------------------------------------------------------
    {
        auto runAtDread = [&](float dreadVal) {
            dreadx::DreadEngine engine;
            engine.prepare(kSampleRate, kBlockSize);
            auto p = dreadx::getFactoryPresets()[1].params; // 02 Apprehension Engine Bow
            p.dread = dreadVal;
            p.attack = 0.08f;
            engine.setParams(p);
            engine.noteOn(40, 0.85f); // E2

            std::vector<float> L, R;
            renderSegment(engine, L, R, static_cast<int>(kSampleRate * 1.8));
            const auto st = analyzeBuffer(L, R);
            std::vector<float> mono(L.size());
            for (size_t i = 0; i < L.size(); ++i) mono[i] = 0.5f * (L[i] + R[i]);
            const auto sp = measureSpectrum(mono, static_cast<size_t>(kSampleRate * 0.6), 13);
            return std::make_pair(st, sp);
        };

        const auto [lowSt, lowSp] = runAtDread(0.05f);
        const auto [highSt, highSp] = runAtDread(0.95f);
        std::cout << "  DREAD=0.05 -> rms=" << lowSt.rms << ", centroid=" << lowSp.centroidHz << " Hz\n";
        std::cout << "  DREAD=0.95 -> rms=" << highSt.rms << ", centroid=" << highSp.centroidHz << " Hz\n";
        check(highSt.rms > lowSt.rms * 1.20f && highSp.centroidHz > lowSp.centroidHz * 1.08f,
              "DREAD macro significantly escalates both acoustic energy and high-frequency harmonic harshness");
    }

    // -------------------------------------------------------------------------
    // Test 5: Abyssal dark pitch-shift reverb tail verification
    // -------------------------------------------------------------------------
    {
        auto measureTail = [&](float ghostAmt) {
            dreadx::DreadEngine engine;
            engine.prepare(kSampleRate, kBlockSize);
            auto p = dreadx::getFactoryPresets()[0].params;
            p.dread = 0.05f;
            p.layerMetal = 1.0f;
            p.layerDrone = 0.0f;
            p.layerTexture = 0.0f;
            p.metallicDecay = 0.04f;
            p.attack = 0.01f;
            p.abyssSize = 0.90f;
            p.ghostShift = ghostAmt;
            p.fxMix = 0.92f;
            p.tapeCorrupt = 0.0f;
            engine.setParams(p);
            engine.noteOn(64, 0.95f); // E4 bright ping

            std::vector<float> L, R;
            renderSegment(engine, L, R, static_cast<int>(kSampleRate * 0.35));
            engine.noteOff(64);
            renderSegment(engine, L, R, static_cast<int>(kSampleRate * 2.4));

            // Analyze pure reverberant cavern tail between 1.3s and 2.5s (dry voice completely silent)
            const size_t tailStart = static_cast<size_t>(kSampleRate * 1.3);
            std::vector<float> tailL(L.begin() + static_cast<ptrdiff_t>(tailStart), L.end());
            std::vector<float> tailR(R.begin() + static_cast<ptrdiff_t>(tailStart), R.end());
            const auto st = analyzeBuffer(tailL, tailR);
            std::vector<float> mono(tailL.size());
            for (size_t i = 0; i < tailL.size(); ++i) mono[i] = 0.5f * (tailL[i] + tailR[i]);
            const auto sp = measureSpectrum(mono, static_cast<size_t>(kSampleRate * 0.2), 13);
            return std::make_pair(st, sp);
        };

        const auto [cleanTailSt, cleanTailSp] = measureTail(0.0f);
        const auto [darkTailSt, darkTailSp] = measureTail(0.95f);
        std::cout << "  Abyss tail ghost=0.00 -> rms=" << cleanTailSt.rms << ", centroid=" << cleanTailSp.centroidHz << " Hz\n";
        std::cout << "  Abyss tail ghost=0.95 -> rms=" << darkTailSt.rms << ", centroid=" << darkTailSp.centroidHz << " Hz\n";
        check(darkTailSt.allFinite && darkTailSt.rms > 0.008f && darkTailSp.centroidHz < cleanTailSp.centroidHz * 0.92f,
              "Abyssal FDN sustains reverberant cavern tail and darkens/downward-shifts spectrum with Ghost Shift");
    }

    // -------------------------------------------------------------------------
    // Test 6: DRONE HOLD latch verification
    // -------------------------------------------------------------------------
    {
        dreadx::DreadEngine engine;
        engine.prepare(kSampleRate, kBlockSize);
        auto p = dreadx::getFactoryPresets()[7].params; // 08 Hurdy-Gurdy Folk Horror
        p.droneHold = true;
        engine.setParams(p);

        std::vector<float> L, R;
        renderSegment(engine, L, R, static_cast<int>(kSampleRate * 1.2));
        const auto holdSt = analyzeBuffer(L, R);
        check(holdSt.allFinite && holdSt.rms > 0.04f,
              "DRONE HOLD latch automatically sustains dark horror drone without held MIDI keys");
    }

    // -------------------------------------------------------------------------
    // Render Spine-Chilling Multi-Scene Film-Scoring Demo WAV
    // -------------------------------------------------------------------------
    {
        std::cout << "\nRendering multi-scene horror demo WAV -> " << demoPath << " ...\n";
        const auto& presets = dreadx::getFactoryPresets();
        dreadx::DreadEngine engine;
        engine.prepare(kSampleRate, kBlockSize);

        std::vector<float> demoL, demoR;
        demoL.reserve(static_cast<size_t>(kSampleRate * 26.0));
        demoR.reserve(static_cast<size_t>(kSampleRate * 26.0));

        // Scene 1 (0.0 - 6.0s): Waterphone Nightmare — eerie sloshing rods + CC1 Dread bloom
        {
            auto p = presets[0].params;
            p.dread = 0.20f;
            engine.setParams(p);
            engine.setModWheel(0.0f);
            engine.noteOn(50, 0.78f); // D3
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 2.2), [&](int s) {
                engine.setModWheel(0.45f * static_cast<float>(s) / static_cast<float>(kSampleRate * 2.2));
            });
            engine.noteOn(56, 0.85f); // Ab3 (tritone!)
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 2.4), [&](int s) {
                engine.setModWheel(0.45f + 0.45f * static_cast<float>(s) / static_cast<float>(kSampleRate * 2.4));
            });
            engine.allNotesOff();
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 1.4));
        }

        // Scene 2 (6.0 - 12.0s): Apprehension Engine Bow -> Metallic Jump-Scare Stinger
        {
            engine.reset();
            auto p = presets[1].params; // Apprehension Engine Bow
            p.dread = 0.35f;
            engine.setParams(p);
            engine.setModWheel(0.15f);
            engine.noteOn(38, 0.82f); // D2
            engine.noteOn(45, 0.65f); // A2
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 3.4), [&](int s) {
                engine.setModWheel(0.15f + 0.55f * static_cast<float>(s) / static_cast<float>(kSampleRate * 3.4));
            });
            // Sudden horror stinger!
            engine.setParams(presets[12].params); // 13 Metallic Jump-Scare Stinger
            engine.noteOn(61, 1.0f); // C#4 piercing dissonance
            engine.noteOn(62, 1.0f); // D4 minor-2nd clash
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 1.1));
            engine.allNotesOff();
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 1.5));
        }

        // Scene 3 (12.0 - 18.5s): Infinite Shepard Riser — relentless Nolan thriller tension climb
        {
            engine.reset();
            auto p = presets[3].params; // 04 Infinite Shepard Riser
            p.dread = 0.25f;
            engine.setParams(p);
            engine.setModWheel(0.0f);
            engine.noteOn(36, 0.85f); // C2
            engine.noteOn(42, 0.70f); // F#2 tritone
            const int riseSamples = static_cast<int>(kSampleRate * 5.2);
            renderSegment(engine, demoL, demoR, riseSamples, [&](int s) {
                const float t = static_cast<float>(s) / static_cast<float>(riseSamples);
                engine.setModWheel(t * 0.95f);
            });
            engine.allNotesOff();
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 1.3));
        }

        // Scene 4 (18.5 - 25.0s): Chernobyl Geiger Drone — radioactive crackle, infrasonic beats & dark fade
        {
            engine.reset();
            auto p = presets[2].params; // 03 Chernobyl Geiger Drone
            p.dread = 0.48f;
            engine.setParams(p);
            engine.setModWheel(0.25f);
            engine.noteOn(33, 0.88f); // A1 sub-seismic
            engine.noteOn(39, 0.72f); // Eb2 tritone
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 4.2), [&](int s) {
                const float t = static_cast<float>(s) / static_cast<float>(kSampleRate * 4.2);
                engine.setModWheel(0.25f + 0.60f * t);
            });
            engine.allNotesOff();
            renderSegment(engine, demoL, demoR, static_cast<int>(kSampleRate * 2.3));
        }

        const auto demoSt = analyzeBuffer(demoL, demoR);
        const bool wrote = writeStereoWav(juce::File::getCurrentWorkingDirectory().getChildFile(demoPath), demoL, demoR);
        std::cout << "  Demo WAV stats: duration=" << (static_cast<double>(demoL.size()) / kSampleRate)
                  << "s, peak=" << demoSt.peak
                  << ", rms=" << demoSt.rms
                  << ", finite=" << demoSt.allFinite << "\n";
        check(wrote && demoSt.allFinite && demoSt.peak <= 0.995f && demoSt.rms > 0.04f,
              "Multi-scene horror demo WAV rendered cleanly and is finite & clip-safe");
    }

    std::cout << "\n=== Verification Summary: " << (failures == 0 ? "ALL PASSED" : (std::to_string(failures) + " FAILED")) << " ===\n";
    return failures == 0 ? 0 : 1;
}
