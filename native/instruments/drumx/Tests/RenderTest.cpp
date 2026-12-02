#include "DSP/DrumEngine.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

static void writeWav16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return;

    uint32_t numFrames = static_cast<uint32_t>(L.size());
    uint16_t numChannels = 2;
    uint16_t bitsPerSample = 16;
    uint32_t byteRate = sr * numChannels * (bitsPerSample / 8);
    uint16_t blockAlign = numChannels * (bitsPerSample / 8);
    uint32_t dataSize = numFrames * blockAlign;
    uint32_t chunkSize = 36 + dataSize;

    f.write("RIFF", 4);
    f.write(reinterpret_cast<const char*>(&chunkSize), 4);
    f.write("WAVE", 4);
    f.write("fmt ", 4);
    uint32_t sub1 = 16;
    uint16_t audioFmt = 1;
    f.write(reinterpret_cast<const char*>(&sub1), 4);
    f.write(reinterpret_cast<const char*>(&audioFmt), 2);
    f.write(reinterpret_cast<const char*>(&numChannels), 2);
    uint32_t sr32 = static_cast<uint32_t>(sr);
    f.write(reinterpret_cast<const char*>(&sr32), 4);
    f.write(reinterpret_cast<const char*>(&byteRate), 4);
    f.write(reinterpret_cast<const char*>(&blockAlign), 2);
    f.write(reinterpret_cast<const char*>(&bitsPerSample), 2);
    f.write("data", 4);
    f.write(reinterpret_cast<const char*>(&dataSize), 4);

    for (uint32_t i = 0; i < numFrames; ++i) {
        auto toS16 = [](float x) -> int16_t {
            float c = drumx::clampf(x, -1.0f, 1.0f);
            return static_cast<int16_t>(std::lrintf(c * 32767.0f));
        };
        int16_t sL = toS16(L[i]);
        int16_t sR = toS16(R[i]);
        f.write(reinterpret_cast<const char*>(&sL), 2);
        f.write(reinterpret_cast<const char*>(&sR), 2);
    }
}

struct AudioMetrics {
    float peak = 0.0f;
    float rms = 0.0f;
    float activeRms = 0.0f; // RMS of first 120ms hit window
    float crestDb = 0.0f;
    float clippedPct = 0.0f;
    float dcOffset = 0.0f;
    float lowEnergyRatio = 0.0f;
    float highEnergyRatio = 0.0f;
    bool hasNaN = false;
};

static AudioMetrics analyzeBuffer(const std::vector<float>& L, const std::vector<float>& R, float sr) {
    AudioMetrics m;
    double sumSq = 0.0;
    double activeSq = 0.0;
    double sum = 0.0;
    double lowSq = 0.0;
    double highSq = 0.0;
    size_t clipped = 0;
    size_t activeN = std::min<size_t>(L.size(), static_cast<size_t>(0.12f * sr));

    drumx::SvfFilter lp, hp;
    lp.setParams(drumx::SvfFilter::Type::LowPass, 150.0f, 0.707f, sr);
    hp.setParams(drumx::SvfFilter::Type::HighPass, 3000.0f, 0.707f, sr);

    for (size_t i = 0; i < L.size(); ++i) {
        if (!std::isfinite(L[i]) || !std::isfinite(R[i])) {
            m.hasNaN = true;
            continue;
        }
        float mono = 0.5f * (L[i] + R[i]);
        float p = std::max(std::fabs(L[i]), std::fabs(R[i]));
        if (p > 0.95f) ++clipped;
        m.peak = std::max(m.peak, p);
        sumSq += static_cast<double>(mono) * mono;
        if (i < activeN) activeSq += static_cast<double>(mono) * mono;
        sum += mono;

        float lo = lp.process(mono);
        float hi = hp.process(mono);
        lowSq += static_cast<double>(lo) * lo;
        highSq += static_cast<double>(hi) * hi;
    }

    double n = std::max<double>(1.0, static_cast<double>(L.size()));
    m.rms = static_cast<float>(std::sqrt(sumSq / n));
    m.activeRms = static_cast<float>(std::sqrt(activeSq / std::max<double>(1.0, static_cast<double>(activeN))));
    m.crestDb = drumx::gainToDb(m.peak) - drumx::gainToDb(m.activeRms);
    m.clippedPct = 100.0f * static_cast<float>(clipped) / static_cast<float>(n);
    m.dcOffset = static_cast<float>(sum / n);
    m.lowEnergyRatio = static_cast<float>(lowSq / std::max(sumSq, 1e-12));
    m.highEnergyRatio = static_cast<float>(highSq / std::max(sumSq, 1e-12));
    return m;
}

