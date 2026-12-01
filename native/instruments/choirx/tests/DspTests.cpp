#include "synth/ChoirPresets.h"
#include "synth/ChoirSynth.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

namespace
{

constexpr double kSampleRate = 48000.0;

struct SignalStats
{
    float peak = 0.0f;
    float rms = 0.0f;
    float sideRms = 0.0f;
    float midRms = 0.0f;
    bool allFinite = true;
};

SignalStats renderBlock(choirx::ChoirSynth& synth,
                        const std::vector<int>& notes,
                        double holdSec,
                        double tailSec,
                        std::vector<float>* outMono = nullptr)
{
    const int holdSamples = static_cast<int>(holdSec * kSampleRate);
    const int tailSamples = static_cast<int>(tailSec * kSampleRate);
    const int totalSamples = holdSamples + tailSamples;

    for (int n : notes)
        synth.noteOn(n, 0.85f);

    double sumSq = 0.0;
    double midSq = 0.0;
    double sideSq = 0.0;
    SignalStats st;

    if (outMono)
        outMono->reserve(static_cast<size_t>(totalSamples));

    for (int i = 0; i < totalSamples; ++i)
    {
        if (i == holdSamples)
        {
            for (int n : notes)
                synth.noteOff(n);
        }

        float l = 0.0f, r = 0.0f;
        synth.processSample(l, r);

        if (!std::isfinite(l) || !std::isfinite(r))
            st.allFinite = false;

        st.peak = std::max(st.peak, std::max(std::abs(l), std::abs(r)));
        sumSq += 0.5 * (static_cast<double>(l) * l + static_cast<double>(r) * r);
        const double mid = 0.5 * (static_cast<double>(l) + r);
        const double side = 0.5 * (static_cast<double>(l) - r);
        midSq += mid * mid;
        sideSq += side * side;

        if (outMono)
            outMono->push_back(static_cast<float>(mid));
    }

    st.rms = static_cast<float>(std::sqrt(sumSq / std::max(1, totalSamples)));
    st.midRms = static_cast<float>(std::sqrt(midSq / std::max(1, totalSamples)));
    st.sideRms = static_cast<float>(std::sqrt(sideSq / std::max(1, totalSamples)));
    return st;
}

// Measure fundamental pitch via normalized autocorrelation on steady-state window
double estimatePitchHz(const std::vector<float>& mono, double minHz, double maxHz)
{
    const size_t start = std::min(mono.size() / 3, static_cast<size_t>(kSampleRate * 0.25));
    const size_t win = std::min<size_t>(4096, mono.size() > start ? mono.size() - start : 0);
    if (win < 1024) return 0.0;

    const int minLag = std::max(8, static_cast<int>(kSampleRate / maxHz));
    const int maxLag = std::min(static_cast<int>(win / 2), static_cast<int>(kSampleRate / minHz));

    int bestLag = minLag;
    double bestCorr = -1.0;

    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double num = 0.0, d1 = 0.0, d2 = 0.0;
        const size_t n = win - static_cast<size_t>(lag);
        for (size_t i = 0; i < n; ++i)
        {
            const double a = mono[start + i];
            const double b = mono[start + i + static_cast<size_t>(lag)];
            num += a * b;
            d1 += a * a;
            d2 += b * b;
        }
        const double corr = num / std::sqrt(std::max(1.0e-12, d1 * d2));
        if (corr > bestCorr)
        {
            bestCorr = corr;
            bestLag = lag;
        }
    }

    return kSampleRate / static_cast<double>(bestLag);
}

// Compute FFT power spectrum magnitudes (linear power) on a 4096-point Hann window
std::vector<double> computePowerSpectrum(const std::vector<float>& mono)
{
    constexpr int kOrder = 12; // 4096
    constexpr int kSize = 1 << kOrder;
    juce::dsp::FFT fft(kOrder);

    std::vector<float> buf(static_cast<size_t>(kSize * 2), 0.0f);
    const size_t start = std::min(mono.size() / 3, static_cast<size_t>(kSampleRate * 0.28));
    for (int i = 0; i < kSize; ++i)
    {
        const size_t idx = start + static_cast<size_t>(i);
        const float w = 0.5f * (1.0f - std::cos(6.2831853f * static_cast<float>(i) / static_cast<float>(kSize - 1)));
        buf[static_cast<size_t>(i)] = (idx < mono.size()) ? (mono[idx] * w) : 0.0f;
    }

    fft.performFrequencyOnlyForwardTransform(buf.data());
    std::vector<double> power(static_cast<size_t>(kSize / 2), 0.0);
    for (size_t k = 0; k < power.size(); ++k)
        power[k] = static_cast<double>(buf[k]) * static_cast<double>(buf[k]);
    return power;
}

