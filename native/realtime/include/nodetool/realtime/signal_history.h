#pragma once
// Lock-free timestamped signal history for audio-to-render analysis values
// (realtime design 5.4, 8 D7h, 10.4, 11.4, RT-F20, RT-F39).
#include <algorithm>
#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <span>
#include <stdexcept>
#include <type_traits>
#include <vector>

namespace nt::realtime {

// Sample: continuous signal (level, spectrum, shared stateful control) returning
// the newest entry <= audibleFrame.
// Pulse: edge/event signal (onset) scanning (lastReadFrame, audibleFrame] so
// 1-hop impulses are never missed across 30/60/120 Hz video frame rates (RT-D7h).
enum class SignalMode : std::uint8_t {
    Sample = 0,
    Pulse = 1,
};

// One timestamped analysis entry (D7h): streamFrame is the stream frame at
// the end of the analysis window.
struct SignalEntry {
    std::uint64_t streamFrame = 0;
    std::array<double, 4> lanes{};
    std::uint32_t width = 1;
    std::uint32_t reserved = 0;
};
static_assert(std::is_trivially_copyable_v<SignalEntry>);

// Per-reader held state on the render (or offline host) thread so a late or
// empty lookup holds the previous entry without mutating SignalHistory.
struct SignalReadState {
    std::array<double, 4> lanes{};
    std::uint64_t streamFrame = 0;
    std::uint64_t lastReadFrame = 0;
    std::uint64_t lastAudibleFrame = 0;
    std::uint32_t width = 1;
    bool hasValue = false;
    bool hasRead = false;
};

struct SignalReadResult {
    std::array<double, 4> lanes{};
    std::uint64_t streamFrame = 0;
    std::uint32_t width = 1;
    bool hasValue = false;
    bool late = false;
    bool stale = false;
    bool readFailed = false;
};

struct SignalHistoryStats {
    std::uint64_t writes = 0;
    std::uint64_t reads = 0;
    std::uint64_t lateReads = 0;
    std::uint64_t staleReads = 0;
    std::uint64_t readFailures = 0;
};

// Bounded single-writer seqlock slot using atomic words so concurrent writes
// and reads are TSan-clean with zero locks (section 11.4).
class SignalSeqSlot {
    static constexpr std::size_t kWords = (sizeof(SignalEntry) + 7) / 8;

public:
    SignalSeqSlot() noexcept { store(SignalEntry{}); }

    void store(const SignalEntry& value) noexcept {
        std::array<std::uint64_t, kWords> words{};
        std::memcpy(words.data(), &value, sizeof(SignalEntry));
        const std::uint64_t s = m_seq.load(std::memory_order_relaxed);
        m_seq.store(s + 1, std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_release);
        for (std::size_t i = 0; i < kWords; ++i) {
            m_words[i].store(words[i], std::memory_order_relaxed);
        }
        m_seq.store(s + 2, std::memory_order_release);
    }

    bool tryLoad(SignalEntry& out, int attempts = 64) const noexcept {
        std::array<std::uint64_t, kWords> words{};
        for (int i = 0; i < attempts; ++i) {
            const std::uint64_t s1 = m_seq.load(std::memory_order_acquire);
            if ((s1 & 1u) != 0) { continue; }
            for (std::size_t w = 0; w < kWords; ++w) {
                words[w] = m_words[w].load(std::memory_order_relaxed);
            }
            std::atomic_thread_fence(std::memory_order_acquire);
            if (m_seq.load(std::memory_order_relaxed) != s1) { continue; }
            std::memcpy(&out, words.data(), sizeof(SignalEntry));
            return true;
        }
        return false;
    }

private:
    std::atomic<std::uint64_t> m_seq{0};
    std::array<std::atomic<std::uint64_t>, kWords> m_words{};
};

// Lock-free timestamped ring buffer of (streamFrame, value) entries (D7h, F20).
//
// Thread affinity:
// - Constructed on the prepare or host thread.
// - Single writer: analysis thread (live) or host thread (offline).
// - Lock-free reader: render thread (live) or host thread (offline).
// - Stats accessors: thread-safe (atomic counters).
class SignalHistory {
public:
    static constexpr std::size_t kDefaultCapacity = 512;
    static constexpr int kReadAttempts = 64;
    static constexpr std::uint32_t kMaxSignalId = 99999;

