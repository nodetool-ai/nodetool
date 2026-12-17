#pragma once

#include "BowedWaveguideString.h"
#include "StringBodyResonator.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string_view>

namespace physix_strings
{

struct BowedPreset
{
    std::string_view name;
    StringInstrument instrument     = StringInstrument::FullOrchestra;
    PlayMode         playMode       = PlayMode::Arco;
    float            bowForce       = 0.44f;
    float            bowVelocity    = 0.34f;
    float            bowPosition    = 0.12f;
    float            ensembleSpread = 0.80f;
    float            attackSec      = 0.24f;
    float            releaseSec     = 0.45f;
    float            vibratoRate    = 5.2f;
    float            vibratoDepth   = 0.24f;
    float            stringBright   = 0.62f;
    float            bodyMix        = 0.84f;
    float            roomMix        = 0.52f;
    float            masterGain     = 0.78f;
};

inline constexpr std::array<BowedPreset, 8> kBowedPresets = {{
    {
        "Full Symphonic Strings",
        StringInstrument::FullOrchestra, PlayMode::Arco,
        0.44f, 0.34f, 0.120f, 0.82f,
        0.24f, 0.45f, 5.2f, 0.24f,
        0.62f, 0.85f, 0.52f, 0.78f
    },
    {
        "Lush Cello Section (8 Celli)",
        StringInstrument::Cello, PlayMode::Arco,
        0.48f, 0.35f, 0.118f, 0.76f,
        0.22f, 0.42f, 5.0f, 0.24f,
        0.58f, 0.86f, 0.50f, 0.78f
    },
    {
        "Symphonic Violin Section",
        StringInstrument::Violin, PlayMode::Arco,
        0.42f, 0.36f, 0.108f, 0.85f,
        0.20f, 0.38f, 5.6f, 0.28f,
        0.72f, 0.84f, 0.55f, 0.76f
    },
    {
        "Warm Viola Ensemble",
        StringInstrument::Viola, PlayMode::Arco,
        0.45f, 0.33f, 0.128f, 0.78f,
        0.24f, 0.42f, 5.3f, 0.22f,
        0.55f, 0.86f, 0.50f, 0.80f
    },
    {
        "Deep Contrabass Section",
        StringInstrument::Contrabass, PlayMode::Arco,
        0.58f, 0.28f, 0.135f, 0.72f,
        0.28f, 0.48f, 4.2f, 0.14f,
        0.46f, 0.88f, 0.48f, 0.82f
    },
    {
        "Adagio Slow Swell Hall",
        StringInstrument::FullOrchestra, PlayMode::Arco,
        0.38f, 0.30f, 0.145f, 0.92f,
        0.58f, 0.85f, 4.9f, 0.26f,
        0.52f, 0.88f, 0.68f, 0.80f
    },
    {
        "Marcato Dramatic Ensemble",
        StringInstrument::FullOrchestra, PlayMode::Arco,
        0.64f, 0.44f, 0.095f, 0.70f,
        0.055f, 0.22f, 5.8f, 0.20f,
        0.78f, 0.80f, 0.46f, 0.75f
    },
    {
        "Orchestral Pizzicato Section",
        StringInstrument::FullOrchestra, PlayMode::Pizzicato,
        0.45f, 0.35f, 0.180f, 0.80f,
        0.02f, 0.25f, 4.8f, 0.06f,
        0.66f, 0.82f, 0.48f, 0.84f
    }
}};

struct BowedTelemetry
{
    int   activeVoices  = 0;
    int   activePlayers = 0;
    int   lastMidiNote  = 48;
    bool  isSticking    = false;
    float bowVRel       = 0.0f;
    float bowForce      = 0.0f;
    std::array<float, 128> scopeSamples{};
    std::array<float, 64>  phaseVRel{};
    std::array<float, 64>  phaseForce{};
};

// Always-On Orchestral String Ensemble Synthesizer:
// Each polyphonic voice runs a 4-player physical desk (4 independent elasto-plastic
// dual-polarization bowed waveguides with unique micro-tuning, asynchronous vibrato,
// slow human intonation drift, staggered bow attacks, and stereo symphony stage seating),
// summing into a stereo 16-mode acoustic corpus + 8-channel Concert Hall FDN.
class BowedStringSynth
{
public:
    static constexpr int kMaxVoices       = 8;
    static constexpr int kPlayersPerVoice = 4;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        declickPole_ = physix_rt::expDecayPole(0.005, fs_);
        cachedSpread_ = -1.0;

