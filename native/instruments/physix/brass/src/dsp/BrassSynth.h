#pragma once

#include "WebsterHornBore.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string_view>
#include <vector>

namespace physix_brass
{

struct BrassPreset
{
    std::string_view name;
    WindInstrument   instrument     = WindInstrument::BrassEnsemble;
    float            breathPressure = 0.72f;
    float            lipTension     = 0.50f;
    float            flareBright    = 0.65f;
    float            ensembleSpread = 0.78f;
    float            attackSec      = 0.085f;
    float            releaseSec     = 0.22f;
    float            vibratoRate    = 5.2f;
    float            vibratoDepth   = 0.14f;
    float            slideGlideSec  = 0.035f;
    float            cuivreDrive    = 0.50f;
    float            roomMix        = 0.48f;
    float            masterGain     = 0.80f;
};

inline constexpr std::array<BrassPreset, 6> kBrassPresets = {{
    {
        "Symphonic Brass Ensemble",
        WindInstrument::BrassEnsemble,
        0.78f, 0.50f, 0.68f, 0.84f,
        0.090f, 0.28f, 5.0f, 0.12f,
        0.025f, 0.56f, 0.54f, 0.80f
    },
    {
        "Heroic French Horns",
        WindInstrument::FrenchHorn,
        0.74f, 0.44f, 0.52f, 0.78f,
        0.110f, 0.32f, 4.8f, 0.14f,
        0.030f, 0.46f, 0.58f, 0.82f
    },
    {
        "Orchestral Solo Trumpet",
        WindInstrument::Trumpet,
        0.84f, 0.58f, 0.82f, 0.12f,
        0.042f, 0.16f, 5.6f, 0.18f,
        0.015f, 0.68f, 0.44f, 0.78f
    },
    {
        "Tenor Slide Trombone",
        WindInstrument::Trombone,
        0.80f, 0.46f, 0.66f, 0.20f,
        0.068f, 0.24f, 4.9f, 0.15f,
        0.125f, 0.62f, 0.48f, 0.80f
    },
    {
        "Warm Orchestral Clarinet",
        WindInstrument::Clarinet,
        0.66f, 0.52f, 0.56f, 0.14f,
        0.055f, 0.18f, 5.3f, 0.16f,
        0.018f, 0.22f, 0.46f, 0.84f
    },
    {
        "Concert Air-Jet Flute",
        WindInstrument::Flute,
        0.70f, 0.50f, 0.72f, 0.14f,
        0.060f, 0.19f, 5.5f, 0.22f,
        0.015f, 0.15f, 0.50f, 0.86f
    }
}};

struct BrassTelemetry
{
    int   activeVoices    = 0;
    int   lastMidiNote    = 60;
    float lipDisplacement = 0.0f;
    float borePressure    = 0.0f;
    std::array<float, 128> scopeSamples{};
    std::array<float, 64>  pressureHistory{};
    std::array<float, 64>  lipHistory{};
};

// 8-Channel Walsh-Hadamard Symphonic Brass Concert Hall FDN (warm brass bloom & stage width)
class BrassConcertHallFdn
{
public:
    static constexpr int kOrder = 8;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        static constexpr std::array<double, kOrder> kDelayMs = {
            24.7, 31.3, 38.9, 46.1, 53.7, 61.9, 69.3, 77.9
        };
        constexpr double targetRt60 = 2.25;
        for (size_t i = 0; i < kOrder; ++i)
        {
            const int smp = std::max(64, static_cast<int>(std::round(kDelayMs[i] * 0.001 * fs_)));
            delays_[i]  = smp;
            buf_[i].assign(static_cast<size_t>(smp + 8), 0.0);
            write_[i]   = 0;
            lp_[i]      = 0.0;
            gain_[i]    = std::pow(10.0, -3.0 * (kDelayMs[i] * 0.001) / targetRt60);
            lpCoeff_[i] = physix_rt::fdnLpFromRef48k(0.22 + 0.032 * static_cast<double>(i), fs_);
        }
        warmAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(6200.0, 0.42 * fs_) / fs_);
        reset();
    }

    void reset()
    {
        for (size_t i = 0; i < kOrder; ++i)
        {
            std::fill(buf_[i].begin(), buf_[i].end(), 0.0);
            write_[i] = 0;
            lp_[i]    = 0.0;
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
            int rIdx = write_[i] - delays_[i];
            if (rIdx < 0) rIdx += size;
            const double d = buf_[i][static_cast<size_t>(rIdx)];
            lp_[i] = physix_rt::flushDenormal((1.0 - lpCoeff_[i]) * d + lpCoeff_[i] * lp_[i]);
            x[i]   = lp_[i] * gain_[i];
        }

        // Fast 8-point orthogonal Walsh-Hadamard transform
        auto butterfly = [](double& a, double& b) noexcept
        {
            const double s = a + b, d = a - b;
            a = s; b = d;
        };
        for (size_t i = 0; i < 8; i += 2) butterfly(x[i], x[i + 1]);
        for (size_t i = 0; i < 8; i += 4) { butterfly(x[i], x[i + 2]); butterfly(x[i + 1], x[i + 3]); }
        for (size_t i = 0; i < 4; ++i)    butterfly(x[i], x[i + 4]);

        constexpr double kNorm = 0.35355339059327376; // 1 / sqrt(8)
        double hallL = 0.0, hallR = 0.0;
        for (size_t i = 0; i < kOrder; ++i)
        {
            const double mixed = x[i] * kNorm;
            const double sign  = (i & 1) ? -1.0 : 1.0;
            const double feed  = ((i < 4) ? inL : inR) * 0.38 * sign;
            buf_[i][static_cast<size_t>(write_[i])] = mixed + feed;
            if (++write_[i] >= static_cast<int>(buf_[i].size()))
                write_[i] = 0;

            if (i < 4) hallL += mixed * sign;
            else       hallR += mixed * sign;
        }

        warmL_ = physix_rt::flushDenormal(warmL_ + warmAlpha_ * (hallL - warmL_));
        warmR_ = physix_rt::flushDenormal(warmR_ + warmAlpha_ * (hallR - warmR_));

        const double mix = std::clamp(roomMix, 0.0, 1.0);
        outL = inL + mix * warmL_ * 0.62;
        outR = inR + mix * warmR_ * 0.62;
    }

