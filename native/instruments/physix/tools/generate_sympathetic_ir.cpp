// Offline 88-String Concert Grand Piano Sympathetic Harp IR Generator
// Synthesizes the stereo bridge-to-harp impulse response of all 88 open stiff strings
// (A0..C8) with Railsback stretch tuning, Euler-Bernoulli inharmonicity B(n),
// Kelvin-Voigt partial decay, and stereo harp panning.

#include "../src/dsp/PianoParameters.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace
{

void writeWavStereoFloat(const std::string& path,
                         const std::vector<float>& left,
                         const std::vector<float>& right,
                         int sampleRate)
{
    const uint32_t numFrames  = static_cast<uint32_t>(left.size());
    const uint16_t numChan    = 2;
    const uint16_t bitsPerSmp = 32;
    const uint32_t byteRate   = static_cast<uint32_t>(sampleRate) * numChan * (bitsPerSmp / 8);
    const uint16_t blockAlign = numChan * (bitsPerSmp / 8);
    const uint32_t dataSize   = numFrames * blockAlign;
    const uint32_t riffSize   = 36 + dataSize;

    std::ofstream out(path, std::ios::binary);
    auto w16 = [&](uint16_t v) { out.write(reinterpret_cast<const char*>(&v), 2); };
    auto w32 = [&](uint32_t v) { out.write(reinterpret_cast<const char*>(&v), 4); };

    out.write("RIFF", 4);
    w32(riffSize);
    out.write("WAVE", 4);

    out.write("fmt ", 4);
    w32(16);
    w16(3);
    w16(numChan);
    w32(static_cast<uint32_t>(sampleRate));
    w32(byteRate);
    w16(blockAlign);
    w16(bitsPerSmp);

    out.write("data", 4);
    w32(dataSize);

    for (uint32_t i = 0; i < numFrames; ++i)
    {
        out.write(reinterpret_cast<const char*>(&left[i]), 4);
        out.write(reinterpret_cast<const char*>(&right[i]), 4);
    }
}

struct Partial
{
    double zRe    = 0.0;
    double zIm    = 0.0;
    double rotRe  = 1.0;
    double rotIm  = 0.0;
    double panL   = 0.707;
    double panR   = 0.707;
};

} // namespace

int main(int argc, char** argv)
{
    const std::string outPath = (argc > 1) ? argv[1] : "/Users/mg/dev/physix/ir/piano_harp_sympathetic.wav";

    constexpr int    sampleRate  = 48000;
    constexpr double durationSec = 2.4;
    constexpr int    numSamples  = static_cast<int>(sampleRate * durationSec);
    constexpr double dt          = 1.0 / static_cast<double>(sampleRate);

    physix::PianoParams defaultParams;
    std::vector<Partial> partials;
    partials.reserve(2400);

    // Deterministic pseudo-random phase seed for natural incoherent harp shimmer
    uint32_t rng = 0x51A90F1Du;
    auto nextRand01 = [&]() -> double
    {
        rng = rng * 1664525u + 1013904223u;
        return static_cast<double>(rng & 0x00FFFFFFu) / static_cast<double>(0x01000000u);
    };

    // Populate stiff-string partials across all 88 keys (MIDI 21..108)
    for (int midi = 21; midi <= 108; ++midi)
    {
        const auto spec = physix::computePianoSpec(midi, defaultParams);
        const double f1 = spec.f0 / std::sqrt(1.0 + spec.B);

        const double keyNorm = static_cast<double>(midi - 21) / 87.0;
        const double pan     = 0.22 + 0.56 * keyNorm;
        const double panL    = std::cos(pan * 0.5 * physix::kPi);
        const double panR    = std::sin(pan * 0.5 * physix::kPi);

        // Couple up to 14 partials per string (up to 9.5 kHz)
        constexpr int maxHarm = 14;
        for (int k = 1; k <= maxHarm; ++k)
        {
            const double fk = static_cast<double>(k) * f1
                              * std::sqrt(1.0 + spec.B * static_cast<double>(k * k));
            if (fk > 9500.0 || fk < 26.0)
                break;

            // Sympathetic bridge coupling decays faster than directly struck strings
            const double betaK = (static_cast<double>(k) * physix::kPi) / spec.length;
            const double gamma = (spec.sigma0 * 1.45 + 0.65) + (spec.sigma1 * 1.6) * betaK * betaK;
            const double radius = std::exp(-gamma * dt);
            const double omega  = physix::kTwoPi * fk * dt;

            // Partial coupling weight: emphasizes fundamental & warm lower overtones
            const double amp = (1.0 / std::pow(static_cast<double>(k), 1.35))
                               * (0.65 + 0.35 * std::sin(keyNorm * physix::kPi));
            const double phase = physix::kTwoPi * nextRand01();

            Partial p;
            p.zRe   = amp * std::cos(phase);
            p.zIm   = amp * std::sin(phase);
            p.rotRe = radius * std::cos(omega);
            p.rotIm = radius * std::sin(omega);
            p.panL  = panL;
            p.panR  = panR;
            partials.push_back(p);
        }
    }

    std::cout << "88-String Sympathetic Harp IR: " << partials.size() << " stiff-string partials\n";

    std::vector<float> outL(static_cast<size_t>(numSamples), 0.0f);
    std::vector<float> outR(static_cast<size_t>(numSamples), 0.0f);

    // Gentle 8 ms attack bloom so the sympathetic harp swells naturally behind the direct attack
    const int attackSamples = static_cast<int>(0.008 * sampleRate);
    const int fadeSamples   = static_cast<int>(0.15 * sampleRate);

    double peak = 1.0e-12;
    for (int n = 0; n < numSamples; ++n)
    {
        double sumL = 0.0;
        double sumR = 0.0;

        for (auto& p : partials)
        {
            sumL += p.zRe * p.panL;
            sumR += p.zRe * p.panR;

            const double nextRe = p.zRe * p.rotRe - p.zIm * p.rotIm;
            const double nextIm = p.zRe * p.rotIm + p.zIm * p.rotRe;
            p.zRe = nextRe;
            p.zIm = nextIm;
        }

        double env = 1.0;
        if (n < attackSamples)
        {
            const double t = static_cast<double>(n) / static_cast<double>(attackSamples);
            env = 0.5 * (1.0 - std::cos(physix::kPi * t));
        }
        else if (n > numSamples - fadeSamples)
        {
            const double t = static_cast<double>(numSamples - n) / static_cast<double>(fadeSamples);
            env = 0.5 * (1.0 - std::cos(physix::kPi * t));
        }

        const double vL = sumL * env;
        const double vR = sumR * env;
        outL[static_cast<size_t>(n)] = static_cast<float>(vL);
        outR[static_cast<size_t>(n)] = static_cast<float>(vR);
        peak = std::max({ peak, std::abs(vL), std::abs(vR) });
    }

    const float norm = static_cast<float>(0.70 / peak);
    for (int n = 0; n < numSamples; ++n)
    {
        outL[static_cast<size_t>(n)] *= norm;
        outR[static_cast<size_t>(n)] *= norm;
    }

    writeWavStereoFloat(outPath, outL, outR, sampleRate);
    std::cout << "Wrote 88-String Sympathetic Harp IR (" << numSamples << " frames @ "
              << sampleRate << " Hz) to: " << outPath << "\n";
    return 0;
}