    explicit SignalHistory(std::uint32_t windowSize = 128,
                           std::uint32_t hopSize = 128,
                           std::uint32_t width = 1,
                           std::size_t capacity = kDefaultCapacity,
                           SignalMode mode = SignalMode::Sample)
        : m_windowSize(windowSize),
          m_hopSize(hopSize),
          m_width(std::clamp<std::uint32_t>(width, 1u, 4u)),
          m_mode(mode),
          m_capacity(nextPowerOfTwo(std::max<std::size_t>(capacity, 2))),
          m_mask(m_capacity - 1),
          m_slots(std::make_unique<SignalSeqSlot[]>(m_capacity)),
          m_firstDueFrame(windowSize > 0 ? windowSize : hopSize) {}

    ~SignalHistory() = default;
    SignalHistory(const SignalHistory&) = delete;
    SignalHistory& operator=(const SignalHistory&) = delete;
    SignalHistory(SignalHistory&&) = delete;
    SignalHistory& operator=(SignalHistory&&) = delete;

    std::uint32_t windowSize() const noexcept { return m_windowSize; }
    std::uint32_t hopSize() const noexcept { return m_hopSize; }
    std::uint32_t width() const noexcept { return m_width; }
    SignalMode mode() const noexcept { return m_mode; }
    std::size_t capacity() const noexcept { return m_capacity; }
    std::uint64_t firstDueFrame() const noexcept { return m_firstDueFrame.load(std::memory_order_acquire); }

    // Records the first stream frame at which an entry is due (e.g. swapStart + windowSize)
    // so warm-up reads before the first full window do not falsely count as lateReads (D7h).
    // Lock-free, zero allocations.
    void setFirstDueFrame(std::uint64_t frame) noexcept {
        m_firstDueFrame.store(frame, std::memory_order_release);
    }
    void setEpochIfEmpty(std::uint64_t startFrame) noexcept {
        if (m_writeCount.load(std::memory_order_acquire) == 0) {
            const std::uint64_t lead = m_windowSize > 0 ? m_windowSize : m_hopSize;
            m_firstDueFrame.store(startFrame + lead, std::memory_order_release);
        }
    }

    // Writer thread only. Appends one timestamped entry (non-decreasing streamFrame).
    // Zero allocations, zero locks.
    void write(std::uint64_t streamFrame, std::span<const double> lanes) noexcept {
        SignalEntry entry;
        entry.streamFrame = streamFrame;
        entry.width = std::clamp<std::uint32_t>(
            lanes.empty() ? m_width : static_cast<std::uint32_t>(lanes.size()), 1u, 4u);
        for (std::uint32_t i = 0; i < entry.width && i < lanes.size(); ++i) {
            entry.lanes[i] = lanes[i];
        }
        writeEntry(entry);
    }

    void writeScalar(std::uint64_t streamFrame, double value) noexcept {
        const std::array<double, 1> lanes{value};
        write(streamFrame, lanes);
    }

    void writeEntry(const SignalEntry& entry) noexcept {
        const std::uint64_t idx = m_writeCount.load(std::memory_order_relaxed);
        m_slots[static_cast<std::size_t>(idx & m_mask)].store(entry);
        m_writeCount.store(idx + 1, std::memory_order_release);
    }

