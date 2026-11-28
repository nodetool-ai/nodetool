#include "synth/GuitarEngine.h"
#include "synth/GuitarPresets.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <vector>

namespace
{

constexpr double kSampleRate = 48000.0;

struct SignalStats
{
    bool allFinite = true;
    bool denormalFree = true;
    float peak = 0.0f;
    float rms = 0.0f;
};

SignalStats analyzeStereo(const std::vector<float>& L, const std::vector<float>& R)
{
    SignalStats st;
    double sumSq = 0.0;
    const size_t n = std::min(L.size(), R.size());
    for (size_t i = 0; i < n; ++i)
    {
        const float a = L[i];
        const float b = R[i];
        if (!std::isfinite(a) || !std::isfinite(b))
            st.allFinite = false;
        if ((a != 0.0f && std::abs(a) < 1.0e-30f) || (b != 0.0f && std::abs(b) < 1.0e-30f))
            st.denormalFree = false;
        st.peak = std::max(st.peak, std::max(std::abs(a), std::abs(b)));
        sumSq += 0.5 * (static_cast<double>(a) * a + static_cast<double>(b) * b);
    }
    st.rms = static_cast<float>(std::sqrt(sumSq / static_cast<double>(std::max<size_t>(1, n))));
    return st;
}

// Accurate parabolic-interpolated autocorrelation pitch estimator around expected frequency
double estimatePitchHz(const std::vector<float>& mono, double sr, double expectedHz)
{
    const size_t start = static_cast<size_t>(sr * 0.08); // Skip initial pluck transient
    const size_t winLen = static_cast<size_t>(sr * 0.14);
    if (start + winLen * 2 >= mono.size())
        return 0.0;

    const int minLag = std::max(8, static_cast<int>(std::floor(sr / (expectedHz * 1.35))));
    const int maxLag = std::min(static_cast<int>(winLen) - 2, static_cast<int>(std::ceil(sr / (expectedHz * 0.72))));

    // Normalized autocorrelation (NSDF / McLeod style)
    std::vector<double> nsdf(static_cast<size_t>(maxLag + 2), 0.0);
    int bestLag = minLag;
    double bestVal = -1.0e9;

    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double acf = 0.0;
        double energy = 0.0;
        for (size_t i = 0; i < winLen; ++i)
        {
            const double x0 = mono[start + i];
            const double x1 = mono[start + i + static_cast<size_t>(lag)];
            acf += x0 * x1;
            energy += x0 * x0 + x1 * x1;
        }
        const double val = (energy > 1.0e-12) ? (2.0 * acf / energy) : 0.0;
        nsdf[static_cast<size_t>(lag)] = val;
        if (val > bestVal)
        {
            bestVal = val;
            bestLag = lag;
        }
    }

    // Parabolic refinement around peak lag
    double refinedLag = static_cast<double>(bestLag);
    if (bestLag > minLag && bestLag < maxLag)
    {
        const double y0 = nsdf[static_cast<size_t>(bestLag - 1)];
        const double y1 = nsdf[static_cast<size_t>(bestLag)];
        const double y2 = nsdf[static_cast<size_t>(bestLag + 1)];
        const double denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if (std::abs(denom) > 1.0e-12)
            refinedLag += (y0 - y2) / denom;
    }

    return sr / std::max(1.0, refinedLag);
}

// Compute DFT spectral centroid in Hz
double computeSpectralCentroidHz(const std::vector<float>& mono, double sr, size_t offset, size_t fftN = 2048)
{
    if (offset + fftN > mono.size())
        return 0.0;

    double num = 0.0;
    double den = 0.0;
    const size_t halfN = fftN / 2;
    for (size_t k = 1; k < halfN; ++k)
    {
        const double freq = static_cast<double>(k) * sr / static_cast<double>(fftN);
        if (freq > 9000.0) break;
        double re = 0.0;
        double im = 0.0;
        const double wStep = guitarx::kTwoPi * static_cast<double>(k) / static_cast<double>(fftN);
        for (size_t n = 0; n < fftN; ++n)
        {
            const double win = 0.5 - 0.5 * std::cos(guitarx::kTwoPi * static_cast<double>(n) / static_cast<double>(fftN - 1));
            const double x = static_cast<double>(mono[offset + n]) * win;
            re += x * std::cos(wStep * static_cast<double>(n));
            im -= x * std::sin(wStep * static_cast<double>(n));
        }
        const double mag = std::sqrt(re * re + im * im);
        num += freq * mag;
        den += mag;
    }
    return (den > 1.0e-12) ? (num / den) : 0.0;
}

