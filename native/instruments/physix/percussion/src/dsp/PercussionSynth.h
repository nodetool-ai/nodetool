#pragma once

#include "NonlinearModalBody.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string_view>
#include <vector>

namespace physix_perc
{

struct PercPreset
{
    std::string_view name;
    PercGeometry     geometry       = PercGeometry::MarimbaBar;
    float            malletHardness = 0.42f;
    float            malletNonlin   = 2.20f;
    float            strikePosition = 0.25f;
    float            malletMass     = 0.45f;
    float            nonlinTension  = 0.22f;
    float            snareWireMix   = 0.00f;
    float            damping        = 0.35f;
    float            inharmonicWarp = 0.00f;
    float            resonatorMix   = 0.65f;
    float            motorRate      = 5.60f;
    float            roomMix        = 0.42f;
    float            masterGain     = 0.80f;
};

inline constexpr std::array<PercPreset, 6> kPercPresets = {{
    {
        "Concert Rosewood Marimba",
        PercGeometry::MarimbaBar,
        0.38f, 2.15f, 0.22f, 0.48f,
        0.10f, 0.00f, 0.38f, 0.00f,
        0.78f, 0.00f, 0.42f, 0.84f
    },
    {
        "Orchestral Timpani",
        PercGeometry::TimpaniMembrane,
        0.32f, 2.35f, 0.64f, 0.68f,
        0.62f, 0.00f, 0.28f, 0.00f,
        0.86f, 0.00f, 0.48f, 0.86f
    },
    {
        "Sympathetic Tam-Tam Gong",
        PercGeometry::VonKarmanPlate,
        0.48f, 2.65f, 0.46f, 0.78f,
        0.90f, 0.00f, 0.14f, 0.04f,
        0.45f, 0.00f, 0.62f, 0.82f
    },
    {
        "Jazz Vibraphone (Motor)",
        PercGeometry::VibraphoneBar,
        0.46f, 2.10f, 0.28f, 0.42f,
        0.08f, 0.00f, 0.16f, 0.00f,
        0.88f, 5.80f, 0.44f, 0.80f
    },
    {
        "Concert Snare Drum",
        PercGeometry::SnareDrum,
        0.82f, 2.85f, 0.36f, 0.24f,
        0.38f, 0.88f, 0.56f, 0.00f,
        0.52f, 0.00f, 0.34f, 0.85f
    },
    {
        "Cathedral Tubular Bells",
        PercGeometry::TubularBell,
        0.76f, 2.55f, 0.32f, 0.62f,
        0.16f, 0.00f, 0.12f, 0.00f,
        0.60f, 0.00f, 0.68f, 0.80f
    }
}};

struct PercTelemetry
{
    int                    activeVoices    = 0;
    int                    lastMidiNote    = 60;
    float                  energyLevel     = 0.0f;
    float                  pitchGlideCents = 0.0f;
    std::array<float, 24>  modeEnergies{};
    std::array<float, 128> scopeSamples{};
};

// 8-Channel Walsh-Hadamard Concert Hall FDN for Percussion Stage Acoustics
class PercussionHallFdn
{
public:
    static constexpr int kOrder = 8;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        static constexpr std::array<double, kOrder> kDelayMs = {
            19.7, 25.1, 31.3, 38.9, 46.1, 53.7, 61.9, 71.3
        };
        constexpr double targetRt60 = 1.95;