double bandEnergy(const std::vector<double>& power, double hzLo, double hzHi)
{
    const double binHz = kSampleRate / static_cast<double>(power.size() * 2);
    const size_t k0 = std::clamp(static_cast<size_t>(std::floor(hzLo / binHz)), size_t(1), power.size() - 1);
    const size_t k1 = std::clamp(static_cast<size_t>(std::ceil(hzHi / binHz)), k0, power.size() - 1);
    double sum = 0.0;
    for (size_t k = k0; k <= k1; ++k)
        sum += power[k];
    return sum;
}

double spectralCentroid(const std::vector<double>& power, double hzLo = 80.0, double hzHi = 6500.0)
{
    const double binHz = kSampleRate / static_cast<double>(power.size() * 2);
    const size_t k0 = std::clamp(static_cast<size_t>(std::floor(hzLo / binHz)), size_t(1), power.size() - 1);
    const size_t k1 = std::clamp(static_cast<size_t>(std::ceil(hzHi / binHz)), k0, power.size() - 1);
    double num = 0.0, den = 0.0;
    for (size_t k = k0; k <= k1; ++k)
    {
        const double mag = std::sqrt(power[k]);
        num += (static_cast<double>(k) * binHz) * mag;
        den += mag;
    }
    return (den > 1.0e-12) ? (num / den) : 0.0;
}

double maxAutocorrPeak(const std::vector<float>& mono, double minHz, double maxHz)
{
    const size_t start = std::min(mono.size() / 3, static_cast<size_t>(kSampleRate * 0.25));
    const size_t win = std::min<size_t>(4096, mono.size() > start ? mono.size() - start : 0);
    const int minLag = std::max(8, static_cast<int>(kSampleRate / maxHz));
    const int maxLag = std::min(static_cast<int>(win / 2), static_cast<int>(kSampleRate / minHz));

    double bestCorr = 0.0;
    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double num = 0.0, d1 = 0.0, d2 = 0.0;
        const size_t n = win - static_cast<size_t>(lag);
        for (size_t i = 0; i < n; ++i)
        {
            const double a = mono[start + i];
            const double b = mono[start + i + static_cast<size_t>(lag)];
            num += a * b;
            d1 += a * a;
            d2 += b * b;
        }
        bestCorr = std::max(bestCorr, num / std::sqrt(std::max(1.0e-12, d1 * d2)));
    }
    return bestCorr;
}