private:
    double fs_        = 48000.0;
    double warmAlpha_ = 0.35;
    double warmL_     = 0.0;
    double warmR_     = 0.0;

    std::array<std::vector<double>, kOrder> buf_{};
    std::array<int, kOrder>                 delays_{};
    std::array<int, kOrder>                 write_{};
    std::array<double, kOrder>              gain_{};
    std::array<double, kOrder>              lp_{};
    std::array<double, kOrder>              lpCoeff_{};
};

// ============================================================================
// 8-Voice Polyphonic Aeroacoustic Brass & Woodwind Synthesizer
// Each voice runs a 3-player brass/wind section (or 1-player solo when
// ensembleSpread < 0.25) with symphony stage panning into an 8-ch Hall FDN.
// ============================================================================
class BrassSynth
{
public:
    static constexpr int kMaxVoices       = 8;
    static constexpr int kPlayersPerVoice = 3;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        declickPole_   = physix_rt::expDecayPole(0.005, fs_);
        ensembleAlpha_ = physix_rt::expSmoothAlpha(0.020, fs_);
        cachedSpread_  = -1.0;

        // 3-player brass desk profiles: center principal + flanking section players
        static constexpr std::array<BrassPlayerProfile, kPlayersPerVoice> kBaseProfiles = {{
            {  0.0, 1.00, 0.00, 0.000, 0.23, 0.50, 0x24681357u },
            { -5.8, 0.92, 2.09, 0.016, 0.29, 0.30, 0x75318642u },
            { +6.1, 1.09, 4.19, 0.028, 0.34, 0.70, 0x9A8B7C6Du }
        }};

        for (size_t vi = 0; vi < kMaxVoices; ++vi)
        {
            for (size_t pi = 0; pi < kPlayersPerVoice; ++pi)
            {
                auto prof = kBaseProfiles[pi];
                prof.vibStartPhase += static_cast<double>(vi) * 1.23;
                prof.rngSeed       ^= static_cast<uint32_t>(vi * 2654435761u);
                voices_[vi].players[pi].prepare(fs_);
                voices_[vi].players[pi].setPlayerProfile(prof);
            }
        }

