#pragma once

#include "PluckedBodyResonator.h"
#include "PluckedString.h"
#include "../../../src/dsp/DspSafety.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string_view>

namespace physix_plucked
{

struct PluckedPreset
{
    std::string_view  name;
    PluckedInstrument instrument       = PluckedInstrument::SteelGuitar;
    float             pluckPosition    = 0.22f;
    float             plectrumHardness = 0.55f;
    float             tensionMod       = 0.38f;
    float             fretBuzz         = 0.14f;
    float             stringBright     = 0.68f;
    float             decayScale       = 0.68f;
    float             stiffness        = 0.35f;
    float             sympatheticMix   = 0.28f;
    float             bodyMix          = 0.80f;
    float             bodySize         = 1.00f;
    float             roomMix          = 0.34f;
    float             masterGain       = 0.82f;
    bool              palmMute         = false;
};

inline constexpr std::array<PluckedPreset, 6> kPluckedPresets = {{
    {
        "Dreadnought Steel Guitar",
        PluckedInstrument::SteelGuitar,
        0.21f, 0.64f, 0.40f, 0.16f,
        0.72f, 0.70f, 0.36f, 0.30f,
        0.82f, 1.02f, 0.34f, 0.84f,
        false
    },
    {
        "Spanish Classical Nylon",
        PluckedInstrument::NylonClassical,
        0.28f, 0.22f, 0.24f, 0.10f,
        0.52f, 0.66f, 0.18f, 0.26f,
        0.86f, 1.00f, 0.40f, 0.86f,
        false
    },
    {
        "Concert Grand Harp",
        PluckedInstrument::ConcertHarp,
        0.34f, 0.30f, 0.18f, 0.00f,
        0.64f, 0.88f, 0.24f, 0.52f,
        0.84f, 1.06f, 0.54f, 0.82f,
        false
    },
    {
        "Baroque Harpsichord (Quill)",
        PluckedInstrument::Harpsichord,
        0.13f, 0.94f, 0.20f, 0.00f,
        0.88f, 0.62f, 0.44f, 0.36f,
        0.78f, 0.96f, 0.38f, 0.80f,
        false
    },
    {
        "Funk Slap & Fret-Buzz Bass",
        PluckedInstrument::SlapBass,
        0.18f, 0.86f, 0.84f, 0.82f,
        0.78f, 0.58f, 0.42f, 0.12f,
        0.64f, 1.04f, 0.22f, 0.88f,
        false
    },
    {
        "Palm-Muted Acoustic Pick",
        PluckedInstrument::SteelGuitar,
        0.16f, 0.70f, 0.28f, 0.08f,
        0.58f, 0.52f, 0.30f, 0.14f,
        0.76f, 0.98f, 0.26f, 0.92f,
        true
    }
}};

struct PluckedTelemetry
{
    int   activeVoices      = 0;
    int   lastMidiNote      = 64;
    float tensionGlideCents = 0.0f;
    float fretImpactLevel   = 0.0f;
    std::array<float, 128> scopeSamples{};
    std::array<float, 64>  tensionHistory{};
    std::array<float, 64>  fretHistory{};
};

// 12-Voice Polyphonic Plucked Physical-Modeling Synthesizer
// Features:
//  - 12 independent dual-polarization Kirchhoff-Carrier waveguides with unilateral fretboard collision
//  - Passive cross-string sympathetic bridge coupling across ringing strings
//  - Instrument-specific 14-mode stereo TPT-SVF soundboard resonator + 4-ch Hadamard room FDN
//  - Clean soft limiter ensuring safe headroom even under 6-string fortissimo strummed chords
class PluckedSynth
{
public:
    static constexpr int kMaxVoices = 12;

    void prepare(double sampleRate)
    {
        fs_          = std::max(8000.0, sampleRate);
        sympAlpha_   = 1.0 - std::exp(-kTwoPi * std::min(2800.0, 0.40 * fs_) / fs_);
        declickPole_ = physix_rt::expDecayPole(0.004, fs_);
        for (size_t i = 0; i < kMaxVoices; ++i)
            voices_[i].string.prepare(fs_, 0x2468ACE1u ^ static_cast<uint32_t>(i * 2654435761u));
        body_.prepare(fs_);
        reset();
    }

    void reset() noexcept
    {
        for (auto& v : voices_)
        {
            v.active         = false;
            v.midiNote       = -1;
            v.age            = 0;
            v.silentSamples  = 0;
            v.prevBridgeVel  = 0.0;
            v.prevBridgeLp   = 0.0;
            v.declickOffset  = 0.0;
            v.pan            = 0.5;
            v.panL           = 0.70710678;
            v.panR           = 0.70710678;
            v.string.reset();
        }
        body_.reset();
        sustainPedal_      = false;
        sympBusLp_         = 0.0;
        lastVoiceIdx_      = 0;
        scopeIdx_          = 0;
        histIdx_           = 0;
        scopeRing_.fill(0.0f);
        tensionHistRing_.fill(0.0f);
        fretHistRing_.fill(0.0f);
    }

