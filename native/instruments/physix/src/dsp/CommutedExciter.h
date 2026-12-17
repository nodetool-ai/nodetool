#pragma once

#include "PianoParameters.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <vector>

namespace physix
{

// Commuted Piano Synthesis Exciter (Smith & Karjalainen):
// Stores a short mono Hammer + Soundboard Excitation IR (e.g. first 60-80 ms of a
// 2D Spruce Soundboard FDTD or recorded bridge-knock IR) and injects it directly
// into the Digital Waveguide string through a velocity- and register-dependent
// felt-hardness filter.
class CommutedExciter
{
public:
    using SharedIR = std::shared_ptr<const std::vector<float>>;

    struct IrSnapshot
    {
        const float* data = nullptr;
        size_t       size = 0;
        double       fs   = 48000.0;
    };

    void prepare(double sampleRate)
    {
        fs_ = std::max(8000.0, sampleRate);
        if (fallbackIr_.empty())
            buildFallbackIR();
        if (publishedIr_.load(std::memory_order_acquire) == nullptr)
        {
            fallbackSnap_ = { fallbackIr_.data(), fallbackIr_.size(), fs_ };
            publishedIr_.store(&fallbackSnap_, std::memory_order_release);
        }
        reset();
    }

    void reset() noexcept
    {
        active_    = false;
        readPos_   = 0.0;
        lp1_       = 0.0;
        lp2_       = 0.0;
        lastForce_ = 0.0;
        activeSnap_ = publishedIr_.load(std::memory_order_acquire);
    }

    // Control-thread safe: publishes an immutable raw snapshot atomically and retains
    // the backing vector off-thread so the audio thread never touches shared_ptr refcounts or delete.
    void setSharedIR(SharedIR newIR, double irSampleRate)
    {
        if (newIR && !newIR->empty())
        {
            auto holder = std::make_unique<IrHolder>();
            holder->storage = std::move(newIR);
            holder->snap = { holder->storage->data(), holder->storage->size(), std::max(8000.0, irSampleRate) };
            const IrSnapshot* ptr = &holder->snap;
            retiredIrs_.push_back(std::move(holder));
            publishedIr_.store(ptr, std::memory_order_release);
        }
    }

    void trigger(double velocity01, const NotePhysicalSpec& spec, const PianoParams& params) noexcept
    {
        activeSnap_ = publishedIr_.load(std::memory_order_acquire);
        if (activeSnap_ == nullptr || activeSnap_->data == nullptr || activeSnap_->size < 2)
        {
            active_ = false;
            return;
        }

        const double v = std::clamp(velocity01, 0.03, 1.0);
        const double keyNorm = std::clamp((static_cast<double>(spec.midiNote) - 21.0) / 87.0, 0.0, 1.0);

        // Velocity-dependent felt hardness lowpass (2-pole):
        const double stiffScale = std::clamp(params.hammerStiffness, 0.15, 4.0);
        const double fc = (850.0 + 6200.0 * std::pow(v, 1.55)) * std::pow(stiffScale, 0.65)
                          * (0.65 + 0.75 * keyNorm);
        lpAlpha_ = 1.0 - std::exp(-kTwoPi * std::min(fc, 0.42 * fs_) / fs_);

        // Slight time-compression in treble (shorter hammer contact time on short treble strings)
        const double registerSpeed = 0.75 + 0.75 * keyNorm;
        stepInc_ = (activeSnap_->fs / fs_) * registerSpeed;

        // Amplitude scaling calibrated to match Hunt-Crossley hammer loudness across all 88 keys
        gain_ = 36.0 * std::pow(v, 1.45) * (1.0 + 0.35 * keyNorm);

        readPos_   = 0.0;
        lp1_       = 0.0;
        lp2_       = 0.0;
        lastForce_ = 0.0;
        active_    = true;
    }

    // Returns equivalent hammer-soundboard force (N) to inject into the waveguide string
    double step() noexcept
    {
        const IrSnapshot* snap = activeSnap_;
        if (!active_ || snap == nullptr || snap->data == nullptr || snap->size < 2)
        {
            lastForce_ = 0.0;
            return 0.0;
        }

        const size_t n = snap->size;
        const size_t i0 = static_cast<size_t>(readPos_);
        if (i0 + 1 >= n)
        {
            active_    = false;
            lastForce_ = 0.0;
            return 0.0;
        }

        const double frac = readPos_ - static_cast<double>(i0);
        const double raw  = (1.0 - frac) * static_cast<double>(snap->data[i0])
                            + frac * static_cast<double>(snap->data[i0 + 1]);
        readPos_ += stepInc_;

        // 2-pole felt hardness filter (with portable denormal flush)
        lp1_ += lpAlpha_ * (raw - lp1_);
        lp2_ += lpAlpha_ * (lp1_ - lp2_);
        if (std::abs(lp1_) < 1.0e-24) lp1_ = 0.0;
        if (std::abs(lp2_) < 1.0e-24) lp2_ = 0.0;

        lastForce_ = lp2_ * gain_;
        return lastForce_;
    }

    bool   isActive() const noexcept     { return active_; }
    double getLastForce() const noexcept { return std::abs(lastForce_); }

private:
    struct IrHolder
    {
        SharedIR   storage;
        IrSnapshot snap{};
    };

    // Analytical wooden soundboard + felt-impulse fallback (built once in prepare())
    void buildFallbackIR()
    {
        const int len = std::max(64, static_cast<int>(0.065 * fs_));
        fallbackIr_.assign(static_cast<size_t>(len), 0.0f);
        uint32_t rng = 0x13579BDFu;
        double peak = 1.0e-9;

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / fs_;
            double pulse = 0.0;
            if (t < 0.0018)
                pulse = 0.5 * (1.0 - std::cos(kTwoPi * t / 0.0018));

            const double wood = 0.35 * std::sin(kTwoPi * 165.0 * t) * std::exp(-38.0 * t)
                                + 0.25 * std::sin(kTwoPi * 312.0 * t) * std::exp(-52.0 * t)
                                + 0.18 * std::sin(kTwoPi * 580.0 * t) * std::exp(-68.0 * t)
                                + 0.12 * std::sin(kTwoPi * 1140.0 * t) * std::exp(-95.0 * t);

            rng = rng * 1664525u + 1013904223u;
            const double noise = (static_cast<double>(rng & 0xFFFFu) / 32768.0 - 1.0) * 0.18 * std::exp(-110.0 * t);

            double env = 1.0;
            if (i > len - 400)
                env = static_cast<double>(len - i) / 400.0;

            const double v = (pulse + wood + noise) * env;
            fallbackIr_[static_cast<size_t>(i)] = static_cast<float>(v);
            peak = std::max(peak, std::abs(v));
        }

        for (float& s : fallbackIr_)
            s = static_cast<float>(s / peak);
    }

    double                        fs_          = 48000.0;
    std::vector<float>            fallbackIr_;
    IrSnapshot                    fallbackSnap_{};
    std::vector<std::unique_ptr<IrHolder>> retiredIrs_;
    std::atomic<const IrSnapshot*> publishedIr_{ nullptr };
    const IrSnapshot*             activeSnap_  = nullptr;
    bool                          active_      = false;
    double                        readPos_     = 0.0;
    double                        stepInc_     = 1.0;
    double                        lpAlpha_     = 0.3;
    double                        lp1_         = 0.0;
    double                        lp2_         = 0.0;
    double                        gain_        = 10.0;
    double                        lastForce_   = 0.0;
};

} // namespace physix