        hall_.prepare(fs_);
        reset();
    }

    void reset()
    {
        for (auto& v : voices_)
        {
            v.active        = false;
            v.keyHeld       = false;
            v.sustained     = false;
            v.midiNote      = -1;
            v.age           = 0;
            v.silentSamples = 0;
            v.lastOutL      = 0.0;
            v.lastOutR      = 0.0;
            v.declickL      = 0.0;
            v.declickR      = 0.0;
            for (auto& pl : v.players)
                pl.reset();
        }
        hall_.reset();
        sustainPedal_    = false;
        ensembleWeight_  = computeEnsembleTarget(params_.ensembleSpread);
        lastPlayedF0_    = 0.0;
        sampleClock_     = 0;
        lastNoteOnClock_ = 0;
        lastVoiceIdx_    = 0;
        scopeIdx_        = 0;
        histIdx_         = 0;
        scopeRing_.fill(0.0f);
        pressureRing_.fill(0.0f);
        lipRing_.fill(0.0f);
    }

    void setParameters(const BrassParams& p) noexcept
    {
        bool anyActive = false;
        for (const auto& v : voices_)
            if (v.active) { anyActive = true; break; }
        params_ = p;
        if (!anyActive)
            ensembleWeight_ = computeEnsembleTarget(params_.ensembleSpread);
    }

    void setSustainPedal(bool down) noexcept
    {
        if (sustainPedal_ == down)
            return;
        sustainPedal_ = down;
        if (!down)
        {
            for (auto& v : voices_)
            {
                if (v.active && v.sustained && !v.keyHeld)
                {
                    v.sustained = false;
                    for (auto& pl : v.players)
                        pl.noteOff();
                }
            }
        }
    }

    void allNotesOff() noexcept
    {
        sustainPedal_ = false;
        for (auto& v : voices_)
        {
            if (v.active)
            {
                v.keyHeld   = false;
                v.sustained = false;
                for (auto& pl : v.players)
                    pl.noteOff();
            }
        }
    }

    void noteOn(int midiNote, double velocity01)
    {
        int idx = -1;
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (voices_[static_cast<size_t>(i)].active && voices_[static_cast<size_t>(i)].midiNote == midiNote)
            {
                idx = i;
                break;
            }
        }
        if (idx < 0)
        {
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (!voices_[static_cast<size_t>(i)].active)
                {
                    idx = i;
                    break;
                }
            }
        }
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
        const bool stealing = v.active && (v.midiNote != midiNote);
        if (stealing)
        {
            v.declickL += v.lastOutL;
            v.declickR += v.lastOutR;
        }
        v.active        = true;
        v.keyHeld       = true;
        v.sustained     = false;
        v.midiNote      = midiNote;
        v.age           = 0;
        v.silentSamples = 0;

        // Symphony orchestra brass & woodwind stage seating:
        // Horns back-left (0.32), Woodwinds center-left/center (0.44..0.54),
        // Trumpets back-center-right (0.60), Trombones back-right (0.72).
        double sectionCenter = 0.50;
        switch (params_.instrument)
        {
            case WindInstrument::BrassEnsemble:
                if (midiNote < 50)      sectionCenter = 0.70; // Trombones / Low Brass
                else if (midiNote < 64) sectionCenter = 0.34; // French Horns
                else                    sectionCenter = 0.58; // Trumpets
                break;
            case WindInstrument::FrenchHorn: sectionCenter = 0.34; break;
            case WindInstrument::Trumpet:    sectionCenter = 0.58; break;
            case WindInstrument::Trombone:   sectionCenter = 0.68; break;
            case WindInstrument::Clarinet:   sectionCenter = 0.44; break;
            case WindInstrument::Flute:      sectionCenter = 0.48; break;
        }
        v.sectionPanCenter = sectionCenter;
        updateVoicePan(v, std::clamp(params_.ensembleSpread, 0.0, 1.0));

        // Portamento only for melodic lines: notes that start together (a chord)
        // must not glide from each other's pitch.
        const bool isChordNote = (sampleClock_ - lastNoteOnClock_) < static_cast<uint64_t>(0.040 * fs_);
        lastNoteOnClock_ = sampleClock_;
        const double startF0 = (lastPlayedF0_ > 25.0 && !isChordNote) ? lastPlayedF0_ : 0.0;
        for (auto& pl : v.players)
            pl.noteOn(midiNote, velocity01, startF0, params_);

        lastPlayedF0_ = 440.0 * std::pow(2.0, (static_cast<double>(midiNote) - 69.0) / 12.0);
        lastVoiceIdx_ = idx;
    }

    void noteOff(int midiNote)
    {
        for (auto& v : voices_)
        {
            if (v.active && v.midiNote == midiNote)
            {
                v.keyHeld = false;
                if (sustainPedal_)
                {
                    v.sustained = true;
                }
                else
                {
                    v.sustained = false;
                    for (auto& pl : v.players)
                        pl.noteOff();
                }
            }
        }
    }

    void renderSample(float& outL, float& outR) noexcept
    {
        ++sampleClock_;
        double stageL = 0.0;
        double stageR = 0.0;
        const double spread = std::clamp(params_.ensembleSpread, 0.0, 1.0);
        if (std::abs(spread - cachedSpread_) > 1.0e-5)
        {
            cachedSpread_ = spread;
            for (auto& v : voices_)
                updateVoicePan(v, spread);
        }

        // Smooth solo <-> 3-player ensemble crossfade across ensembleSpread in [0.15 .. 0.35] (zero click at 0.25!)
        const double ensTarget = computeEnsembleTarget(spread);
        ensembleWeight_ += ensembleAlpha_ * (ensTarget - ensembleWeight_);
        const bool   runFlankers = (ensembleWeight_ > 1.0e-5);
        const int    numActive   = runFlankers ? kPlayersPerVoice : 1;
        const double leadGain    = 0.92 + ensembleWeight_ * (0.58 - 0.92);
        const double flankGain   = ensembleWeight_ * 0.58;

        for (auto& v : voices_)
        {
            if (!v.active)
                continue;
            ++v.age;

            bool   anyHeld   = false;
            double maxEnv    = 0.0;
            double maxEnergy = 0.0;
            double vL        = 0.0;
            double vR        = 0.0;

            for (int pi = 0; pi < numActive; ++pi)
            {
                const size_t psi = static_cast<size_t>(pi);
                auto& pl = v.players[psi];
                const double s = pl.step(params_);
                if (!std::isfinite(s))
                {
                    pl.reset();
                    continue;
                }

                const double pGain = (pi == 0) ? leadGain : flankGain;
                vL += s * pGain * v.panL[psi];
                vR += s * pGain * v.panR[psi];

                anyHeld   = anyHeld || pl.isHeld();
                maxEnv    = std::max(maxEnv, pl.getBreathEnv());
                maxEnergy = std::max(maxEnergy, pl.getEnergy());
            }

            if (std::abs(v.declickL) > 1.0e-7 || std::abs(v.declickR) > 1.0e-7)
            {
                vL += v.declickL;
                vR += v.declickR;
                v.declickL *= declickPole_;
                v.declickR *= declickPole_;
            }
            else
            {
                v.declickL = 0.0;
                v.declickR = 0.0;
            }
            v.lastOutL = vL;
            v.lastOutR = vR;
            stageL += vL;
            stageR += vR;

            if (!anyHeld && maxEnv < 1.0e-3 && maxEnergy < 1.0e-8)
            {
                if (++v.silentSamples > static_cast<uint64_t>(0.22 * fs_))
                    v.active = false;
            }
            else
            {
                v.silentSamples = 0;
            }
        }

        double hallL = 0.0, hallR = 0.0;
        hall_.process(stageL, stageR, params_.roomMix, hallL, hallR);

        const double gain = std::clamp(params_.masterGain, 0.0, 2.0) * 0.52;
        auto softLimit = [](double x) noexcept -> float
        {
            constexpr double kThresh = 0.84;
            constexpr double kKnee   = 0.15;
            const double ax = std::abs(x);
            if (ax <= kThresh) return static_cast<float>(x);
            const double lim = kThresh + kKnee * std::tanh((ax - kThresh) / kKnee);
            return static_cast<float>(x >= 0.0 ? lim : -lim);
        };

        outL = softLimit(hallL * gain);
        outR = softLimit(hallR * gain);

        scopeRing_[static_cast<size_t>(scopeIdx_)] = 0.5f * (outL + outR);
        scopeIdx_ = (scopeIdx_ + 1) & 127;

        if ((scopeIdx_ & 3) == 0)
        {
            const auto& pl = voices_[static_cast<size_t>(lastVoiceIdx_)].players[0];
            pressureRing_[static_cast<size_t>(histIdx_)] = static_cast<float>(pl.getLastBorePressure());
            lipRing_[static_cast<size_t>(histIdx_)]      = static_cast<float>(pl.getLastLipDisp());
            histIdx_ = (histIdx_ + 1) & 63;
        }
    }

    BrassTelemetry captureTelemetry() const noexcept
    {
        BrassTelemetry t;
        for (const auto& v : voices_)
            if (v.active)
                ++t.activeVoices;

        const auto& lv = voices_[static_cast<size_t>(lastVoiceIdx_)];
        t.lastMidiNote    = lv.midiNote >= 24 ? lv.midiNote : 60;
        t.lipDisplacement = static_cast<float>(lv.players[0].getLastLipDisp());
        t.borePressure    = static_cast<float>(lv.players[0].getLastBorePressure());

        for (int i = 0; i < 128; ++i)
            t.scopeSamples[static_cast<size_t>(i)] = scopeRing_[static_cast<size_t>((scopeIdx_ + i) & 127)];
        for (int i = 0; i < 64; ++i)
        {
            const size_t idx = static_cast<size_t>((histIdx_ + i) & 63);
            t.pressureHistory[static_cast<size_t>(i)] = pressureRing_[idx];
            t.lipHistory[static_cast<size_t>(i)]      = lipRing_[idx];
        }
        return t;
    }