// High-frequency harmonic energy ratio (above 1.5*f0 vs fundamental) for amp overdrive verification
double computeHarmonicRatio(const std::vector<float>& mono, double sr, double f0, size_t offset, size_t N = 4096)
{
    if (offset + N > mono.size())
        return 0.0;

    auto goertzelMag = [&](double targetHz) -> double
    {
        double re = 0.0, im = 0.0;
        const double w = guitarx::kTwoPi * targetHz / sr;
        for (size_t n = 0; n < N; ++n)
        {
            const double win = 0.5 - 0.5 * std::cos(guitarx::kTwoPi * static_cast<double>(n) / static_cast<double>(N - 1));
            const double x = static_cast<double>(mono[offset + n]) * win;
            re += x * std::cos(w * static_cast<double>(n));
            im -= x * std::sin(w * static_cast<double>(n));
        }
        return std::sqrt(re * re + im * im);
    };

    const double fund = std::max(1.0e-9, goertzelMag(f0));
    double upper = 0.0;
    for (int h = 2; h <= 9; ++h)
        upper += goertzelMag(f0 * static_cast<double>(h));
    return upper / fund;
}

void renderEngine(guitarx::GuitarEngine& engine, std::vector<float>& outL, std::vector<float>& outR, int totalSamples)
{
    outL.resize(static_cast<size_t>(totalSamples), 0.0f);
    outR.resize(static_cast<size_t>(totalSamples), 0.0f);
    constexpr int kBlock = 256;
    for (int pos = 0; pos < totalSamples; pos += kBlock)
    {
        const int n = std::min(kBlock, totalSamples - pos);
        engine.processBlock(outL.data() + pos, outR.data() + pos, n);
    }
}

struct DemoEvent
{
    double timeSec;
    bool isNoteOn;
    int midiNote;
    float velocity;
};

void renderSection(std::vector<float>& mixL,
                   std::vector<float>& mixR,
                   int presetIdx,
                   double sectionStartSec,
                   double sectionDurSec,
                   const std::vector<DemoEvent>& events)
{
    guitarx::GuitarEngine engine;
    engine.prepare(kSampleRate);
    engine.setParameters(guitarx::getFactoryPresets()[static_cast<size_t>(presetIdx)].params);

    const int tailSamples = static_cast<int>(kSampleRate * 1.4);
    const int durSamples = static_cast<int>(kSampleRate * sectionDurSec) + tailSamples;
    const int startOffset = static_cast<int>(kSampleRate * sectionStartSec);

    std::vector<float> secL(static_cast<size_t>(durSamples), 0.0f);
    std::vector<float> secR(static_cast<size_t>(durSamples), 0.0f);

    // Sort events chronologically
    auto sorted = events;
    std::sort(sorted.begin(), sorted.end(), [](const DemoEvent& a, const DemoEvent& b) { return a.timeSec < b.timeSec; });

    size_t evIdx = 0;
    constexpr int kBlock = 64;
    for (int pos = 0; pos < durSamples; pos += kBlock)
    {
        const int n = std::min(kBlock, durSamples - pos);
        const double tEnd = static_cast<double>(pos + n) / kSampleRate;

        while (evIdx < sorted.size() && sorted[evIdx].timeSec < tEnd)
        {
            if (sorted[evIdx].isNoteOn)
                engine.noteOn(sorted[evIdx].midiNote, sorted[evIdx].velocity);
            else
                engine.noteOff(sorted[evIdx].midiNote);
            ++evIdx;
        }
        engine.processBlock(secL.data() + pos, secR.data() + pos, n);
    }

    // Fade out last 0.35s of tail gently and accumulate into master stereo track
    const int fadeLen = static_cast<int>(kSampleRate * 0.35);
    for (int i = 0; i < durSamples; ++i)
    {
        float fade = 1.0f;
        if (i > durSamples - fadeLen)
            fade = static_cast<float>(durSamples - i) / static_cast<float>(fadeLen);

        const size_t dst = static_cast<size_t>(startOffset + i);
        if (dst < mixL.size())
        {
            mixL[dst] += secL[static_cast<size_t>(i)] * fade;
            mixR[dst] += secR[static_cast<size_t>(i)] * fade;
        }
    }
}

} // namespace