void renderDemoWav(const juce::File& outFile)
{
    choirx::ChoirSynth synth;
    synth.prepare(kSampleRate);
    const auto& presets = choirx::getFactoryPresets();

    struct Segment
    {
        int presetIdx;
        double durSec;
        std::vector<int> notes;
        float startDyn;
        float endDyn;
    };

    const std::vector<Segment> segs = {
        { 0,  3.2, { 45, 52, 57, 60, 64 }, 0.58f, 0.88f }, // 01 Cathedral SATB Aah
        { 3,  3.2, { 43, 50, 55, 59, 62 }, 0.42f, 0.94f }, // 04 Vowel Swell (Oo->Ah)
        { 4,  2.8, { 69, 72, 74, 76 },     0.72f, 0.88f }, // 05 Solo Soprano Lament (sequential)
        { 6,  2.8, { 38, 45, 50 },         0.76f, 0.90f }, // 07 Dark Gregorian Basses
        { 7,  2.8, { 54, 55, 61, 62, 68 }, 0.65f, 0.92f }, // 08 Gothic Whisper Cluster
        { 10, 3.8, { 40, 47, 56, 59, 64 }, 0.60f, 0.88f }  // 11 Sci-Fi Celestial Shimmer
    };

    double totalSec = 0.0;
    for (const auto& s : segs) totalSec += s.durSec;
    totalSec += 1.6; // cathedral tail

    juce::AudioBuffer<float> buf(2, static_cast<int>(totalSec * kSampleRate));
    buf.clear();

    int writeIdx = 0;
    for (const auto& seg : segs)
    {
        synth.reset();
        auto p = presets[static_cast<size_t>(seg.presetIdx)].params;
        synth.setParams(p);

        const int segSamples = static_cast<int>(seg.durSec * kSampleRate);
        const int releaseAt = static_cast<int>(segSamples * 0.80);

        if (seg.presetIdx == 4) // Solo Soprano legato line
        {
            const int step = releaseAt / static_cast<int>(seg.notes.size());
            int curIdx = -1;
            for (int i = 0; i < segSamples; ++i)
            {
                const int targetIdx = (i < releaseAt) ? std::min(static_cast<int>(seg.notes.size()) - 1, i / step) : -1;
                if (targetIdx != curIdx)
                {
                    if (targetIdx >= 0) synth.noteOn(seg.notes[static_cast<size_t>(targetIdx)], 0.86f);
                    if (curIdx >= 0) synth.noteOff(seg.notes[static_cast<size_t>(curIdx)]);
                    curIdx = targetIdx;
                }
                const float u = static_cast<float>(i) / static_cast<float>(segSamples);
                synth.setModWheel(seg.startDyn + u * (seg.endDyn - seg.startDyn));
                float l = 0.0f, r = 0.0f;
                synth.processSample(l, r);
                if (writeIdx < buf.getNumSamples())
                {
                    buf.setSample(0, writeIdx, l);
                    buf.setSample(1, writeIdx, r);
                    ++writeIdx;
                }
            }
        }
        else
        {
            for (int n : seg.notes) synth.noteOn(n, 0.86f);
            for (int i = 0; i < segSamples; ++i)
            {
                if (i == releaseAt)
                    for (int n : seg.notes) synth.noteOff(n);
                const float u = static_cast<float>(i) / static_cast<float>(segSamples);
                synth.setModWheel(seg.startDyn + u * (seg.endDyn - seg.startDyn));
                float l = 0.0f, r = 0.0f;
                synth.processSample(l, r);
                if (writeIdx < buf.getNumSamples())
                {
                    buf.setSample(0, writeIdx, l);
                    buf.setSample(1, writeIdx, r);
                    ++writeIdx;
                }
            }
        }
    }

    // Tail fade
    while (writeIdx < buf.getNumSamples())
    {
        float l = 0.0f, r = 0.0f;
        synth.processSample(l, r);
        buf.setSample(0, writeIdx, l);
        buf.setSample(1, writeIdx, r);
        ++writeIdx;
    }

    outFile.deleteFile();
    juce::WavAudioFormat wav;
    if (auto stream = outFile.createOutputStream())
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wav.createWriterFor(stream.release(), kSampleRate, 2, 24, {}, 0)))
        {
            writer->writeFromAudioSampleBuffer(buf, 0, buf.getNumSamples());
        }
    }
}

} // namespace

