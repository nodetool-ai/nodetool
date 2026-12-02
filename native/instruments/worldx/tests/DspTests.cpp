#include "synth/WorldEngine.h"
#include "synth/WorldParameters.h"
#include "synth/WorldPresets.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

namespace
{

constexpr double kSampleRate = 48000.0;

struct SignalStats
{
    bool allFinite = true;
    bool hasDenormal = false;
    float peak = 0.0f;
    float rms = 0.0f;
};

SignalStats analyzeBuffer(const std::vector<float>& L, const std::vector<float>& R)
{
    SignalStats st;
    double sumSq = 0.0;
    const size_t n = std::min(L.size(), R.size());
    for (size_t i = 0; i < n; ++i)
    {
        for (float s : {L[i], R[i]})
        {
            if (!std::isfinite(s))
                st.allFinite = false;
            else if (s != 0.0f && std::abs(s) < 1.0e-30f)
                st.hasDenormal = true;
            const float a = std::abs(s);
            st.peak = std::max(st.peak, a);
            sumSq += static_cast<double>(s) * static_cast<double>(s);
        }
    }
    st.rms = static_cast<float>(std::sqrt(sumSq / std::max<size_t>(1, 2 * n)));
    return st;
}

// YIN fundamental frequency estimator with parabolic interpolation (highly accurate for acoustic waveforms)
float estimatePitchYin(const std::vector<float>& x, int startSample, int windowLen, float sr, float minHz, float maxHz)
{
    const int minLag = std::max(8, static_cast<int>(std::floor(sr / maxHz)));
    const int maxLag = std::min(windowLen / 2 - 2, static_cast<int>(std::ceil(sr / minHz)));
    if (maxLag <= minLag + 2 || startSample + windowLen >= static_cast<int>(x.size()))
        return 0.0f;

    std::vector<double> d(static_cast<size_t>(maxLag + 1), 0.0);
    for (int tau = 1; tau <= maxLag; ++tau)
    {
        double sum = 0.0;
        for (int j = 0; j < windowLen / 2; ++j)
        {
            const double diff = static_cast<double>(x[static_cast<size_t>(startSample + j)])
                              - static_cast<double>(x[static_cast<size_t>(startSample + j + tau)]);
            sum += diff * diff;
        }
        d[static_cast<size_t>(tau)] = sum;
    }

    // Cumulative mean normalized difference function (CMNDF)
    std::vector<double> cmnd(static_cast<size_t>(maxLag + 1), 1.0);
    double runningSum = 0.0;
    for (int tau = 1; tau <= maxLag; ++tau)
    {
        runningSum += d[static_cast<size_t>(tau)];
        cmnd[static_cast<size_t>(tau)] = (runningSum > 1.0e-12) ? (d[static_cast<size_t>(tau)] * tau / runningSum) : 1.0;
    }

    // Find first dip below threshold, else global minimum in [minLag, maxLag]
    int bestTau = minLag;
    double bestVal = 1e9;
    constexpr double kThreshold = 0.16;
    bool foundBelow = false;
    for (int tau = minLag; tau <= maxLag; ++tau)
    {
        if (cmnd[static_cast<size_t>(tau)] < kThreshold)
        {
            while (tau + 1 <= maxLag && cmnd[static_cast<size_t>(tau + 1)] < cmnd[static_cast<size_t>(tau)])
                ++tau;
            bestTau = tau;
            foundBelow = true;
            break;
        }
        if (cmnd[static_cast<size_t>(tau)] < bestVal)
        {
            bestVal = cmnd[static_cast<size_t>(tau)];
            bestTau = tau;
        }
    }
    (void)foundBelow;

    // Parabolic interpolation around bestTau
    double betterTau = static_cast<double>(bestTau);
    if (bestTau > minLag && bestTau < maxLag)
    {
        const double y0 = cmnd[static_cast<size_t>(bestTau - 1)];
        const double y1 = cmnd[static_cast<size_t>(bestTau)];
        const double y2 = cmnd[static_cast<size_t>(bestTau + 1)];
        const double denom = (2.0 * y1 - y2 - y0);
        if (std::abs(denom) > 1.0e-12)
            betterTau += 0.5 * (y0 - y2) / denom;
    }

    return static_cast<float>(sr / betterTau);
}

// Compute spectral energy in a frequency band [fLo, fHi] via Hann-windowed DFT
double bandEnergy(const std::vector<float>& x, int start, int N, float sr, float fLo, float fHi)
{
    if (start + N > static_cast<int>(x.size()))
        return 0.0;

    const int kLo = std::max(1, static_cast<int>(std::floor(fLo * N / sr)));
    const int kHi = std::min(N / 2 - 1, static_cast<int>(std::ceil(fHi * N / sr)));
    double energy = 0.0;

    // Goertzel per bin
    for (int k = kLo; k <= kHi; ++k)
    {
        const double w = 2.0 * 3.14159265358979323846 * k / N;
        const double coeff = 2.0 * std::cos(w);
        double s0 = 0.0, s1 = 0.0, s2 = 0.0;
        for (int n = 0; n < N; ++n)
        {
            const double win = 0.5 * (1.0 - std::cos(2.0 * 3.14159265358979323846 * n / (N - 1)));
            s0 = static_cast<double>(x[static_cast<size_t>(start + n)]) * win + coeff * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        const double power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
        energy += std::max(0.0, power);
    }
    return energy;
}

std::vector<float> renderSingleDryNote(worldx::SynthParams p, int midiNote, float durSec, float vel = 0.85f)
{
    worldx::WorldEngine eng;
    eng.prepare(kSampleRate);
    // Dry, zero vibrato/drone for exact acoustic & pitch measurement
    p.reverbMix = 0.0f;
    p.echoMix = 0.0f;
    p.droneLevel = 0.0f;
    p.vibratoDepth = 0.0f;
    p.glideSec = 0.0f;
    p.masterGainDb = 0.0f;
    eng.setParams(p);

    const int total = static_cast<int>(durSec * kSampleRate);
    const int offSample = static_cast<int>(durSec * 0.82f * kSampleRate);
    std::vector<float> mono(static_cast<size_t>(total), 0.0f);

    eng.noteOn(midiNote, vel);
    for (int i = 0; i < total; ++i)
    {
        if (i == offSample)
            eng.noteOff(midiNote);
        float l = 0.0f, r = 0.0f;
        eng.processSample(l, r);
        mono[static_cast<size_t>(i)] = 0.5f * (l + r);
    }
    return mono;
}

bool renderCinemaDemoWav(const juce::File& outFile)
{
    worldx::WorldEngine eng;
    eng.prepare(kSampleRate);
    const auto& presets = worldx::getFactoryPresets();

    struct NoteEvent
    {
        double startSec;
        double durSec;
        int midi;
        float vel;
    };

    struct Act
    {
        const char* title;
        int presetIndex;
        double startSec;
        double endSec;
        std::vector<NoteEvent> notes;
    };

    // 5-Act Evocative World Cinema Suite (~36.5 seconds)
    const std::vector<Act> acts = {
        // Act I: Desert Duduk Lament (D Dorian, Dune/Gladiator mournful line)
        {
            "Act I: Desert Duduk Lament", 0, 0.0, 7.6,
            {
                {0.20, 1.50, 62, 0.82f}, // D4
                {1.65, 0.70, 65, 0.78f}, // F4
                {2.30, 1.15, 64, 0.84f}, // E4
                {3.40, 0.75, 62, 0.76f}, // D4
                {4.10, 0.90, 60, 0.72f}, // C4
                {4.95, 1.85, 62, 0.86f}  // D4 lament hold
            }
        },
        // Act II: Samurai Shakuhachi Wind (In-Sen scale with muraiki breath chiff)
        {
            "Act II: Samurai Shakuhachi Wind", 1, 7.6, 14.8,
            {
                {7.85, 1.35, 69, 0.88f}, // A4
                {9.15, 0.75, 67, 0.74f}, // G4
                {9.85, 1.25, 63, 0.85f}, // Eb4 (In-Sen b2)
                {11.05, 0.90, 62, 0.78f}, // D4
                {11.90, 1.95, 74, 0.92f}  // D5 overblow shimmer
            }
        },
        // Act III: Midnight Erhu Solo (Expressive legato singing violin-like cry)
        {
            "Act III: Midnight Erhu Solo", 2, 14.8, 22.0,
            {
                {15.00, 1.10, 69, 0.82f}, // A4
                {16.05, 0.85, 72, 0.88f}, // C5
                {16.85, 1.25, 76, 0.92f}, // E5
                {18.05, 0.70, 74, 0.84f}, // D5
                {18.70, 0.85, 72, 0.80f}, // C5
                {19.50, 1.75, 69, 0.86f}  // A4
            }
        },
        // Act IV: Damascus Oud & Varanasi Sitar Jawari (Middle Eastern -> Hindustani)
        {
            "Act IVa: Damascus Oud (Hijaz)", 3, 22.0, 26.2,
            {
                {22.15, 0.45, 50, 0.88f}, // D3
                {22.55, 0.40, 57, 0.82f}, // A3
                {22.90, 0.45, 58, 0.85f}, // Bb3
                {23.30, 0.55, 61, 0.90f}, // C#4 (Hijaz augmented 2nd)
                {23.80, 0.50, 62, 0.92f}, // D4
                {24.25, 0.45, 61, 0.80f}, // C#4
                {24.65, 1.15, 57, 0.85f}  // A3
            }
        },
        {
            "Act IVb: Varanasi Sitar Jawari", 6, 26.2, 30.8,
            {
                {26.35, 0.85, 50, 0.92f}, // D3 resonant jawari buzz
                {27.10, 0.55, 57, 0.86f}, // A3
                {27.60, 0.65, 63, 0.90f}, // Eb4
                {28.20, 0.70, 66, 0.88f}, // F#4
                {28.85, 1.45, 62, 0.94f}  // D4 + sympathetic taraf shimmer
            }
        },
        // Act V: Sherlock Cimbalom Tension (Hammered Dulcimer urgent ostinato)
        {
            "Act V: Sherlock Cimbalom Tension", 4, 30.8, 37.0,
            {
                {31.00, 0.45, 50, 0.90f},
                {31.22, 0.45, 57, 0.82f},
                {31.44, 0.45, 62, 0.88f},
                {31.66, 0.45, 65, 0.86f},
                {31.88, 0.45, 64, 0.84f},
                {32.10, 0.45, 62, 0.82f},
                {32.32, 0.45, 61, 0.92f},
                {32.54, 0.45, 57, 0.80f},
                {32.76, 0.55, 50, 0.94f},
                {32.98, 0.55, 62, 0.88f},
                {33.20, 0.55, 69, 0.92f},
                {33.42, 0.55, 70, 0.90f},
                {33.64, 0.55, 69, 0.86f},
                {33.86, 0.55, 65, 0.84f},
                {34.08, 0.55, 64, 0.88f},
                {34.30, 1.90, 50, 0.96f},
                {34.33, 1.90, 57, 0.90f},
                {34.36, 1.90, 62, 0.92f},
                {34.39, 1.90, 69, 0.94f}
            }
        }
    };

    const double totalSec = 37.2;
    const int totalSamples = static_cast<int>(totalSec * kSampleRate);
    juce::AudioBuffer<float> audio(2, totalSamples);
    audio.clear();

    struct ScheduledEvent
    {
        int samplePos;
        int type; // 0 = preset, 1 = noteOn, 2 = noteOff
        int a;
        float b;
    };

    std::vector<ScheduledEvent> events;
    for (const auto& act : acts)
    {
        events.push_back({static_cast<int>(act.startSec * kSampleRate), 0, act.presetIndex, 0.0f});
        for (const auto& n : act.notes)
        {
            events.push_back({static_cast<int>(n.startSec * kSampleRate), 1, n.midi, n.vel});
            events.push_back({static_cast<int>((n.startSec + n.durSec) * kSampleRate), 2, n.midi, 0.0f});
        }
    }
    std::stable_sort(events.begin(), events.end(), [](const ScheduledEvent& x, const ScheduledEvent& y)
    {
        return x.samplePos < y.samplePos;
    });

    size_t evIdx = 0;
    auto* ptrL = audio.getWritePointer(0);
    auto* ptrR = audio.getWritePointer(1);

    for (int s = 0; s < totalSamples; ++s)
    {
        while (evIdx < events.size() && events[evIdx].samplePos <= s)
        {
            const auto& e = events[evIdx++];
            if (e.type == 0)
            {
                eng.setParams(presets[static_cast<size_t>(e.a)].params);
            }
            else if (e.type == 1)
            {
                eng.noteOn(e.a, e.b);
            }
            else if (e.type == 2)
            {
                eng.noteOff(e.a);
            }
        }

        // Gentle expressive CC1 breath swell on wind/bowed acts
        const double tSec = static_cast<double>(s) / kSampleRate;
        const float swell = 0.55f + 0.35f * static_cast<float>(std::sin(tSec * 1.4));
        eng.setModWheel(swell);

        float l = 0.0f, r = 0.0f;
        eng.processSample(l, r);
        ptrL[s] = l;
        ptrR[s] = r;
    }

    // Smooth 150ms fade-out at end
    const int fadeLen = static_cast<int>(0.15 * kSampleRate);
    for (int i = 0; i < fadeLen; ++i)
    {
        const float g = static_cast<float>(fadeLen - i) / static_cast<float>(fadeLen);
        const int idx = totalSamples - fadeLen + i;
        ptrL[idx] *= g;
        ptrR[idx] *= g;
    }

    outFile.deleteFile();
    juce::WavAudioFormat wav;
    if (auto stream = std::unique_ptr<juce::FileOutputStream>(outFile.createOutputStream()))
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wav.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
        {
            stream.release();
            return writer->writeFromAudioSampleBuffer(audio, 0, totalSamples);
        }
    }
    return false;
}

} // namespace