    // Reader thread: finds the newest entry with entry.streamFrame <= audibleFrame
    // (D7h). Never extrapolates. Missing expected entry counts a late read and
    // holds the previous entry; entry older than 100 ms counts a stale read
    // and holds the entry. For SignalMode::Pulse (onset), scans the interval
    // (state.lastReadFrame, audibleFrame] so impulses are never missed across
    // 30/60/120 Hz frame rates. Zero allocations, zero locks.
    SignalReadResult readAt(std::uint64_t audibleFrame,
                            std::uint32_t sampleRate,
                            SignalReadState& state,
                            bool recordStats = true) const noexcept {
        SignalReadResult result;
        result.width = m_width;

        // Rewind safety: never leak a future entry when the timeline rewinds.
        if ((state.hasRead && audibleFrame < state.lastAudibleFrame) ||
            (state.hasValue && state.streamFrame > audibleFrame)) {
            state = SignalReadState{};
        }

        const std::uint64_t staleFrames = sampleRate / 10u; // 100 ms (D7h)
        const std::uint64_t firstDue = m_firstDueFrame.load(std::memory_order_acquire);

        const std::uint64_t count = m_writeCount.load(std::memory_order_acquire);
        const std::uint64_t oldest = count > m_capacity ? count - m_capacity : 0;

        bool found = false;
        bool readFailed = false;
        SignalEntry matched{};
        bool sawNewPulseEntry = false;
        double pulsePeak = 0.0;
        const bool isPulse = (m_mode == SignalMode::Pulse);
        const bool sameAudiblePulse = isPulse && state.hasRead && audibleFrame == state.lastAudibleFrame;

        for (std::uint64_t i = count; i > oldest; --i) {
            SignalEntry candidate{};
            if (!m_slots[static_cast<std::size_t>((i - 1) & m_mask)].tryLoad(candidate, kReadAttempts)) {
                readFailed = true;
                break;
            }
            if (candidate.streamFrame <= audibleFrame) {
                if (!found) {
                    matched = candidate;
                    found = true;
                }
                if (!isPulse) { break; }
                if (state.hasRead && candidate.streamFrame <= state.lastReadFrame) {
                    break;
                }
                sawNewPulseEntry = true;
                if (candidate.lanes[0] > pulsePeak) { pulsePeak = candidate.lanes[0]; }
            }
        }

        if (found) {
            result.streamFrame = matched.streamFrame;
            result.width = matched.width;
            result.hasValue = true;
            if (isPulse) {
                if (sameAudiblePulse) {
                    result.lanes = state.lanes;
                } else {
                    result.lanes.fill(0.0);
                    result.lanes[0] = sawNewPulseEntry ? pulsePeak : 0.0;
                }
            } else {
                result.lanes = matched.lanes;
            }
            state.lanes = result.lanes;
            state.streamFrame = matched.streamFrame;
            state.width = matched.width;
            state.hasValue = true;
            if (recordStats) {
                state.lastReadFrame = matched.streamFrame;
                state.lastAudibleFrame = audibleFrame;
                state.hasRead = true;
            }
            // Phase-invariant lateness across live plan swaps: when the next
            // hop after matched.streamFrame is already due at audibleFrame,
            // that entry is missing (late read, D7h).
            const bool missedNextHop = m_hopSize > 0
                ? (audibleFrame - matched.streamFrame) >= m_hopSize
                : (matched.streamFrame < audibleFrame);
            if (missedNextHop) {
                result.late = true;
            }
            if (staleFrames > 0 && (audibleFrame - matched.streamFrame) > staleFrames) {
                result.stale = true;
            }
        } else {
            // No entry <= audibleFrame available (empty, all entries are in the
            // future, or bounded seqlock read failed): hold previous entry only
            // if its timestamp is not in the future.
            const bool canHold = state.hasValue && state.streamFrame <= audibleFrame;
            result.lanes = canHold ? state.lanes : std::array<double, 4>{};
            result.streamFrame = canHold ? state.streamFrame : 0;
            result.width = canHold ? state.width : m_width;
            result.hasValue = canHold;
            result.readFailed = readFailed;
            const bool isDue = firstDue > 0 ? (audibleFrame >= firstDue) : (audibleFrame > 0);
            if (isDue) {
                result.late = true;
            }
            if (canHold && staleFrames > 0 && (audibleFrame - state.streamFrame) > staleFrames) {
                result.stale = true;
            }
        }

        if (recordStats) {
            m_reads.fetch_add(1, std::memory_order_relaxed);
            if (result.late) { m_lateReads.fetch_add(1, std::memory_order_relaxed); }
            if (result.stale) { m_staleReads.fetch_add(1, std::memory_order_relaxed); }
            if (result.readFailed) { m_readFailures.fetch_add(1, std::memory_order_relaxed); }
        }
        return result;
    }

    SignalHistoryStats stats() const noexcept {
        return {
            m_writeCount.load(std::memory_order_acquire),
            m_reads.load(std::memory_order_relaxed),
            m_lateReads.load(std::memory_order_relaxed),
            m_staleReads.load(std::memory_order_relaxed),
            m_readFailures.load(std::memory_order_relaxed)
        };
    }

    // Host/prepare thread while stopped.
    void reset() noexcept {
        m_writeCount.store(0, std::memory_order_release);
        m_firstDueFrame.store(m_windowSize > 0 ? m_windowSize : m_hopSize, std::memory_order_release);
        m_reads.store(0, std::memory_order_relaxed);
        m_lateReads.store(0, std::memory_order_relaxed);
        m_staleReads.store(0, std::memory_order_relaxed);
        m_readFailures.store(0, std::memory_order_relaxed);
    }

private:
    static constexpr std::size_t nextPowerOfTwo(std::size_t value) noexcept {
        std::size_t power = 1;
        while (power < value && power < (std::size_t{1} << 20u)) { power <<= 1u; }
        return power;
    }

