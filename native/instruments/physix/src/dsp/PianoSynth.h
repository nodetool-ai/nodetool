#pragma once

#include "CommutedExciter.h"
#include "DspSafety.h"
#include "FdtdStiffString.h"
#include "ModalSoundboard.h"
#include "ModalString.h"
#include "PianoHammer.h"
#include "PianoParameters.h"
#include "WaveguideString.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace physix
{

struct SynthTelemetry
{
    int    activeVoices   = 0;
    int    lastMidiNote   = 60;
    double lastF0         = 261.63;
    double lastB          = 0.00035;
    double lastCourant    = 0.95;
    int    lastFdtdGridN  = 48;
    int    lastModalCount = 48;
    double peakHammerForce = 0.0;
    std::array<float, 96> stringProfile{};
    std::array<float, 128> scopeSamples{};
};

class PianoVoice
{
public:
    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        declickPole_ = physix_rt::expDecayPole(0.0026, fs_);
        hammer_.prepare(fs_);
        commutedExciter_.prepare(fs_);
        waveguide_.prepare(fs_);
        modal_.prepare(fs_);
        fdtd_.prepare(fs_);
        reset();
    }

    void setCommutedIR(CommutedExciter::SharedIR ir, double irSampleRate)
    {
        commutedExciter_.setSharedIR(std::move(ir), irSampleRate);
    }

    void reset()
    {
        active_        = false;
        keyHeld_       = false;
        sustained_     = false;
        midiNote_      = -1;
        ageSamples_    = 0;
        silentSamples_ = 0;
        lastSample_    = 0.0;
        declickOffset_ = 0.0;
        hammer_.reset();
        commutedExciter_.reset();
        waveguide_.reset();
        modal_.reset();
        fdtd_.reset();
    }

    void noteOn(int midiNote, double velocity01, const PianoParams& params)
    {
        // Physically accurate re-strike: if this voice is already vibrating on the exact same note
        // and paradigm, lift the damper and re-strike the live string without zeroing its state!
        const bool sameStringRestrike = active_ && (midiNote_ == midiNote) && (paradigm_ == params.paradigm);

        if (active_ && !sameStringRestrike)
        {
            // Voice stealing: capture previous output into an exponential de-click tail (~3 ms)
            declickOffset_ += lastSample_;
        }

        midiNote_      = midiNote;
        active_        = true;
        keyHeld_       = true;
        sustained_     = false;
        ageSamples_    = 0;
        silentSamples_ = 0;
        paradigm_      = params.paradigm;
        spec_          = computePianoSpec(midiNote, params);
        const double keyNorm = std::clamp((static_cast<double>(midiNote_) - 21.0) / 87.0, 0.0, 1.0);
        const double pan     = 0.25 + 0.50 * keyNorm;
        panL_ = std::cos(pan * 0.5 * kPi);
        panR_ = std::sin(pan * 0.5 * kPi);

        // Domain-decomposed Hybrid mode (Section VII):
        // Nonlinear Hunt-Crossley Felt Hammer -> 3-String Coupled Weinreich Waveguide (zero numerical dispersion!)
        // -> Modal + 8-Channel FDN Spruce Soundboard & Lid Enclosure.
        // Pure FDTD remains directly selectable under the FDTD paradigm for A/B comparison.
        useFdtdInHybrid_ = false;

        const bool usingFdtd = (paradigm_ == SynthesisParadigm::FDTD);

        if (usingFdtd && !sameStringRestrike)
            fdtd_.noteOn(spec_, params);

        if (paradigm_ == SynthesisParadigm::Commuted)
        {
            commutedExciter_.trigger(velocity01, spec_, params);
        }
        else
        {
            const double hammerFs = usingFdtd ? fdtd_.getInternalSampleRate() : fs_;
            hammer_.prepare(hammerFs);
            hammer_.trigger(velocity01, spec_, params);
        }

        if (sameStringRestrike)
        {
            // Lift damper on the already-vibrating string (zero discontinuity!)
            if (paradigm_ == SynthesisParadigm::Waveguide
                || paradigm_ == SynthesisParadigm::Commuted
                || (paradigm_ == SynthesisParadigm::Hybrid && !useFdtdInHybrid_))
            {
                waveguide_.setVelocityHint(velocity01);
                waveguide_.setDamper(false, params);
            }
            else if (paradigm_ == SynthesisParadigm::Modal)
            {
                modal_.setDamper(false, params);
            }
            else
            {
                fdtd_.setDamper(false, params);
            }
            return;
        }

        if (paradigm_ == SynthesisParadigm::Waveguide
            || paradigm_ == SynthesisParadigm::Commuted
            || (paradigm_ == SynthesisParadigm::Hybrid && !useFdtdInHybrid_))
        {
            waveguide_.noteOn(spec_, params, velocity01);
        }
        else if (paradigm_ == SynthesisParadigm::Modal)
        {
            modal_.noteOn(spec_, params);
        }
    }

    void noteOff(const PianoParams& params)
    {
        keyHeld_ = false;
        if (params.sustainPedal)
        {
            sustained_ = true;
        }
        else
        {
            engageDamper(params);
        }
    }

    void onSustainChanged(bool sustainDown, const PianoParams& params)
    {
        if (!active_)
            return;

        if (!sustainDown && sustained_ && !keyHeld_)
        {
            sustained_ = false;
            engageDamper(params);
        }
    }

    void forceRelease(const PianoParams& params)
    {
        if (!active_)
            return;
        keyHeld_   = false;
        sustained_ = false;
        engageDamper(params, true);
    }

    void updateParameters(const PianoParams& params)
    {
        if (!active_)
            return;

        spec_ = computePianoSpec(midiNote_, params);
        if (paradigm_ == SynthesisParadigm::Waveguide
            || paradigm_ == SynthesisParadigm::Commuted
            || (paradigm_ == SynthesisParadigm::Hybrid && !useFdtdInHybrid_))
        {
            waveguide_.updateCoefficients(spec_, params);
        }
        else if (paradigm_ == SynthesisParadigm::Modal)
        {
            modal_.updateCoefficients(spec_, params);
        }
        else
        {
            fdtd_.updateParameters(spec_, params);
        }
    }

    double step(double sympatheticBus, double sympatheticLevel)
    {
        if (!active_)
            return 0.0;

        ++ageSamples_;

        // Undamped strings receive subtle sympathetic excitation from the bridge bus
        const bool isUndamped = keyHeld_ || sustained_;
        const double symp = isUndamped ? (sympatheticBus * sympatheticLevel) : 0.0;

        double sample = 0.0;
        double energy = 0.0;

        if (paradigm_ == SynthesisParadigm::Commuted)
        {
            const double excForce = commutedExciter_.step();
            sample = waveguide_.stepWithForce(excForce, symp * 0.00025);
            energy = waveguide_.getEnergyEstimate();
        }
        else if (paradigm_ == SynthesisParadigm::Waveguide
                 || (paradigm_ == SynthesisParadigm::Hybrid && !useFdtdInHybrid_))
        {
            sample = waveguide_.step(hammer_, symp * 0.00025);
            energy = waveguide_.getEnergyEstimate();
        }
        else if (paradigm_ == SynthesisParadigm::Modal)
        {
            sample = modal_.step(hammer_, symp * 0.015);
            energy = modal_.getEnergyEstimate();
        }
        else
        {
            sample = fdtd_.step(hammer_, symp * 0.012);
            energy = fdtd_.getEnergyEstimate();
        }

        // Guard against NaN/Inf
        if (!std::isfinite(sample))
        {
            reset();
            return 0.0;
        }

        // Exponentially decay any voice-steal de-click offset (~3 ms, SR-invariant)
        if (std::abs(declickOffset_) > 1.0e-7)
        {
            sample += declickOffset_;
            declickOffset_ *= declickPole_;
        }
        else
        {
            declickOffset_ = 0.0;
        }
        lastSample_ = sample;

        // Voice auto-steal / silence detection after initial hammer contact
        const bool exciterActive = (paradigm_ == SynthesisParadigm::Commuted)
                                       ? commutedExciter_.isActive()
                                       : hammer_.isActive();
        if (ageSamples_ > static_cast<uint64_t>(0.08 * fs_)
            && !exciterActive
            && std::abs(sample) < 1.0e-5
            && energy < 1.0e-9)
        {
            ++silentSamples_;
            if (silentSamples_ > static_cast<uint64_t>(0.12 * fs_))
                active_ = false;
        }
        else
        {
            silentSamples_ = 0;
        }

        return sample;
    }

    bool   isActive() const noexcept { return active_; }
    int    getMidiNote() const noexcept { return midiNote_; }
    double getPanL() const noexcept { return panL_; }
    double getPanR() const noexcept { return panR_; }
    uint64_t getAge() const noexcept { return ageSamples_; }
    const NotePhysicalSpec& getSpec() const noexcept { return spec_; }
    double getHammerForce() const noexcept
    {
        return (paradigm_ == SynthesisParadigm::Commuted)
                   ? commutedExciter_.getLastForce()
                   : hammer_.getLastForce();
    }
    bool   usesFdtd() const noexcept
    {
        return (paradigm_ == SynthesisParadigm::FDTD)
               || (paradigm_ == SynthesisParadigm::Hybrid && useFdtdInHybrid_);
    }
    const FdtdStiffString& getFdtd() const noexcept { return fdtd_; }
    const ModalString&     getModal() const noexcept { return modal_; }

private:
    void engageDamper(const PianoParams& params, bool forceTreble = false)
    {
        // Highest treble piano strings (above ~F6 / MIDI 89) have no dampers on a real piano!
        if (!forceTreble && midiNote_ >= 89)
            return;

        if (paradigm_ == SynthesisParadigm::Waveguide
            || paradigm_ == SynthesisParadigm::Commuted
            || (paradigm_ == SynthesisParadigm::Hybrid && !useFdtdInHybrid_))
        {
            waveguide_.setDamper(true, params);
        }
        else if (paradigm_ == SynthesisParadigm::Modal)
        {
            modal_.setDamper(true, params);
        }
        else
        {
            fdtd_.setDamper(true, params);
        }
    }

    double            fs_              = 48000.0;
    bool              active_          = false;
    bool              keyHeld_         = false;
    bool              sustained_       = false;
    int               midiNote_        = -1;
    uint64_t          ageSamples_      = 0;
    uint64_t          silentSamples_   = 0;
    SynthesisParadigm paradigm_        = SynthesisParadigm::Hybrid;
    bool              useFdtdInHybrid_ = false;
    NotePhysicalSpec  spec_{};
    double            lastSample_      = 0.0;
    double            declickOffset_   = 0.0;
    double            declickPole_     = 0.992;
    double            panL_            = 0.70710678;
    double            panR_            = 0.70710678;

    PianoHammer     hammer_;
    CommutedExciter commutedExciter_;
    WaveguideString waveguide_;
    ModalString     modal_;
    FdtdStiffString fdtd_;
};