        for (size_t i = 0; i < kOrder; ++i)
        {
            const int smp = std::max(64, static_cast<int>(std::round(kDelayMs[i] * 0.001 * fs_)));
            delays_[i] = smp;
            buf_[i].assign(static_cast<size_t>(smp + 8), 0.0);
            writeIdx_[i] = 0;
            lpState_[i]  = 0.0;
            gain_[i]     = std::pow(10.0, -3.0 * (kDelayMs[i] * 0.001) / targetRt60);
            lpCoeff_[i]  = physix_rt::fdnLpFromRef48k(0.22 + 0.032 * static_cast<double>(i), fs_);
        }
        warmAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(7400.0, 0.42 * fs_) / fs_);
        reset();
    }

    void reset() noexcept
    {
        for (size_t i = 0; i < kOrder; ++i)
        {
            std::fill(buf_[i].begin(), buf_[i].end(), 0.0);
            writeIdx_[i] = 0;
            lpState_[i]  = 0.0;
        }
        warmL_ = 0.0;
        warmR_ = 0.0;
    }

    void process(double inL, double inR, double roomMix, double& outL, double& outR) noexcept
    {
        std::array<double, kOrder> x{};
        for (size_t i = 0; i < kOrder; ++i)
        {
            const int size = static_cast<int>(buf_[i].size());
            int rIdx = writeIdx_[i] - delays_[i];
            if (rIdx < 0) rIdx += size;
            const double d = buf_[i][static_cast<size_t>(rIdx)];
            lpState_[i] = physix_rt::flushDenormal((1.0 - lpCoeff_[i]) * d + lpCoeff_[i] * lpState_[i]);
            x[i] = lpState_[i] * gain_[i];
        }

        auto butterfly = [](double& a, double& b) noexcept
        {
            const double s = a + b;
            const double d = a - b;
            a = s;
            b = d;
        };
        for (size_t i = 0; i < 8; i += 2) butterfly(x[i], x[i + 1]);
        for (size_t i = 0; i < 8; i += 4)
        {
            butterfly(x[i], x[i + 2]);
            butterfly(x[i + 1], x[i + 3]);
        }
        for (size_t i = 0; i < 4; ++i) butterfly(x[i], x[i + 4]);

        constexpr double kNorm = 0.35355339059327376; // 1 / sqrt(8)
        double hallL = 0.0;
        double hallR = 0.0;

        for (size_t i = 0; i < kOrder; ++i)
        {
            const double mixed = x[i] * kNorm;
            const double sign  = (i & 1) ? -1.0 : 1.0;
            const double feed  = ((i < 4) ? inL : inR) * 0.36 * sign;
            buf_[i][static_cast<size_t>(writeIdx_[i])] = mixed + feed;
            if (++writeIdx_[i] >= static_cast<int>(buf_[i].size()))
                writeIdx_[i] = 0;

            if (i < 4) hallL += mixed * sign;
            else       hallR += mixed * sign;
        }

        warmL_ = physix_rt::flushDenormal(warmL_ + warmAlpha_ * (hallL - warmL_));
        warmR_ = physix_rt::flushDenormal(warmR_ + warmAlpha_ * (hallR - warmR_));

        outL = inL + roomMix * warmL_ * 0.62;
        outR = inR + roomMix * warmR_ * 0.62;
    }

private:
    double fs_        = 48000.0;
    double warmAlpha_ = 0.4;
    double warmL_     = 0.0;
    double warmR_     = 0.0;

    std::array<std::vector<double>, kOrder> buf_{};
    std::array<int, kOrder>                 delays_{};
    std::array<int, kOrder>                 writeIdx_{};
    std::array<double, kOrder>              gain_{};
    std::array<double, kOrder>              lpState_{};
    std::array<double, kOrder>              lpCoeff_{};
};