int main() {
    constexpr int kSr = 48000;
    drumx::DrumEngine engine;
    engine.prepare(static_cast<float>(kSr));

    std::cout << "=== DRUMX Physical Modeling DSP Verification ===\n";
    bool allOk = true;

    // 1. Test every single voice individually (Studio Maple kit)
    for (int v = 0; v < drumx::NumVoices; ++v) {
        engine.reset();
        engine.loadKitPreset(0);
        engine.setSequencerPlaying(false);

        int numSamples = kSr; // 1.0 second per voice hit
        std::vector<float> L(numSamples), R(numSamples);

        engine.triggerVoice(v, 0.95f);
        for (int i = 0; i < numSamples; ++i) {
            engine.processSample(L[i], R[i]);
        }

        auto m = analyzeBuffer(L, R, static_cast<float>(kSr));
        float peakDb = drumx::gainToDb(m.peak);

        std::cout << std::left << std::setw(10) << drumx::voiceName(v)
                  << " | Peak: " << std::fixed << std::setprecision(1) << std::setw(5) << peakDb << " dB"
                  << " | Crest: " << std::setw(4) << m.crestDb << " dB"
                  << " | Clip: " << std::setw(4) << m.clippedPct << "%"
                  << " | Lo: " << std::setw(4) << (m.lowEnergyRatio * 100.0f) << "%"
                  << " | Hi: " << std::setw(4) << (m.highEnergyRatio * 100.0f) << "%"
                  << (m.hasNaN ? " [FAIL: NaN]" : " [OK]") << "\n";

        if (m.hasNaN || m.peak < 0.1f || m.peak > 1.02f || std::fabs(m.dcOffset) > 0.02f) {
            allOk = false;
        }
    }

    // 2. Test hi-hat physical choke (OpenHat choked by ClosedHat after 120ms)
    {
        engine.reset();
        engine.loadKitPreset(0);
        int numSamples = kSr / 2;
        std::vector<float> L(numSamples), R(numSamples);
        engine.triggerVoice(drumx::OpenHat, 0.95f);
        int chokeSample = static_cast<int>(0.12f * kSr);
        for (int i = 0; i < numSamples; ++i) {
            if (i == chokeSample) engine.triggerVoice(drumx::ClosedHat, 0.85f);
            engine.processSample(L[i], R[i]);
        }
        auto m = analyzeBuffer(L, R, static_cast<float>(kSr));
        std::cout << "HH Choke   | Peak: " << std::fixed << std::setprecision(1) << drumx::gainToDb(m.peak)
                  << " dB" << (m.hasNaN ? " [FAIL]" : " [OK]") << "\n";
        if (m.hasNaN) allOk = false;
    }

    // 3. Render a full 4-bar groove demo WAV across Studio Maple + Bonham Room + Punchy Hip-Hop
    {
        engine.reset();
        engine.loadKitPreset(0);
        engine.loadPatternPreset(0);
        engine.setSequencerPlaying(true);

        int totalSamples = kSr * 8; // 8 seconds
        std::vector<float> L(totalSamples), R(totalSamples);
        for (int i = 0; i < totalSamples; ++i) {
            if (i == kSr * 4) {
                engine.loadKitPreset(3); // Switch to Punchy Hip-Hop halfway through
                engine.loadPatternPreset(1);
            }
            engine.processSample(L[i], R[i]);
        }

        auto m = analyzeBuffer(L, R, static_cast<float>(kSr));
        writeWav16("drumx_demo_groove.wav", L, R, kSr);
        std::cout << "Groove WAV | Peak: " << std::fixed << std::setprecision(1) << drumx::gainToDb(m.peak)
                  << " dB | RMS: " << drumx::gainToDb(m.rms)
                  << " dB | Low(<150Hz): " << (m.lowEnergyRatio * 100.0f)
                  << "% | High(>3kHz): " << (m.highEnergyRatio * 100.0f) << "% [SAVED drumx_demo_groove.wav]\n";
        if (m.hasNaN || m.peak > 1.02f) allOk = false;
    }

    return allOk ? 0 : 1;
}