int main(int argc, char** argv)
{
    int failures = 0;
    auto check = [&](bool cond, const std::string& msg)
    {
        if (cond)
            std::cout << "  [PASS] " << msg << "\n";
        else
        {
            std::cerr << "  [FAIL] " << msg << "\n";
            ++failures;
        }
    };

    std::cout << "=== WORLDX Pure-DSP Physical Modeling Verification Suite ===\n\n";

    // -------------------------------------------------------------------------
    // TEST 1: All 16 Factory Presets Finite, Denormal-Free, and Audible
    // -------------------------------------------------------------------------
    std::cout << "[1/5] Testing all 16 cinema factory presets...\n";
    const auto& presets = worldx::getFactoryPresets();
    for (int i = 0; i < worldx::kNumFactoryPresets; ++i)
    {
        worldx::WorldEngine eng;
        eng.prepare(kSampleRate);
        eng.setParams(presets[static_cast<size_t>(i)].params);

        const int N = static_cast<int>(0.9 * kSampleRate);
        std::vector<float> bufL(static_cast<size_t>(N)), bufR(static_cast<size_t>(N));
        eng.noteOn(62, 0.85f); // D4
        for (int s = 0; s < N; ++s)
        {
            if (s == N / 2)
                eng.noteOff(62);
            eng.processSample(bufL[static_cast<size_t>(s)], bufR[static_cast<size_t>(s)]);
        }

        const auto st = analyzeBuffer(bufL, bufR);
        const bool ok = st.allFinite && !st.hasDenormal && st.rms > 0.015f && st.peak <= 1.05f;
        std::ostringstream oss;
        oss << std::left << std::setw(32) << presets[static_cast<size_t>(i)].name
            << " RMS=" << std::fixed << std::setprecision(4) << st.rms
            << " Peak=" << st.peak;
        check(ok, oss.str());
    }

    // -------------------------------------------------------------------------
    // TEST 2: Exact Pitch Accuracy on 12-TET across all 6 Physical Engines
    // -------------------------------------------------------------------------
    std::cout << "\n[2/5] Testing 12-TET pitch accuracy across all 6 physical instrument engines...\n";
    struct PitchCase
    {
        worldx::InstrumentType inst;
        const char* name;
        int midiNote;
        float targetHz;
        float jawari;
    };

    const std::vector<PitchCase> pitchCases = {
        {worldx::InstrumentType::Duduk,      "Duduk (D4)",      62, 293.6648f, 0.25f},
        {worldx::InstrumentType::Shakuhachi, "Shakuhachi (A4)", 69, 440.0000f, 0.35f},
        {worldx::InstrumentType::Erhu,       "Erhu (A4)",       69, 440.0000f, 0.30f},
        {worldx::InstrumentType::Oud,        "Oud (D4)",        62, 293.6648f, 0.20f},
        {worldx::InstrumentType::KotoSitar,  "Koto (D4)",       62, 293.6648f, 0.10f},
        {worldx::InstrumentType::KotoSitar,  "Sitar (D4)",      62, 293.6648f, 0.78f},
        {worldx::InstrumentType::Cimbalom,   "Cimbalom (A4)",   69, 440.0000f, 0.35f}
    };

    for (const auto& tc : pitchCases)
    {
        worldx::SynthParams p;
        p.instrument = tc.inst;
        p.scale = worldx::dsp::ScaleType::Equal12TET;
        p.rootNote = 0;
        p.expression = 0.80f;
        p.exciter = 0.60f;
        p.bodyRes = 0.70f;
        p.jawari = tc.jawari;
        p.sympathetic = 0.0f; // isolate fundamental string/bore for pure pitch check

        auto sig = renderSingleDryNote(p, tc.midiNote, 1.0f, 0.85f);
        // Analyze steady portion [0.22s .. 0.45s] after attack scoop has settled
        const float estHz = estimatePitchYin(sig, static_cast<int>(0.22 * kSampleRate), 4096,
                                             static_cast<float>(kSampleRate), tc.targetHz * 0.65f, tc.targetHz * 1.45f);
        const float centsErr = 1200.0f * std::log2(std::max(1.0f, estHz) / tc.targetHz);

        std::ostringstream oss;
        oss << std::left << std::setw(20) << tc.name
            << " target=" << std::fixed << std::setprecision(2) << tc.targetHz << " Hz"
            << " measured=" << estHz << " Hz"
            << " (" << (centsErr >= 0 ? "+" : "") << centsErr << " cents)";
        check(std::abs(centsErr) < 25.0f, oss.str());
    }

    // -------------------------------------------------------------------------
    // TEST 3: Distinct Acoustic Spectral Signatures Across Instruments
    // -------------------------------------------------------------------------
    std::cout << "\n[3/5] Verifying distinct acoustic spectral signatures...\n";
    {
        // Duduk (warm low-mid formants < 1800 Hz) vs Shakuhachi (breathy muraiki chiff > 2200 Hz)
        worldx::SynthParams dudukP;
        dudukP.instrument = worldx::InstrumentType::Duduk;
        dudukP.scale = worldx::dsp::ScaleType::Equal12TET;
        dudukP.expression = 0.80f; dudukP.exciter = 0.50f; dudukP.bodyRes = 0.85f; dudukP.jawari = 0.30f;

        worldx::SynthParams shakuP;
        shakuP.instrument = worldx::InstrumentType::Shakuhachi;
        shakuP.scale = worldx::dsp::ScaleType::Equal12TET;
        shakuP.expression = 0.82f; shakuP.exciter = 0.65f; shakuP.bodyRes = 0.65f; shakuP.jawari = 0.88f;

        auto dudukSig = renderSingleDryNote(dudukP, 62, 0.85f, 0.85f);
        auto shakuSig = renderSingleDryNote(shakuP, 62, 0.85f, 0.85f);

        const int start = static_cast<int>(0.05 * kSampleRate);
        const int N = 4096;
        const double dudukLow = bandEnergy(dudukSig, start, N, static_cast<float>(kSampleRate), 200.f, 1600.f);
        const double dudukHi  = bandEnergy(dudukSig, start, N, static_cast<float>(kSampleRate), 2200.f, 7000.f);
        const double dudukWarmRatio = dudukLow / std::max(1.0e-9, dudukLow + dudukHi);

        const double shakuLow = bandEnergy(shakuSig, start, N, static_cast<float>(kSampleRate), 200.f, 1600.f);
        const double shakuHi  = bandEnergy(shakuSig, start, N, static_cast<float>(kSampleRate), 2200.f, 7000.f);
        const double shakuAirRatio = shakuHi / std::max(1.0e-9, shakuLow + shakuHi);
        const double dudukAirRatio = dudukHi / std::max(1.0e-9, dudukLow + dudukHi);

        std::ostringstream oss1;
        oss1 << "Duduk warm low-mid formant dominance: " << std::fixed << std::setprecision(1)
             << (dudukWarmRatio * 100.0) << "% energy in 200-1600 Hz";
        check(dudukWarmRatio > 0.80, oss1.str());

        std::ostringstream oss2;
        oss2 << "Shakuhachi muraiki breath chiff (>2.2kHz): " << std::fixed << std::setprecision(2)
             << (shakuAirRatio * 100.0) << "% vs Duduk " << (dudukAirRatio * 100.0) << "%";
        check(shakuAirRatio > dudukAirRatio * 1.8 && shakuAirRatio > 0.04, oss2.str());

        // Erhu nasal vocal formant band (800-2500 Hz)
        worldx::SynthParams erhuP;
        erhuP.instrument = worldx::InstrumentType::Erhu;
        erhuP.scale = worldx::dsp::ScaleType::Equal12TET;
        erhuP.expression = 0.85f; erhuP.exciter = 0.62f; erhuP.bodyRes = 0.88f; erhuP.jawari = 0.45f;
        auto erhuSig = renderSingleDryNote(erhuP, 69, 0.85f, 0.85f);
        const double erhuFormant = bandEnergy(erhuSig, static_cast<int>(0.20 * kSampleRate), N,
                                              static_cast<float>(kSampleRate), 800.f, 2500.f);
        const double erhuTotal = bandEnergy(erhuSig, static_cast<int>(0.20 * kSampleRate), N,
                                            static_cast<float>(kSampleRate), 150.f, 7000.f);
        const double erhuFormantShare = erhuFormant / std::max(1.0e-9, erhuTotal);

        std::ostringstream oss3;
        oss3 << "Erhu python-skin nasal vocal formant (800-2500Hz) share: "
             << std::fixed << std::setprecision(1) << (erhuFormantShare * 100.0) << "%";
        check(erhuFormantShare > 0.30, oss3.str());

        // Sitar Jawari Buzz + Sympathetic Resonance vs Koto Silk String
        worldx::SynthParams kotoP;
        kotoP.instrument = worldx::InstrumentType::KotoSitar;
        kotoP.scale = worldx::dsp::ScaleType::Bhairav;
        kotoP.rootNote = 2;
        kotoP.expression = 0.82f; kotoP.exciter = 0.60f; kotoP.bodyRes = 0.78f;
        kotoP.jawari = 0.10f; kotoP.sympathetic = 0.0f;

        worldx::SynthParams sitarP = kotoP;
        sitarP.jawari = 0.92f; sitarP.sympathetic = 0.88f;

        auto kotoSig = renderSingleDryNote(kotoP, 62, 1.0f, 0.90f);
        auto sitarSig = renderSingleDryNote(sitarP, 62, 1.0f, 0.90f);

        const double kotoHi = bandEnergy(kotoSig, static_cast<int>(0.04 * kSampleRate), N,
                                         static_cast<float>(kSampleRate), 2000.f, 9000.f);
        const double kotoTot = bandEnergy(kotoSig, static_cast<int>(0.04 * kSampleRate), N,
                                          static_cast<float>(kSampleRate), 150.f, 9000.f);
        const double sitarHi = bandEnergy(sitarSig, static_cast<int>(0.04 * kSampleRate), N,
                                          static_cast<float>(kSampleRate), 2000.f, 9000.f);
        const double sitarTot = bandEnergy(sitarSig, static_cast<int>(0.04 * kSampleRate), N,
                                           static_cast<float>(kSampleRate), 150.f, 9000.f);

        const double kotoBright = kotoHi / std::max(1.0e-9, kotoTot);
        const double sitarBright = sitarHi / std::max(1.0e-9, sitarTot);

        std::ostringstream oss4;
        oss4 << "Sitar Jawari curved-bridge buzz (>2kHz): " << std::fixed << std::setprecision(1)
             << (sitarBright * 100.0) << "% vs Koto silk " << (kotoBright * 100.0) << "%";
        check(sitarBright > kotoBright * 1.6 && sitarBright > 0.20, oss4.str());

        // Cimbalom bright hammered metallic texture
        worldx::SynthParams cimbP;
        cimbP.instrument = worldx::InstrumentType::Cimbalom;
        cimbP.scale = worldx::dsp::ScaleType::Equal12TET;
        cimbP.expression = 0.85f; cimbP.exciter = 0.86f; cimbP.bodyRes = 0.76f; cimbP.jawari = 0.72f;
        auto cimbSig = renderSingleDryNote(cimbP, 62, 0.90f, 0.92f);
        const double cimbHi = bandEnergy(cimbSig, static_cast<int>(0.02 * kSampleRate), N,
                                         static_cast<float>(kSampleRate), 1500.f, 9000.f);
        const double cimbTot = bandEnergy(cimbSig, static_cast<int>(0.02 * kSampleRate), N,
                                          static_cast<float>(kSampleRate), 150.f, 9000.f);
        const double cimbBright = cimbHi / std::max(1.0e-9, cimbTot);

        std::ostringstream oss5;
        oss5 << "Cimbalom hammered metallic upper spectrum (>1.5kHz): "
             << std::fixed << std::setprecision(1) << (cimbBright * 100.0) << "%";
        check(cimbBright > 0.25, oss5.str());
    }

    // -------------------------------------------------------------------------
    // TEST 4: Microtonal Quarter-Tone Scale Shift Verification (Arabic Bayati)
    // -------------------------------------------------------------------------
    std::cout << "\n[4/5] Verifying microtonal quarter-tone maqam tuning (Bayati on D)...\n";
    {
        worldx::SynthParams p12;
        p12.instrument = worldx::InstrumentType::Oud;
        p12.scale = worldx::dsp::ScaleType::Equal12TET;
        p12.rootNote = 2; // D
        p12.jawari = 0.15f;

        worldx::SynthParams pBayati = p12;
        pBayati.scale = worldx::dsp::ScaleType::BayatiQuarterTone;

        // Play E4 (MIDI 64 = major 2nd above D -> lowered by 50 cents to neutral 2nd in Bayati!)
        auto sig12 = renderSingleDryNote(p12, 64, 0.85f, 0.88f);
        auto sigBay = renderSingleDryNote(pBayati, 64, 0.85f, 0.88f);

        const float f12 = estimatePitchYin(sig12, static_cast<int>(0.12 * kSampleRate), 4096,
                                           static_cast<float>(kSampleRate), 240.0f, 420.0f);
        const float fBay = estimatePitchYin(sigBay, static_cast<int>(0.12 * kSampleRate), 4096,
                                            static_cast<float>(kSampleRate), 240.0f, 420.0f);
        const float shiftCents = 1200.0f * std::log2(std::max(1.0f, fBay) / std::max(1.0f, f12));

        std::ostringstream oss;
        oss << "Bayati quarter-tone E4 (over D): 12-TET=" << std::fixed << std::setprecision(2) << f12
            << " Hz, Bayati=" << fBay << " Hz -> shift=" << shiftCents << " cents (expected ~ -50c)";
        check(std::abs(shiftCents - (-50.0f)) < 12.0f, oss.str());
    }

    // -------------------------------------------------------------------------
    // TEST 5: Multi-Instrument Cinema Demo WAV Rendering
    // -------------------------------------------------------------------------
    const juce::File demoFile = (argc > 1)
                                    ? juce::File(argv[1])
                                    : juce::File::getCurrentWorkingDirectory().getChildFile("worldx_demo.wav");
    std::cout << "\n[5/5] Rendering 5-act multi-instrument World Cinema demo WAV to "
              << demoFile.getFullPathName() << "...\n";
    const bool wavOk = renderCinemaDemoWav(demoFile);
    check(wavOk && demoFile.existsAsFile() && demoFile.getSize() > 1000000,
          "Demo WAV written (" + std::to_string(demoFile.getSize() / 1024) + " KB)");

    std::cout << "\n===========================================================\n";
    if (failures == 0)
    {
        std::cout << "ALL WORLDX PURE-DSP VERIFICATION TESTS PASSED!\n";
        return 0;
    }
    std::cerr << failures << " TEST(S) FAILED!\n";
    return 1;
}