int main(int argc, char** argv)
{
    int failures = 0;
    auto check = [&](bool cond, const std::string& msg) {
        if (cond)
            std::cout << "  [PASS] " << msg << "\n";
        else
        {
            std::cerr << "  [FAIL] " << msg << "\n";
            ++failures;
        }
    };

    std::cout << "=== CHOIRX Pure-DSP Verification Suite ===\n\n";

    // 1. All 16 Factory Presets: finite, denormal-free, audible, clip-safe
    std::cout << "[1] Testing all 16 Factory Presets...\n";
    const auto& presets = choirx::getFactoryPresets();
    for (size_t i = 0; i < presets.size(); ++i)
    {
        choirx::ChoirSynth synth;
        synth.prepare(kSampleRate);
        synth.setParams(presets[i].params);

        std::vector<int> chord = (presets[i].params.voiceType == choirx::VoiceSection::Bass)
                                     ? std::vector<int>{ 38, 45 }
                                 : (presets[i].params.legato)
                                     ? std::vector<int>{ 69 }
                                     : std::vector<int>{ 48, 55, 60, 64 };
        const auto st = renderBlock(synth, chord, 0.75, 0.35);

        std::ostringstream oss;
        oss << presets[i].number << " " << presets[i].name
            << " (rms=" << std::fixed << std::setprecision(4) << st.rms
            << ", peak=" << st.peak << ")";
        check(st.allFinite && st.rms > 0.01f && st.peak <= 1.0f, oss.str());
    }

    // 2. Pitch Tuning Accuracy across registers (A2 = 110 Hz, A3 = 220 Hz, A4 = 440 Hz)
    std::cout << "\n[2] Testing Pitch Tuning Accuracy (A2, A3, A4)...\n";
    struct PitchCase { int midi; double expectedHz; const char* name; };
    for (const auto& tc : std::vector<PitchCase>{ { 45, 110.0, "A2" }, { 57, 220.0, "A3" }, { 69, 440.0, "A4" } })
    {
        choirx::ChoirSynth synth;
        synth.prepare(kSampleRate);
        choirx::SynthParams p = presets[0].params;
        p.ensembleSizeIdx = 0; // Solo single singer, zero vibrato/spread for pure pitch check
        p.vibDepth = 0.0f;
        p.ensembleSpread = 0.0f;
        p.reverbMix = 0.0f;
        p.attack = 0.02f;
        p.breath = 0.02f;
        synth.setParams(p);

        std::vector<float> mono;
        renderBlock(synth, { tc.midi }, 0.60, 0.05, &mono);
        const double measured = estimatePitchHz(mono, tc.expectedHz * 0.75, tc.expectedHz * 1.35);
        const double centsErr = 1200.0 * std::log2(std::max(1.0, measured) / tc.expectedHz);
        std::ostringstream oss;
        oss << tc.name << ": expected " << tc.expectedHz << " Hz, measured "
            << std::fixed << std::setprecision(2) << measured << " Hz (err " << centsErr << " cents)";
        check(std::abs(centsErr) < 25.0, oss.str());
    }

    // 3. Distinct Acoustic Formant Spectral Peaks across Vowels (AH vs EE vs OO)
    std::cout << "\n[3] Testing Distinct Vowel Formant Spectra (AH vs EE vs OO)...\n";
    auto measureVowelSpec = [&](float vx, float vy) {
        choirx::ChoirSynth synth;
        synth.prepare(kSampleRate);
        choirx::SynthParams p = presets[0].params;
        p.voiceType = choirx::VoiceSection::Tenor;
        p.ensembleSizeIdx = 0;
        p.vibDepth = 0.0f;
        p.reverbMix = 0.0f;
        p.attack = 0.02f;
        p.effort = 0.85f;
        p.softness = 0.20f;
        p.vowelModDepth = 0.0f;
        p.vowelX = vx;
        p.vowelY = vy;
        synth.setParams(p);

        std::vector<float> mono;
        renderBlock(synth, { 50 }, 0.65, 0.05, &mono); // D3 (~146.8 Hz -> dense harmonics for crisp formant envelope)
        return computePowerSpectrum(mono);
    };

    const auto specOO = measureVowelSpec(0.0f, 0.0f);
    const auto specAH = measureVowelSpec(0.5f, 1.0f);
    const auto specEE = measureVowelSpec(1.0f, 0.0f);

    const double ooLowRatio = bandEnergy(specOO, 180.0, 520.0) / std::max(1.0e-12, bandEnergy(specOO, 180.0, 4200.0));
    const double ahMidRatio = bandEnergy(specAH, 520.0, 1450.0) / std::max(1.0e-12, bandEnergy(specAH, 180.0, 4200.0));
    const double eeHiRatio  = bandEnergy(specEE, 1750.0, 3400.0) / std::max(1.0e-12, bandEnergy(specEE, 180.0, 4200.0));
    const double ooHiRatio  = bandEnergy(specOO, 1750.0, 3400.0) / std::max(1.0e-12, bandEnergy(specOO, 180.0, 4200.0));

    check(ooLowRatio > 0.55, "OO vowel concentrates energy in low F1/F2 band (" + std::to_string(ooLowRatio) + ")");
    check(ahMidRatio > 0.45, "AH vowel projects strong F1/F2 open-throat energy (" + std::to_string(ahMidRatio) + ")");
    check(eeHiRatio > ooHiRatio * 3.0, "EE vowel has >3x brighter F2/F3 energy than OO (EE="
          + std::to_string(eeHiRatio) + " vs OO=" + std::to_string(ooHiRatio) + ")");

    // 4. Auto-SATB Register Formant Shift (Bass note vs Soprano note)
    std::cout << "\n[4] Testing Auto-SATB Register Formant Shift...\n";
    const auto fpBass = choirx::VowelDatabase::computeEffectiveFormants(0.5f, 1.0f, choirx::VoiceSection::AutoSATB, 40.0f, 0.0f, 0.7f);
    const auto fpSop  = choirx::VowelDatabase::computeEffectiveFormants(0.5f, 1.0f, choirx::VoiceSection::AutoSATB, 76.0f, 0.0f, 0.7f);
    check(fpSop.freqHz[0] > fpBass.freqHz[0] * 1.35f && fpSop.freqHz[1] > fpBass.freqHz[1] * 1.35f,
          "Auto-SATB shifts F1/F2 upward from Bass E2 (F1=" + std::to_string(int(fpBass.freqHz[0]))
          + "Hz, F2=" + std::to_string(int(fpBass.freqHz[1])) + "Hz) to Soprano E5 (F1="
          + std::to_string(int(fpSop.freqHz[0])) + "Hz, F2=" + std::to_string(int(fpSop.freqHz[1])) + "Hz)");

    // 5. Whisper Mode Unvoiced Breathiness & Ensemble Stereo Width Decorrelation
    std::cout << "\n[5] Testing Whisper Mode & Stereo Ensemble Decorrelation...\n";
    {
        choirx::ChoirSynth sVoiced, sWhisper;
        sVoiced.prepare(kSampleRate);
        sWhisper.prepare(kSampleRate);

        auto pv = presets[0].params;
        pv.ensembleSizeIdx = 0; pv.vibDepth = 0.0f; pv.reverbMix = 0.0f; pv.attack = 0.02f; pv.whisper = 0.0f;
        auto pw = pv;
        pw.whisper = 1.0f; pw.breath = 0.9f;

        sVoiced.setParams(pv);
        sWhisper.setParams(pw);
        std::vector<float> mVoiced, mWhisper;
        const auto stV = renderBlock(sVoiced, { 57 }, 0.65, 0.05, &mVoiced);
        const auto stW = renderBlock(sWhisper, { 57 }, 0.65, 0.05, &mWhisper);

        const double corrV = maxAutocorrPeak(mVoiced, 150.0, 300.0);
        const double corrW = maxAutocorrPeak(mWhisper, 150.0, 300.0);
        const double centV = spectralCentroid(computePowerSpectrum(mVoiced));
        const double centW = spectralCentroid(computePowerSpectrum(mWhisper));

        check(stW.rms > 0.01f && corrV > 0.75 && corrW < 0.40,
              "Whisper mode transitions from pitched periodic (r=" + std::to_string(corrV)
              + ") to unvoiced breathy turbulence (r=" + std::to_string(corrW) + ")");
        check(centW > centV * 1.15,
              "Whisper exhibits higher airy spectral centroid (" + std::to_string(int(centW))
              + " Hz vs voiced " + std::to_string(int(centV)) + " Hz)");
    }
    {
        choirx::ChoirSynth sSolo, sMass;
        sSolo.prepare(kSampleRate);
        sMass.prepare(kSampleRate);

        auto p1 = presets[0].params;
        p1.voiceType = choirx::VoiceSection::Tenor;
        p1.ensembleSizeIdx = 0; p1.stageWidth = 0.0f; p1.reverbMix = 0.0f; p1.attack = 0.04f;
        auto p8 = p1;
        p8.ensembleSizeIdx = 3; p8.stageWidth = 1.0f; p8.ensembleSpread = 0.85f;

        sSolo.setParams(p1);
        sMass.setParams(p8);
        const auto st1 = renderBlock(sSolo, { 60 }, 0.75, 0.1);
        const auto st8 = renderBlock(sMass, { 60 }, 0.75, 0.1);

        const float sideRatio1 = st1.sideRms / std::max(1.0e-6f, st1.midRms);
        const float sideRatio8 = st8.sideRms / std::max(1.0e-6f, st8.midRms);
        check(sideRatio8 > 0.30f && sideRatio8 > sideRatio1 * 5.0f,
              "8-singer Massive Ensemble creates rich stereo decorrelation (side/mid="
              + std::to_string(sideRatio8) + " vs Solo center=" + std::to_string(sideRatio1) + ")");
    }

    // 6. Render Multi-Preset Demo WAV
    const juce::File wavOut = (argc > 1)
                                  ? juce::File(argv[1])
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("choirx_demo.wav");
    std::cout << "\n[6] Rendering multi-preset demo WAV to: " << wavOut.getFullPathName() << "\n";
    renderDemoWav(wavOut);
    check(wavOut.existsAsFile() && wavOut.getSize() > 100000,
          "Demo WAV created (" + std::to_string(wavOut.getSize()) + " bytes)");

    std::cout << "\n=== Verification Complete: " << (failures == 0 ? "ALL PASSED" : std::to_string(failures) + " FAILED") << " ===\n";
    return failures == 0 ? 0 : 1;
}