// Polyphonic Physical Modeling Piano Synthesizer
class PianoSynth
{
public:
    static constexpr int kMaxVoices = 24;

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        peakDecay_ = physix_rt::expDecayPole(0.0052, fs_);
        for (auto& v : voices_)
            v.prepare(fs_);
        soundboard_.prepare(fs_);
        lastBridgeSum_  = 0.0;
        scopeWriteIdx_  = 0;
        lastVoiceIndex_ = 0;
    }

    void reset()
    {
        for (auto& v : voices_)
            v.reset();
        soundboard_.reset();
        lastBridgeSum_ = 0.0;
    }

    void setCommutedIR(CommutedExciter::SharedIR ir, double irSampleRate)
    {
        for (auto& v : voices_)
            v.setCommutedIR(ir, irSampleRate);
    }

    void setParameters(const PianoParams& newParams)
    {
        const bool sustainChanged = (newParams.sustainPedal != params_.sustainPedal);
        const bool decayChanged   = (std::abs(newParams.soundboardDecay - params_.soundboardDecay) > 1.0e-4);
        const bool stringParamsChanged =
            (newParams.wgInterp != params_.wgInterp)
            || (std::abs(newParams.strikePosition - params_.strikePosition) > 1.0e-5)
            || (std::abs(newParams.inharmonicityScale - params_.inharmonicityScale) > 1.0e-5)
            || (std::abs(newParams.airDamping - params_.airDamping) > 1.0e-5)
            || (std::abs(newParams.viscoelasticLoss - params_.viscoelasticLoss) > 1.0e-5)
            || (std::abs(newParams.unisonDetuneCents - params_.unisonDetuneCents) > 1.0e-5)
            || (std::abs(newParams.pickupPosition - params_.pickupPosition) > 1.0e-5);

        params_ = newParams;

        if (decayChanged)
            soundboard_.updateDecay(params_.soundboardDecay);

        for (auto& v : voices_)
        {
            if (sustainChanged)
                v.onSustainChanged(params_.sustainPedal, params_);
            if (stringParamsChanged)
                v.updateParameters(params_);
        }
    }

    const PianoParams& getParameters() const noexcept { return params_; }

    void noteOn(int midiNote, double velocity01)
    {
        // Re-trigger same note if already active, else pick free voice or steal oldest
        int targetIdx = -1;
        for (int i = 0; i < kMaxVoices; ++i)
        {
            if (voices_[static_cast<size_t>(i)].isActive()
                && voices_[static_cast<size_t>(i)].getMidiNote() == midiNote)
            {
                targetIdx = i;
                break;
            }
        }

        if (targetIdx < 0)
        {
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (!voices_[static_cast<size_t>(i)].isActive())
                {
                    targetIdx = i;
                    break;
                }
            }
        }

        if (targetIdx < 0)
        {
            uint64_t oldestAge = 0;
            targetIdx = 0;
            for (int i = 0; i < kMaxVoices; ++i)
            {
                if (voices_[static_cast<size_t>(i)].getAge() >= oldestAge)
                {
                    oldestAge = voices_[static_cast<size_t>(i)].getAge();
                    targetIdx = i;
                }
            }
        }

        voices_[static_cast<size_t>(targetIdx)].noteOn(midiNote, velocity01, params_);
        soundboard_.triggerHammerThump(velocity01, midiNote);
        lastVoiceIndex_ = targetIdx;
    }

    void noteOff(int midiNote)
    {
        for (auto& v : voices_)
        {
            if (v.isActive() && v.getMidiNote() == midiNote)
                v.noteOff(params_);
        }
    }

    void setSustainPedal(bool down)
    {
        if (params_.sustainPedal == down)
            return;
        params_.sustainPedal = down;
        for (auto& v : voices_)
            v.onSustainChanged(down, params_);
    }

    void allNotesOff()
    {
        params_.sustainPedal = false;
        for (auto& v : voices_)
            v.forceRelease(params_);
    }

    void renderSample(float& outL, float& outR) noexcept
    {
        double bridgeSum = 0.0;
        double dryL      = 0.0;
        double dryR      = 0.0;
        double maxHammer = 0.0;

        const double sympLevel = params_.sustainPedal ? params_.sympatheticLevel : (params_.sympatheticLevel * 0.15);

        for (auto& v : voices_)
        {
            if (!v.isActive())
                continue;

            const double s = v.step(lastBridgeSum_, sympLevel);
            bridgeSum += s;
            maxHammer = std::max(maxHammer, v.getHammerForce());

            // Cached stereo piano key-position panning (bass left -> treble right)
            dryL += s * v.getPanL();
            dryR += s * v.getPanR();
        }

        lastBridgeSum_ = std::clamp(bridgeSum, -8.0, 8.0);
        peakHammerForce_ = physix_rt::flushDenormal(std::max(peakHammerForce_ * peakDecay_, maxHammer));

        // Modal soundboard radiation
        double boardL = 0.0, boardR = 0.0;
        soundboard_.process(lastBridgeSum_, boardL, boardR);

        const double mix = std::clamp(params_.soundboardMix, 0.0, 1.0);
        // Polyphonic headroom scaling (~ -15 dB) so big sustained chords stay 100% linear & clean
        const double gain = std::clamp(params_.masterGain, 0.0, 2.0) * 0.18;

        const double mixL = ((1.0 - 0.45 * mix) * dryL + mix * boardL) * gain;
        const double mixR = ((1.0 - 0.45 * mix) * dryR + mix * boardR) * gain;

        // Transparent safety ceiling: 100% linear below 0.85 (-1.4 dBFS), gentle knee above
        auto cleanLimit = [](double x) noexcept -> float
        {
            constexpr double kThresh = 0.85;
            constexpr double kKnee   = 0.14;
            const double ax = std::abs(x);
            if (ax <= kThresh)
                return static_cast<float>(x);
            const double limited = kThresh + kKnee * std::tanh((ax - kThresh) / kKnee);
            return static_cast<float>(x >= 0.0 ? limited : -limited);
        };

        outL = cleanLimit(mixL);
        outR = cleanLimit(mixR);

        scopeRing_[static_cast<size_t>(scopeWriteIdx_)] = 0.5f * (outL + outR);
        scopeWriteIdx_ = (scopeWriteIdx_ + 1) & 127;
    }

    SynthTelemetry captureTelemetry() const noexcept
    {
        SynthTelemetry t;
        int count = 0;
        for (const auto& v : voices_)
            if (v.isActive())
                ++count;
        t.activeVoices    = count;
        t.peakHammerForce = peakHammerForce_;

        const auto& v = voices_[static_cast<size_t>(lastVoiceIndex_)];
        t.lastMidiNote   = v.getMidiNote() >= 21 ? v.getMidiNote() : 60;
        t.lastF0         = v.getSpec().f0;
        t.lastB          = v.getSpec().B;
        t.lastCourant    = v.getFdtd().getCourantNumber();
        t.lastFdtdGridN  = v.getFdtd().getGridPoints();
        t.lastModalCount = v.getModal().getActiveModeCount();

        if (v.isActive() && v.usesFdtd())
            v.getFdtd().copyDisplacementProfile(t.stringProfile.data(), static_cast<int>(t.stringProfile.size()));
        else
            t.stringProfile.fill(0.0f);

        for (int i = 0; i < 128; ++i)
        {
            const int idx = (scopeWriteIdx_ + i) & 127;
            t.scopeSamples[static_cast<size_t>(i)] = scopeRing_[static_cast<size_t>(idx)];
        }
        return t;
    }

private:
    double fs_ = 48000.0;
    PianoParams params_{};
    std::array<PianoVoice, kMaxVoices> voices_{};
    ModalSoundboard soundboard_;

    double lastBridgeSum_   = 0.0;
    double peakHammerForce_ = 0.0;
    double peakDecay_       = 0.996;
    int    lastVoiceIndex_  = 0;
    int    scopeWriteIdx_   = 0;
    std::array<float, 128> scopeRing_{};
};

} // namespace physix