    std::uint32_t m_windowSize;
    std::uint32_t m_hopSize;
    std::uint32_t m_width;
    SignalMode m_mode;
    std::size_t m_capacity;
    std::size_t m_mask;
    std::unique_ptr<SignalSeqSlot[]> m_slots;
    std::atomic<std::uint64_t> m_writeCount{0};
    std::atomic<std::uint64_t> m_firstDueFrame{0};
    mutable std::atomic<std::uint64_t> m_reads{0};
    mutable std::atomic<std::uint64_t> m_lateReads{0};
    mutable std::atomic<std::uint64_t> m_staleReads{0};
    mutable std::atomic<std::uint64_t> m_readFailures{0};
};

// Fixed-layout collection of SignalHistory channels owned by a prepared
// analysis plan (live) or offline run. Shared immutably (structure never
// changes after construction) between the analysis writer and render reader.
//
// Thread affinity:
// - Structure built on prepare/host thread; immutable thereafter.
// - Each channel follows SignalHistory's single-writer / lock-free-reader rules.
class SignalHistoryBank {
public:
    SignalHistoryBank() = default;

    // Prepare/host thread only (before publication). Returns nullptr if id > kMaxSignalId.
    SignalHistory* tryCreate(std::uint32_t id,
                             std::uint32_t windowSize = 128,
                             std::uint32_t hopSize = 128,
                             std::uint32_t width = 1,
                             std::size_t capacity = SignalHistory::kDefaultCapacity,
                             SignalMode mode = SignalMode::Sample) {
        if (id > SignalHistory::kMaxSignalId) { return nullptr; }
        auto hist = std::make_shared<SignalHistory>(windowSize, hopSize, width, capacity, mode);
        if (!attach(id, hist)) { return nullptr; }
        return hist.get();
    }

    SignalHistory& create(std::uint32_t id,
                          std::uint32_t windowSize = 128,
                          std::uint32_t hopSize = 128,
                          std::uint32_t width = 1,
                          std::size_t capacity = SignalHistory::kDefaultCapacity,
                          SignalMode mode = SignalMode::Sample) {
        auto* hist = tryCreate(id, windowSize, hopSize, width, capacity, mode);
        if (!hist) { throw std::out_of_range("Signal id exceeds maximum"); }
        return *hist;
    }

    // Prepare/host thread only: attaches a preserved or newly created shared
    // SignalHistory to `id` (shared ownership enables state preservation across swaps).
    bool attach(std::uint32_t id, std::shared_ptr<SignalHistory> history) {
        if (id > SignalHistory::kMaxSignalId || !history) { return false; }
        if (m_signals.size() <= id) { m_signals.resize(static_cast<std::size_t>(id) + 1); }
        m_signals[id] = std::move(history);
        return true;
    }

    // Audio/prepare thread (zero alloc, lock-free): anchors warm-up firstDueFrame
    // for any newly-created unwritten channel on plan activation.
    void setEpochIfEmpty(std::uint64_t startFrame) const noexcept {
        for (const auto& signal : m_signals) {
            if (signal) { signal->setEpochIfEmpty(startFrame); }
        }
    }

    SignalHistory* get(std::uint32_t id) noexcept {
        return id < m_signals.size() ? m_signals[id].get() : nullptr;
    }

    const SignalHistory* get(std::uint32_t id) const noexcept {
        return id < m_signals.size() ? m_signals[id].get() : nullptr;
    }

    std::size_t size() const noexcept { return m_signals.size(); }

    SignalHistoryStats stats() const noexcept {
        SignalHistoryStats total;
        for (const auto& signal : m_signals) {
            if (!signal) { continue; }
            const auto s = signal->stats();
            total.writes += s.writes;
            total.reads += s.reads;
            total.lateReads += s.lateReads;
            total.staleReads += s.staleReads;
            total.readFailures += s.readFailures;
        }
        return total;
    }

private:
    // Shared ownership allows unchanged SignalHistory channels to survive plan swaps
    // while prior SignalHistoryBank revisions remain readable until retired.
    std::vector<std::shared_ptr<SignalHistory>> m_signals;
};

} // namespace nt::realtime