private:
    struct Voice
    {
        bool     active           = false;
        bool     keyHeld          = false;
        bool     sustained        = false;
        int      midiNote         = -1;
        uint64_t age              = 0;
        uint64_t silentSamples    = 0;
        double   sectionPanCenter = 0.50;
        double   lastOutL         = 0.0;
        double   lastOutR         = 0.0;
        double   declickL         = 0.0;
        double   declickR         = 0.0;
        std::array<double, kPlayersPerVoice> panL{};
        std::array<double, kPlayersPerVoice> panR{};
        std::array<WebsterHornBore, kPlayersPerVoice> players;
    };

    static double computeEnsembleTarget(double spread) noexcept
    {
        return std::clamp((spread - 0.15) / 0.20, 0.0, 1.0);
    }

    static void updateVoicePan(Voice& v, double spread) noexcept
    {
        for (size_t pi = 0; pi < kPlayersPerVoice; ++pi)
        {
            const double playerOffset = (v.players[pi].getPan() - 0.5) * 0.72 * spread;
            const double pan = std::clamp(v.sectionPanCenter + playerOffset, 0.08, 0.92);
            v.panL[pi] = std::cos(pan * 0.5 * kPi);
            v.panR[pi] = std::sin(pan * 0.5 * kPi);
        }
    }

    double      fs_             = 48000.0;
    double      declickPole_    = 0.9958;
    double      ensembleAlpha_  = 0.001;
    double      ensembleWeight_ = 1.0;
    double      cachedSpread_   = -1.0;
    bool        sustainPedal_   = false;
    BrassParams params_{};
    std::array<Voice, kMaxVoices> voices_{};
    BrassConcertHallFdn hall_;

    double lastPlayedF0_ = 0.0;
    uint64_t sampleClock_     = 0;
    uint64_t lastNoteOnClock_ = 0;
    int    lastVoiceIdx_ = 0;
    int    scopeIdx_     = 0;
    int    histIdx_      = 0;
    std::array<float, 128> scopeRing_{};
    std::array<float, 64>  pressureRing_{};
    std::array<float, 64>  lipRing_{};
};

} // namespace physix_brass