// 12-Voice Polyphonic Percussion Synthesizer + 8-Channel Concert Hall FDN
class PercussionSynth
{
public:
    static constexpr int kMaxVoices = 12;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        for (size_t i = 0; i < kMaxVoices; ++i)
            voices_[i].body.prepare(fs_, 0x2468ACE1u ^ static_cast<uint32_t>(i * 2654435761u));
        hall_.prepare(fs_);
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices_)
        {
            v.age = 0;
            v.pan = 0.5;
            v.body.reset();
        }
        hall_.reset();
        scopeRing_.fill(0.0f);
        scopeIdx_     = 0;
        lastVoiceIdx_ = 0;
        lastMidiNote_ = 60;
    }

    void setParameters(const PercParams& p) noexcept
    {
        const bool liveChange =
            std::abs(p.damping - params_.damping) > 1.0e-4 ||
            std::abs(p.inharmonicWarp - params_.inharmonicWarp) > 1.0e-4;
        params_ = p;
        if (liveChange)
        {
            for (auto& v : voices_)
                if (v.body.isActive())
                    v.body.updateLiveParams(params_);
        }
    }

    void noteOn(int midiNote, double velocity01) noexcept
    {
        int idx = -1;
        // Prefer an inactive voice first so rapid mallet rolls ring naturally without cutting off!
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (!voices_[static_cast<size_t>(i)].body.isActive())
            {
                idx = i;
                break;
            }
        }
        // Otherwise steal the oldest voice (or lowest-energy voice)
        if (idx < 0)
        {
            uint64_t oldest = 0;
            idx = 0;
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (voices_[static_cast<size_t>(i)].age >= oldest)
                {
                    oldest = voices_[static_cast<size_t>(i)].age;
                    idx = i;
                }
            }
        }

        auto& v = voices_[static_cast<size_t>(idx)];
        v.age = 0;
        // Stereophonic percussion stage placement: low bars/kettle left -> high bars/chimes right
        const double normNote = std::clamp((static_cast<double>(midiNote) - 36.0) / 48.0, 0.0, 1.0);
        v.pan  = 0.24 + 0.52 * normNote;
        v.panL = std::cos(v.pan * 0.5 * kPi);
        v.panR = std::sin(v.pan * 0.5 * kPi);
        v.body.trigger(midiNote, velocity01, params_);

        lastVoiceIdx_ = idx;
        lastMidiNote_ = midiNote;
    }

    void noteOff(int /*midiNote*/) noexcept
    {
        // Struck percussion rings out naturally according to its physical modal damping!
    }

    void allNotesOff() noexcept
    {
        for (auto& v : voices_)
            v.body.forceDamp();
    }

    void renderSample(float& outL, float& outR) noexcept
    {
        double dryL = 0.0;
        double dryR = 0.0;

        for (auto& v : voices_)
        {
            if (!v.body.isActive())
                continue;
            ++v.age;

            double vL = 0.0;
            double vR = 0.0;
            v.body.step(params_, vL, vR);
            if (!std::isfinite(vL) || !std::isfinite(vR))
            {
                v.body.reset();
                continue;
            }

            // Preserve intra-voice 3D modal width while centering on cached stage pan
            dryL += (vL * 0.78 + vR * 0.22) * v.panL;
            dryR += (vR * 0.78 + vL * 0.22) * v.panR;
        }

        double wetL = 0.0;
        double wetR = 0.0;
        const double roomMix = std::clamp(params_.roomMix, 0.0, 1.0);
        hall_.process(dryL, dryR, roomMix, wetL, wetR);

        const double gain = std::clamp(params_.masterGain, 0.0, 2.0) * 0.92;
        auto cleanLimit = [](double x) noexcept -> float
        {
            if (!std::isfinite(x))
                return 0.0f;
            constexpr double kThresh = 0.85;
            constexpr double kKnee   = 0.14;
            const double ax = std::abs(x);
            if (ax <= kThresh)
                return static_cast<float>(x);
            const double lim = kThresh + kKnee * std::tanh((ax - kThresh) / kKnee);
            return static_cast<float>(x >= 0.0 ? lim : -lim);
        };

        outL = cleanLimit(wetL * gain);
        outR = cleanLimit(wetR * gain);

        scopeRing_[static_cast<size_t>(scopeIdx_)] = 0.5f * (outL + outR);
        scopeIdx_ = (scopeIdx_ + 1) & 127;
    }

    PercTelemetry captureTelemetry() const noexcept
    {
        PercTelemetry t;
        double maxEnergy     = 0.0;
        double peakGlide     = 0.0;
        std::array<float, 24> maxModes{};

        for (const auto& v : voices_)
        {
            if (!v.body.isActive())
                continue;
            ++t.activeVoices;

            const double e = v.body.getTotalEnergy();
            if (e > maxEnergy)
            {
                maxEnergy = e;
                peakGlide = v.body.getPitchGlideCents();
            }

            std::array<float, 24> vm{};
            v.body.copyModeEnergies(vm);
            for (size_t k = 0; k < 24; ++k)
                maxModes[k] = std::max(maxModes[k], vm[k]);
        }

        t.lastMidiNote    = lastMidiNote_;
        t.energyLevel     = static_cast<float>(std::clamp(std::sqrt(maxEnergy) * 0.85, 0.0, 1.0));
        t.pitchGlideCents = static_cast<float>(peakGlide);

        for (size_t k = 0; k < 24; ++k)
            t.modeEnergies[k] = std::clamp(maxModes[k] * 0.72f, 0.0f, 1.0f);

        for (int i = 0; i < 128; ++i)
            t.scopeSamples[static_cast<size_t>(i)] = scopeRing_[static_cast<size_t>((scopeIdx_ + i) & 127)];

        return t;
    }

    static PercParams paramsFromPreset(const PercPreset& pr) noexcept
    {
        PercParams p;
        p.geometry       = pr.geometry;
        p.malletHardness = static_cast<double>(pr.malletHardness);
        p.malletNonlin   = static_cast<double>(pr.malletNonlin);
        p.strikePosition = static_cast<double>(pr.strikePosition);
        p.malletMass     = static_cast<double>(pr.malletMass);
        p.nonlinTension  = static_cast<double>(pr.nonlinTension);
        p.snareWireMix   = static_cast<double>(pr.snareWireMix);
        p.damping        = static_cast<double>(pr.damping);
        p.inharmonicWarp = static_cast<double>(pr.inharmonicWarp);
        p.resonatorMix   = static_cast<double>(pr.resonatorMix);
        p.motorRate      = static_cast<double>(pr.motorRate);
        p.roomMix        = static_cast<double>(pr.roomMix);
        p.masterGain     = static_cast<double>(pr.masterGain);
        return p;
    }

private:
    struct Voice
    {
        uint64_t           age  = 0;
        double             pan  = 0.5;
        double             panL = 0.70710678;
        double             panR = 0.70710678;
        NonlinearModalBody body;
    };

    double                        fs_           = 48000.0;
    PercParams                    params_{};
    std::array<Voice, kMaxVoices> voices_{};
    PercussionHallFdn             hall_;

    int                    lastVoiceIdx_ = 0;
    int                    lastMidiNote_ = 60;
    int                    scopeIdx_     = 0;
    std::array<float, 128> scopeRing_{};
};

} // namespace physix_perc
