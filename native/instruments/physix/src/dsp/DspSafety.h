#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace physix_rt
{

inline constexpr double kTwoPi = 6.28318530717958647692;

inline double flushDenormal(double x) noexcept
{
    return (std::abs(x) < 1.0e-24) ? 0.0 : x;
}

inline float flushDenormal(float x) noexcept
{
    return (std::abs(x) < 1.0e-20f) ? 0.0f : x;
}

inline double dcPoleFromCutoff(double fcHz, double fs) noexcept
{
    const double safeFs = std::max(8000.0, fs);
    const double fc     = std::clamp(fcHz, 0.5, 0.45 * safeFs);
    return std::exp(-kTwoPi * fc / safeFs);
}

// Convert a 1-pole feedback LP coefficient calibrated at 48 kHz (c = exp(-2*pi*fc/48000))
// to the exact equivalent cutoff at any sample rate fs: c(fs) = exp(-2*pi*fc/fs).
inline double fdnLpFromRef48k(double coeff48k, double fs) noexcept
{
    const double safeFs = std::max(8000.0, fs);
    const double c48    = std::clamp(coeff48k, 1.0e-6, 0.9999);
    const double fc     = -48000.0 * std::log(c48) / kTwoPi;
    return std::exp(-kTwoPi * std::min(fc, 0.45 * safeFs) / safeFs);
}

inline double expDecayPole(double tauSec, double fs) noexcept
{
    const double safeFs = std::max(8000.0, fs);
    return std::exp(-1.0 / std::max(1.0, tauSec * safeFs));
}

inline double expSmoothAlpha(double tauSec, double fs) noexcept
{
    return 1.0 - expDecayPole(tauSec, fs);
}

// Wait-free SPSC triple buffer for real-time audio-to-UI telemetry snapshots.
// Audio thread calls publish() with zero locks, zero allocations, and a single atomic exchange.
// UI thread calls read() lock-freely with zero data races.
template <typename T>
class TripleBuffer
{
public:
    static_assert(std::atomic<uint32_t>::is_always_lock_free,
                  "TripleBuffer requires lock-free 32-bit atomics");

    TripleBuffer() = default;

    void publish(const T& value) noexcept
    {
        slots_[static_cast<size_t>(writeIdx_)] = value;
        const uint32_t nextMid = static_cast<uint32_t>(writeIdx_) | kDirtyBit;
        const uint32_t prevMid = midState_.exchange(nextMid, std::memory_order_acq_rel);
        writeIdx_ = static_cast<int>(prevMid & kIndexMask);
    }

    T read() const noexcept
    {
        const uint32_t cur = midState_.load(std::memory_order_acquire);
        if ((cur & kDirtyBit) != 0u)
        {
            const uint32_t prev = midState_.exchange(static_cast<uint32_t>(readIdx_), std::memory_order_acq_rel);
            readIdx_ = static_cast<int>(prev & kIndexMask);
        }
        return slots_[static_cast<size_t>(readIdx_)];
    }

private:
    static constexpr uint32_t kIndexMask = 3u;
    static constexpr uint32_t kDirtyBit  = 4u;

    std::array<T, 3>              slots_{};
    int                           writeIdx_ = 0;
    mutable int                   readIdx_  = 1;
    mutable std::atomic<uint32_t> midState_{ 2u };
};

} // namespace physix_rt