    void setParameters(const PluckedParams& p) noexcept
    {
        params_ = p;
        body_.configure(params_.instrument, params_.bodySize);
    }

    void setSustainPedal(bool down) noexcept
    {
        sustainPedal_ = down;
        for (auto& v : voices_)
            if (v.active)
                v.string.setSustain(down);
    }

    void allNotesOff() noexcept
    {
        sustainPedal_ = false;
        for (auto& v : voices_)
        {
            if (v.active)
            {
                v.string.setSustain(false);
                v.string.noteOff();
            }
        }
    }

    void noteOn(int midiNote, double velocity01) noexcept
    {
        int idx = -1;
        // 1. Reuse voice playing same pitch (re-plucking the same string!)
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (voices_[static_cast<size_t>(i)].active && voices_[static_cast<size_t>(i)].midiNote == midiNote)
            {
                idx = i;
                break;
            }
        }
        // 2. Allocate free voice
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
        // 3. Steal quietest / oldest released voice
        if (idx < 0)
        {
            double bestScore = -1.0e30;
            idx = 0;
            for (int i = 0; i < kMaxVoices; ++i)
            {
                const auto& cand = voices_[static_cast<size_t>(i)];
                const double relBonus = cand.string.isHeld() ? 0.0 : 1.0e6;
                const double quietBonus = 1.0 / (1.0e-6 + cand.string.getEnergy());
                const double score = relBonus + 0.01 * static_cast<double>(cand.age) + 0.1 * quietBonus;
                if (score > bestScore)
                {
                    bestScore = score;
                    idx = i;
                }
            }
        }

        auto& v = voices_[static_cast<size_t>(idx)];
        // Anti-click fade on voice steal / re-pluck: capture previous output into 4 ms decay tail
        if (v.active)
            v.declickOffset += v.prevBridgeVel;
        v.active        = true;
        v.midiNote      = midiNote;
        v.age           = 0;
        v.silentSamples = 0;
        v.prevBridgeVel = 0.0;
        v.prevBridgeLp  = 0.0;

        // Gentle stereo spread across string register (bass slightly left, treble slightly right)
        const double reg = std::clamp((static_cast<double>(midiNote) - 36.0) / 48.0, 0.0, 1.0);
        const double stereoSpan = (params_.instrument == PluckedInstrument::ConcertHarp) ? 0.56
                                : (params_.instrument == PluckedInstrument::Harpsichord) ? 0.44
                                : (params_.instrument == PluckedInstrument::SlapBass)    ? 0.16
                                : 0.34;
        v.pan = 0.5 + (reg - 0.5) * stereoSpan;
        const double panAngle = std::clamp(v.pan, 0.08, 0.92) * 0.5 * kPi;
        v.panL = std::cos(panAngle);
        v.panR = std::sin(panAngle);

        v.string.noteOn(midiNote, velocity01, params_);
        v.string.setSustain(sustainPedal_);
        lastVoiceIdx_ = idx;
    }

    void noteOff(int midiNote) noexcept
    {
        for (auto& v : voices_)
            if (v.active && v.midiNote == midiNote)
                v.string.noteOff();
    }