        // Golden-ratio distributed ensemble desk profiles
        static constexpr std::array<PlayerProfile, kPlayersPerVoice> kBaseProfiles = {{
            { -7.2, 0.89, 0.00, -0.022, 0.000, 0.19, 0.26, 0x10293847u },
            { -2.3, 0.97, 1.72, -0.007, 0.015, 0.27, 0.43, 0x56473829u },
            { +2.6, 1.04, 3.51, +0.009, 0.031, 0.23, 0.58, 0x91827364u },
            { +7.5, 1.13, 5.14, +0.024, 0.048, 0.31, 0.74, 0xA2B3C4D5u }
        }};

        for (size_t vi = 0; vi < kMaxVoices; ++vi)
        {
            for (size_t pi = 0; pi < kPlayersPerVoice; ++pi)
            {
                auto prof = kBaseProfiles[pi];
                // Offset starting vibrato phase per voice so chords never pulse in unison!
                prof.vibStartPhase += static_cast<double>(vi) * 1.17;
                prof.rngSeed       ^= static_cast<uint32_t>(vi * 2654435761u);
                voices_[vi].players[pi].prepare(fs_);
                voices_[vi].players[pi].setPlayerProfile(prof);
            }
        }

        body_.prepare(fs_);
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
        body_.reset();
        sustainPedal_ = false;
        scopeIdx_ = 0;
        phaseIdx_ = 0;
    }