int main(int argc, char** argv)
{
    int failures = 0;
    std::cout << "=== GUITARX Pure-DSP Verification Suite ===\n\n";

    // =========================================================================
    // TEST 1: All 16 Factory Presets Finite, Denormal-Free & Audible
    // =========================================================================
    std::cout << "[Test 1] Verifying all 16 factory presets...\n";
    const auto& presets = guitarx::getFactoryPresets();
    for (size_t i = 0; i < presets.size(); ++i)
    {
        guitarx::GuitarEngine engine;
        engine.prepare(kSampleRate);
        engine.setParameters(presets[i].params);

        // Strum a rich Em7 chord
        engine.noteOn(40, 0.85f); // E2
        engine.noteOn(47, 0.80f); // B2
        engine.noteOn(52, 0.82f); // E3
        engine.noteOn(55, 0.80f); // G3
        engine.noteOn(62, 0.78f); // D4

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(kSampleRate * 1.1));
        const auto st = analyzeStereo(L, R);

        const bool ok = st.allFinite && st.denormalFree && st.rms > 0.008f && st.peak > 0.03f && st.peak <= 1.05f;
        std::cout << "  Preset " << std::setw(2) << (i + 1) << " (" << presets[i].name << "): "
                  << "RMS=" << std::fixed << std::setprecision(4) << st.rms
                  << " Peak=" << st.peak
                  << (ok ? "  [PASS]" : "  [FAIL]") << "\n";
        if (!ok) ++failures;
    }

    // =========================================================================
    // TEST 2: Exact Concert Pitch Tuning Across All 6 Open Strings (E2..E4)
    // =========================================================================
    std::cout << "\n[Test 2] Exact pitch tuning verification across all 6 strings (E2, A2, D3, G3, B3, E4)...\n";
    static constexpr int kStringMidis[6] = { 40, 45, 50, 55, 59, 64 };
    static constexpr const char* kStringNames[6] = { "E2", "A2", "D3", "G3", "B3", "E4" };

    guitarx::GuitarParameters cleanDiParams;
    cleanDiParams.guitarBody = static_cast<int>(guitarx::GuitarBodyType::StratSingleCoil);
    cleanDiParams.pickupPos = static_cast<int>(guitarx::PickupPosition::Neck);
    cleanDiParams.playMode = static_cast<int>(guitarx::PlayMode::Pick);
    cleanDiParams.strumMs = 0.0f;
    cleanDiParams.guitarTone = 0.85f;
    cleanDiParams.ampModel = static_cast<int>(guitarx::AmpModelType::TwinClean);
    cleanDiParams.ampGain = 0.15f;
    cleanDiParams.cabModel = static_cast<int>(guitarx::CabModelType::DirectDI);
    cleanDiParams.tremEnabled = false;
    cleanDiParams.chorusEnabled = false;
    cleanDiParams.delayEnabled = false;
    cleanDiParams.reverbEnabled = false;

    for (int s = 0; s < 6; ++s)
    {
        guitarx::GuitarEngine engine;
        engine.prepare(kSampleRate);
        engine.setParameters(cleanDiParams);
        engine.noteOn(kStringMidis[s], 0.82f);

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(kSampleRate * 0.45));
        const double expectedHz = guitarx::midiToHz(kStringMidis[s]);
        const double measuredHz = estimatePitchHz(L, kSampleRate, expectedHz);
        const double centsErr = 1200.0 * std::log2(std::max(1.0, measuredHz) / expectedHz);
        const bool ok = std::abs(centsErr) < 5.0;

        std::cout << "  String " << (s + 1) << " (" << kStringNames[s] << "): "
                  << "expected=" << std::fixed << std::setprecision(2) << expectedHz << " Hz, "
                  << "measured=" << measuredHz << " Hz, "
                  << "err=" << std::showpos << centsErr << std::noshowpos << " cents"
                  << (ok ? "  [PASS]" : "  [FAIL]") << "\n";
        if (!ok) ++failures;
    }

    // =========================================================================
    // TEST 3: Pickup Position Spectral Difference (Neck Warmth vs Bridge Bite)
    // =========================================================================
    std::cout << "\n[Test 3] Pickup position spectral centroid (Neck warmth vs Bridge bite)...\n";
    auto measurePickupCentroid = [&](guitarx::PickupPosition pos) -> double
    {
        guitarx::GuitarEngine engine;
        engine.prepare(kSampleRate);
        auto p = cleanDiParams;
        p.pickupPos = static_cast<int>(pos);
        p.guitarTone = 0.95f;
        engine.setParameters(p);
        engine.noteOn(45, 0.85f); // A2

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(kSampleRate * 0.30));
        return computeSpectralCentroidHz(L, kSampleRate, static_cast<size_t>(kSampleRate * 0.03), 4096);
    };

    const double neckCentroid = measurePickupCentroid(guitarx::PickupPosition::Neck);
    const double bridgeCentroid = measurePickupCentroid(guitarx::PickupPosition::Bridge);
    const bool pickupOk = (bridgeCentroid > neckCentroid * 1.25);
    std::cout << "  Neck Centroid=" << std::fixed << std::setprecision(1) << neckCentroid << " Hz, "
              << "Bridge Centroid=" << bridgeCentroid << " Hz "
              << "(ratio=" << std::setprecision(2) << (bridgeCentroid / std::max(1.0, neckCentroid)) << "x)"
              << (pickupOk ? "  [PASS]" : "  [FAIL]") << "\n";
    if (!pickupOk) ++failures;

    // =========================================================================
    // TEST 4: Amp Drive Harmonic Enrichment (Twin Clean vs High-Gain Lead)
    // =========================================================================
    std::cout << "\n[Test 4] Tube Amp harmonic enrichment (Clean vs High-Gain Drive)...\n";
    auto measureAmpHarmonics = [&](guitarx::AmpModelType ampType, float gainVal) -> double
    {
        guitarx::GuitarEngine engine;
        engine.prepare(kSampleRate);
        auto p = cleanDiParams;
        p.ampModel = static_cast<int>(ampType);
        p.ampGain = gainVal;
        p.cabModel = static_cast<int>(guitarx::CabModelType::Closed4x12);
        engine.setParameters(p);
        engine.noteOn(50, 0.88f); // D3 (146.83 Hz)

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(kSampleRate * 0.35));
        return computeHarmonicRatio(L, kSampleRate, guitarx::midiToHz(50), static_cast<size_t>(kSampleRate * 0.06), 4096);
    };

    const double cleanHarm = measureAmpHarmonics(guitarx::AmpModelType::TwinClean, 0.12f);
    const double leadHarm  = measureAmpHarmonics(guitarx::AmpModelType::HighGainLead, 0.90f);
    const bool ampOk = (leadHarm > cleanHarm * 1.40);
    std::cout << "  Clean Harmonic Ratio=" << std::fixed << std::setprecision(3) << cleanHarm
              << ", High-Gain Ratio=" << leadHarm
              << (ampOk ? "  [PASS]" : "  [FAIL]") << "\n";
    if (!ampOk) ++failures;

    // =========================================================================
    // TEST 5: Swell Mode Smooth Attack Envelope (Zero Pick Spike)
    // =========================================================================
    std::cout << "\n[Test 5] Volume-Swell smooth onset envelope (Post-Rock attack verification)...\n";
    {
        guitarx::GuitarEngine engine;
        engine.prepare(kSampleRate);
        auto p = cleanDiParams;
        p.playMode = static_cast<int>(guitarx::PlayMode::Swell);
        p.swellMs = 600.0f;
        engine.setParameters(p);
        engine.noteOn(52, 0.85f); // E3
        engine.noteOn(59, 0.82f); // B3

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(kSampleRate * 0.85));

        auto windowRms = [&](double t0, double t1) -> double
        {
            const size_t i0 = static_cast<size_t>(t0 * kSampleRate);
            const size_t i1 = std::min(L.size(), static_cast<size_t>(t1 * kSampleRate));
            double sq = 0.0;
            for (size_t i = i0; i < i1; ++i)
                sq += static_cast<double>(L[i]) * L[i];
            return std::sqrt(sq / static_cast<double>(std::max<size_t>(1, i1 - i0)));
        };

        const double earlyRms  = windowRms(0.00, 0.06);
        const double midRms    = windowRms(0.22, 0.32);
        const double steadyRms = windowRms(0.50, 0.72);
        const bool swellOk = (steadyRms > earlyRms * 5.0) && (midRms > earlyRms * 2.0) && (steadyRms > 0.02);

        std::cout << "  Early (0-60ms) RMS=" << std::fixed << std::setprecision(5) << earlyRms
                  << ", Mid (220-320ms) RMS=" << midRms
                  << ", Steady (500-720ms) RMS=" << steadyRms
                  << (swellOk ? "  [PASS]" : "  [FAIL]") << "\n";
        if (!swellOk) ++failures;
    }

    // =========================================================================
    // DEMO WAV RENDERER: 4-Scene Film-Scoring Showcase (~19s stereo 48kHz WAV)
    // =========================================================================
    const juce::File wavFile = (argc > 1)
        ? juce::File(argv[1])
        : juce::File::getCurrentWorkingDirectory().getChildFile("guitarx_demo.wav");

    std::cout << "\n[Demo] Rendering multi-preset film-scoring demo WAV to: " << wavFile.getFullPathName() << "\n";

    constexpr double kTotalDemoSec = 19.5;
    const size_t totalSamples = static_cast<size_t>(kSampleRate * kTotalDemoSec);
    std::vector<float> mixL(totalSamples, 0.0f);
    std::vector<float> mixR(totalSamples, 0.0f);

    // Scene 1 (0.0s .. 4.6s): Preset 01 - Spaghetti Western Twang (Desert twang melody + Em triad)
    {
        std::vector<DemoEvent> ev;
        auto addNote = [&](double t, double dur, int note, float vel)
        {
            ev.push_back({ t, true, note, vel });
            ev.push_back({ t + dur, false, note, 0.0f });
        };
        addNote(0.10, 0.45, 40, 0.90f); // E2
        addNote(0.55, 0.30, 43, 0.82f); // G2
        addNote(0.85, 0.35, 47, 0.85f); // B2
        addNote(1.20, 0.95, 52, 0.92f); // E3 (twang ring with tremolo!)
        addNote(2.25, 0.35, 50, 0.84f); // D3
        addNote(2.60, 0.35, 47, 0.82f); // B2
        addNote(2.95, 1.35, 40, 0.88f); // E2 chord
        addNote(2.95, 1.35, 47, 0.78f); // B2
        addNote(2.95, 1.35, 52, 0.80f); // E3
        addNote(2.95, 1.35, 55, 0.78f); // G3
        renderSection(mixL, mixR, 0, 0.0, 4.5, ev);
    }

    // Scene 2 (4.6s .. 9.8s): Preset 02 - Post-Rock Shimmer Swell (Em9 -> Cmaj7 ambient swells)
    {
        std::vector<DemoEvent> ev;
        auto addChord = [&](double t, double dur, std::initializer_list<int> notes, float vel)
        {
            for (int n : notes)
            {
                ev.push_back({ t, true, n, vel });
                ev.push_back({ t + dur, false, n, 0.0f });
            }
        };
        addChord(0.15, 2.25, { 40, 47, 54, 59, 67 }, 0.82f); // Em9
        addChord(2.55, 2.40, { 48, 55, 59, 64, 67 }, 0.84f); // Cmaj7
        renderSection(mixL, mixR, 1, 4.6, 5.2, ev);
    }

    // Scene 3 (9.8s .. 14.0s): Preset 03 - Noir Midnight Archtop (Smoky jazz fingerstyle Dm9 -> G13 -> Cmaj9)
    {
        std::vector<DemoEvent> ev;
        auto addChord = [&](double t, double dur, std::initializer_list<int> notes, float vel)
        {
            for (int n : notes)
            {
                ev.push_back({ t, true, n, vel });
                ev.push_back({ t + dur, false, n, 0.0f });
            }
        };
        addChord(0.10, 1.15, { 50, 53, 57, 60, 64 }, 0.78f); // Dm9
        addChord(1.35, 1.15, { 43, 53, 59, 64, 69 }, 0.76f); // G13
        addChord(2.60, 1.40, { 48, 52, 59, 62, 67 }, 0.80f); // Cmaj9
        renderSection(mixL, mixR, 2, 9.8, 4.2, ev);
    }

    // Scene 4 (14.0s .. 18.4s): Preset 08 - British Plexi Anthem (Rock power chords + singing lead!)
    {
        std::vector<DemoEvent> ev;
        auto addChord = [&](double t, double dur, std::initializer_list<int> notes, float vel)
        {
            for (int n : notes)
            {
                ev.push_back({ t, true, n, vel });
                ev.push_back({ t + dur, false, n, 0.0f });
            }
        };
        addChord(0.10, 0.70, { 40, 47, 52 }, 0.92f); // E5
        addChord(0.85, 0.70, { 43, 50, 55 }, 0.90f); // G5
        addChord(1.60, 0.70, { 45, 52, 57 }, 0.92f); // A5
        addChord(2.35, 1.65, { 40, 47, 52, 64 }, 0.95f); // E5 + singing high E4
        renderSection(mixL, mixR, 7, 14.0, 4.2, ev);
    }

    // Soft master normalize to -1.2 dBFS ceiling
    float maxAbs = 0.0f;
    for (size_t i = 0; i < totalSamples; ++i)
        maxAbs = std::max(maxAbs, std::max(std::abs(mixL[i]), std::abs(mixR[i])));
    const float norm = (maxAbs > 0.001f) ? (0.87f / maxAbs) : 1.0f;

    juce::AudioBuffer<float> wavBuf(2, static_cast<int>(totalSamples));
    for (size_t i = 0; i < totalSamples; ++i)
    {
        wavBuf.setSample(0, static_cast<int>(i), mixL[i] * norm);
        wavBuf.setSample(1, static_cast<int>(i), mixR[i] * norm);
    }

    wavFile.getParentDirectory().createDirectory();
    wavFile.deleteFile();
    juce::WavAudioFormat wavFormat;
    if (auto outStream = std::unique_ptr<juce::FileOutputStream>(wavFile.createOutputStream()))
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wavFormat.createWriterFor(outStream.get(), kSampleRate, 2, 24, {}, 0)))
        {
            outStream.release();
            writer->writeFromAudioSampleBuffer(wavBuf, 0, wavBuf.getNumSamples());
            std::cout << "  Demo WAV written successfully (" << std::fixed << std::setprecision(1)
                      << kTotalDemoSec << "s, 48kHz 24-bit stereo, peak=" << std::setprecision(3) << (maxAbs * norm) << ")\n";
        }
        else
        {
            std::cerr << "  Failed to create WAV writer!\n";
            ++failures;
        }
    }
    else
    {
        std::cerr << "  Failed to open output stream for WAV!\n";
        ++failures;
    }

    std::cout << "\n=== Verification Summary: " << (failures == 0 ? "ALL TESTS PASSED" : (std::to_string(failures) + " FAILED")) << " ===\n";
    return failures == 0 ? 0 : 1;
}