    void renderSample(float& outL, float& outR) noexcept
    {
        // Sum previous bridge velocities for passive cross-string sympathetic coupling
        // Maintain matched per-voice LP state so (sympBusLp_ - v.prevBridgeLp) has exact zero self-feedback!
        double totalPrevBridge = 0.0;
        for (auto& v : voices_)
        {
            if (v.active)
            {
                totalPrevBridge += v.prevBridgeVel;
                v.prevBridgeLp = physix_rt::flushDenormal(
                    v.prevBridgeLp + sympAlpha_ * (v.prevBridgeVel - v.prevBridgeLp));
            }
            else
            {
                v.prevBridgeLp = 0.0;
            }
        }

        // Gentle bridge wood lowpass on sympathetic coupling bus (~2.8 kHz, hoisted alpha)
        sympBusLp_ = physix_rt::flushDenormal(sympBusLp_ + sympAlpha_ * (totalPrevBridge - sympBusLp_));
        const double sympScale = 0.0028 * std::clamp(params_.sympatheticMix, 0.0, 1.0);

        double stageL = 0.0;
        double stageR = 0.0;

        for (auto& v : voices_)
        {
            if (!v.active)
                continue;
            ++v.age;

            // Exact low-passed cross-coupling (excludes own low-passed contribution cleanly!)
            const double sympIn = (sympBusLp_ - v.prevBridgeLp) * sympScale;
            double s = v.string.step(params_, sympIn);
            if (!std::isfinite(s))
            {
                v.string.reset();
                v.active = false;
                continue;
            }
            if (std::abs(v.declickOffset) > 1.0e-7)
            {
                s += v.declickOffset;
                v.declickOffset *= declickPole_;
            }
            else
            {
                v.declickOffset = 0.0;
            }
            v.prevBridgeVel = s;

            stageL += s * v.panL;
            stageR += s * v.panR;

            if (!v.string.isHeld() && !sustainPedal_ && v.string.getEnergy() < 1.0e-9)
            {
                if (++v.silentSamples > static_cast<uint64_t>(0.25 * fs_))
                    v.active = false;
            }
            else if (v.string.getEnergy() < 1.0e-10)
            {
                if (++v.silentSamples > static_cast<uint64_t>(0.40 * fs_))
                    v.active = false;
            }
            else
            {
                v.silentSamples = 0;
            }
        }

        double bodyL = 0.0;
        double bodyR = 0.0;
        body_.process(stageL, stageR, params_.bodyMix, params_.roomMix, bodyL, bodyR);

        const double gain = std::clamp(params_.masterGain, 0.0, 2.0) * 0.88;
        auto cleanLimit = [](double x) noexcept -> float
        {
            constexpr double kThresh = 0.85;
            constexpr double kKnee   = 0.14;
            const double ax = std::abs(x);
            if (ax <= kThresh)
                return static_cast<float>(x);
            const double lim = kThresh + kKnee * std::tanh((ax - kThresh) / kKnee);
            return static_cast<float>(x >= 0.0 ? lim : -lim);
        };

        outL = cleanLimit(bodyL * gain);
        outR = cleanLimit(bodyR * gain);

        scopeRing_[static_cast<size_t>(scopeIdx_)] = 0.5f * (outL + outR);
        scopeIdx_ = (scopeIdx_ + 1) & 127;

        // Downsampled telemetry history (~12 ms stride at 48 kHz -> ~0.75 s window across 64 samples)
        if ((scopeIdx_ & 7) == 0)
        {
            double maxTension = 0.0;
            double maxFret    = 0.0;
            for (const auto& v : voices_)
            {
                if (!v.active)
                    continue;
                maxTension = std::max(maxTension, v.string.getTensionGlideCents());
                maxFret    = std::max(maxFret, v.string.getFretImpactLevel());
            }
            tensionHistRing_[static_cast<size_t>(histIdx_)] = static_cast<float>(maxTension);
            fretHistRing_[static_cast<size_t>(histIdx_)]    = static_cast<float>(maxFret);
            histIdx_ = (histIdx_ + 1) & 63;
        }
    }

    PluckedTelemetry captureTelemetry() const noexcept
    {
        PluckedTelemetry t;
        double maxTension = 0.0;
        double maxFret    = 0.0;
        for (const auto& v : voices_)
        {
            if (v.active)
            {
                ++t.activeVoices;
                maxTension = std::max(maxTension, v.string.getTensionGlideCents());
                maxFret    = std::max(maxFret, v.string.getFretImpactLevel());
            }
        }

        const auto& lv = voices_[static_cast<size_t>(lastVoiceIdx_)];
        t.lastMidiNote      = lv.midiNote >= 24 ? lv.midiNote : 64;
        t.tensionGlideCents = static_cast<float>(maxTension);
        t.fretImpactLevel   = static_cast<float>(maxFret);

        for (int i = 0; i < 128; ++i)
            t.scopeSamples[static_cast<size_t>(i)] = scopeRing_[static_cast<size_t>((scopeIdx_ + i) & 127)];
        for (int i = 0; i < 64; ++i)
        {
            const size_t idx = static_cast<size_t>((histIdx_ + i) & 63);
            t.tensionHistory[static_cast<size_t>(i)] = tensionHistRing_[idx];
            t.fretHistory[static_cast<size_t>(i)]    = fretHistRing_[idx];
        }
        return t;
    }

private:
    struct Voice
    {
        bool          active        = false;
        int           midiNote      = -1;
        uint64_t      age           = 0;
        uint64_t      silentSamples = 0;
        double        prevBridgeVel = 0.0;
        double        prevBridgeLp  = 0.0;
        double        declickOffset = 0.0;
        double        pan           = 0.5;
        double        panL          = 0.70710678;
        double        panR          = 0.70710678;
        PluckedString string;
    };

    double        fs_           = 48000.0;
    double        sympAlpha_    = 0.30;
    double        declickPole_  = 0.9948;
    PluckedParams params_{};
    bool          sustainPedal_ = false;
    double        sympBusLp_    = 0.0;

    std::array<Voice, kMaxVoices> voices_{};
    PluckedBodyResonator          body_;

    int lastVoiceIdx_ = 0;
    int scopeIdx_     = 0;
    int histIdx_      = 0;
    std::array<float, 128> scopeRing_{};
    std::array<float, 64>  tensionHistRing_{};
    std::array<float, 64>  fretHistRing_{};
};

} // namespace physix_plucked