    void setParameters(const BowedParams& p)
    {
        params_ = p;
        body_.configureInstrument(params_.instrument);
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

        // Symphony orchestra stage seating pan center by instrument/register:
        // Violins left-center (0.28), Violas center (0.48), Celli right-center (0.68), Basses right (0.78)
        double sectionCenter = 0.50;
        if (params_.instrument == StringInstrument::FullOrchestra)
        {
            if (midiNote >= 67)      sectionCenter = 0.30; // Violins I/II
            else if (midiNote >= 55) sectionCenter = 0.48; // Violas
            else if (midiNote >= 38) sectionCenter = 0.66; // Celli
            else                     sectionCenter = 0.76; // Contrabasses
        }
        else if (params_.instrument == StringInstrument::Violin)     sectionCenter = 0.34;
        else if (params_.instrument == StringInstrument::Viola)      sectionCenter = 0.48;
        else if (params_.instrument == StringInstrument::Cello)      sectionCenter = 0.64;
        else if (params_.instrument == StringInstrument::Contrabass) sectionCenter = 0.72;
        v.sectionPanCenter = sectionCenter;
        updateVoicePan(v, std::clamp(params_.ensembleSpread, 0.15, 1.0));

        for (auto& pl : v.players)
            pl.noteOn(midiNote, velocity01, params_);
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
        double stageL = 0.0;
        double stageR = 0.0;
        const double spread = std::clamp(params_.ensembleSpread, 0.15, 1.0);
        if (std::abs(spread - cachedSpread_) > 1.0e-5)
        {
            cachedSpread_ = spread;
            for (auto& v : voices_)
                updateVoicePan(v, spread);
        }
        constexpr double kPlayerNorm = 0.52; // ~ 1 / sqrt(4)

        for (auto& v : voices_)
        {
            if (!v.active)
                continue;
            ++v.age;

            bool anyHeld = false;
            double maxBowEnv = 0.0;
            double maxEnergy = 0.0;
            double vL = 0.0;
            double vR = 0.0;

            for (size_t pi = 0; pi < kPlayersPerVoice; ++pi)
            {
                auto& pl = v.players[pi];
                const double s = pl.step(params_);
                if (!std::isfinite(s))
                {
                    pl.reset();
                    continue;
                }

                vL += s * kPlayerNorm * v.panL[pi];
                vR += s * kPlayerNorm * v.panR[pi];

                anyHeld   = anyHeld || pl.isHeld();
                maxBowEnv = std::max(maxBowEnv, pl.getBowEnv());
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

            if (!anyHeld && maxBowEnv < 1.0e-3 && maxEnergy < 1.0e-8)
            {
                if (++v.silentSamples > static_cast<uint64_t>(0.20 * fs_))
                    v.active = false;
            }
            else
            {
                v.silentSamples = 0;
            }
        }

        double bodyL = 0.0, bodyR = 0.0;
        body_.process(stageL, stageR, params_.bodyMix, params_.roomMix, bodyL, bodyR);

        const double gain = std::clamp(params_.masterGain, 0.0, 2.0) * 0.36;
        auto cleanLimit = [](double x) noexcept -> float
        {
            constexpr double kThresh = 0.85;
            constexpr double kKnee   = 0.14;
            const double ax = std::abs(x);
            if (ax <= kThresh) return static_cast<float>(x);
            const double lim = kThresh + kKnee * std::tanh((ax - kThresh) / kKnee);
            return static_cast<float>(x >= 0.0 ? lim : -lim);
        };

        outL = cleanLimit(bodyL * gain);
        outR = cleanLimit(bodyR * gain);

        scopeRing_[static_cast<size_t>(scopeIdx_)] = 0.5f * (outL + outR);
        scopeIdx_ = (scopeIdx_ + 1) & 127;

        if ((scopeIdx_ & 3) == 0)
        {
            const auto& bow = voices_[static_cast<size_t>(lastVoiceIdx_)].players[0].getBow();
            phaseVRel_[static_cast<size_t>(phaseIdx_)]  = static_cast<float>(bow.getLastVRel());
            phaseForce_[static_cast<size_t>(phaseIdx_)] = static_cast<float>(bow.getLastForce());
            phaseIdx_ = (phaseIdx_ + 1) & 63;
        }
    }

    BowedTelemetry captureTelemetry() const noexcept
    {
        BowedTelemetry t;
        for (const auto& v : voices_)
            if (v.active)
                ++t.activeVoices;
        t.activePlayers = t.activeVoices * kPlayersPerVoice;

        const auto& lv = voices_[static_cast<size_t>(lastVoiceIdx_)];
        t.lastMidiNote = lv.midiNote >= 24 ? lv.midiNote : 48;
        t.isSticking   = lv.active && lv.players[0].getBow().isSticking();
        t.bowVRel      = static_cast<float>(lv.players[0].getBow().getLastVRel());
        t.bowForce     = static_cast<float>(lv.players[0].getBow().getLastForce());

        for (int i = 0; i < 128; ++i)
            t.scopeSamples[static_cast<size_t>(i)] = scopeRing_[static_cast<size_t>((scopeIdx_ + i) & 127)];
        for (int i = 0; i < 64; ++i)
        {
            const size_t idx = static_cast<size_t>((phaseIdx_ + i) & 63);
            t.phaseVRel[static_cast<size_t>(i)]  = phaseVRel_[idx];
            t.phaseForce[static_cast<size_t>(i)] = phaseForce_[idx];
        }
        return t;
    }

private:
    struct Voice
    {
        bool                 active           = false;
        bool                 keyHeld          = false;
        bool                 sustained        = false;
        int                  midiNote         = -1;
        uint64_t             age              = 0;
        uint64_t             silentSamples    = 0;
        double               sectionPanCenter = 0.50;
        double               lastOutL         = 0.0;
        double               lastOutR         = 0.0;
        double               declickL         = 0.0;
        double               declickR         = 0.0;
        std::array<double, kPlayersPerVoice> panL{};
        std::array<double, kPlayersPerVoice> panR{};
        std::array<BowedWaveguideString, kPlayersPerVoice> players;
    };

    static void updateVoicePan(Voice& v, double spread) noexcept
    {
        for (size_t pi = 0; pi < kPlayersPerVoice; ++pi)
        {
            const double playerOffset = (v.players[pi].getPan() - 0.5) * 0.70 * spread;
            const double pan = std::clamp(v.sectionPanCenter + playerOffset, 0.08, 0.92);
            v.panL[pi] = std::cos(pan * 0.5 * kPi);
            v.panR[pi] = std::sin(pan * 0.5 * kPi);
        }
    }

    double      fs_           = 48000.0;
    double      declickPole_  = 0.9958;
    double      cachedSpread_ = -1.0;
    bool        sustainPedal_ = false;
    BowedParams params_{};
    std::array<Voice, kMaxVoices> voices_{};
    StringBodyResonator body_;

    int lastVoiceIdx_ = 0;
    int scopeIdx_     = 0;
    int phaseIdx_     = 0;
    std::array<float, 128> scopeRing_{};
    std::array<float, 64>  phaseVRel_{};
    std::array<float, 64>  phaseForce_{};
};

} // namespace physix_strings
