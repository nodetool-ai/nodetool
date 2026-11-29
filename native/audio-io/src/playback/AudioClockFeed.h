#pragma once

// The shared state of the audio-master clock (DESIGN.md D21). Three writers,
// each with its own seqlock, so no side ever blocks another:
//   - the transport (PlaybackClock, GUI thread) writes the newest command:
//     play, pause, seek, or a rate change;
//   - the device callback (real time) writes the buffer pair
//     (framesRendered, hostTimeNs) at the start of each buffer and the anchor
//     it rendered that buffer with;
//   - the engine (any non-real-time thread) writes the device facts: running,
//     the sample rate, the output latency, and a generation that changes with
//     each device start or reroute.
// The callback side of the protocol is `CallbackClockDriver`, which the real
// device callback and the fake device of the tests both run.

#include "audio/AudioCpuMeter.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <type_traits>
#include <utility>

namespace nt::playback {

// A single-writer seqlock for a trivially copyable value. Reads never block
// the writer; a read that overlaps a write retries.
template <typename T>
class SeqLock {
    static_assert(std::is_trivially_copyable_v<T>);
    static constexpr std::size_t kWords = (sizeof(T) + 7) / 8;

public:
    SeqLock() { store(T{}); }

    void store(const T& value) {
        std::uint64_t words[kWords] = {};
        std::memcpy(words, &value, sizeof(T));
        const std::uint64_t s = m_seq.load(std::memory_order_relaxed);
        m_seq.store(s + 1, std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_release);
        for (std::size_t i = 0; i < kWords; ++i) m_words[i].store(words[i], std::memory_order_relaxed);
        m_seq.store(s + 2, std::memory_order_release);
    }

    // One read that gives up after `attempts` tries while a write is in
    // progress, and leaves `out` unchanged then. The device callback reads
    // with it: a writer descheduled mid-write must not stall the callback.
    bool tryLoad(T& out, int attempts) const {
        std::uint64_t words[kWords];
        for (int i = 0; i < attempts; ++i) {
            const std::uint64_t s1 = m_seq.load(std::memory_order_acquire);
            if (s1 & 1u) continue;
            for (std::size_t w = 0; w < kWords; ++w) words[w] = m_words[w].load(std::memory_order_relaxed);
            std::atomic_thread_fence(std::memory_order_acquire);
            if (m_seq.load(std::memory_order_relaxed) != s1) continue;
            std::memcpy(&out, words, sizeof(T));
            return true;
        }
        return false;
    }

    // Tests only: hold the lock in its writing state, as a writer that was
    // descheduled after it began a write.
    void holdWriteForTest() { m_seq.fetch_add(1); }
    void releaseWriteForTest() { m_seq.fetch_add(1); }

    // Blocks until a coherent value is read. Not for the device callback.
    T load() const {
        std::uint64_t words[kWords];
        for (;;) {
            const std::uint64_t s1 = m_seq.load(std::memory_order_acquire);
            if (s1 & 1u) continue;
            for (std::size_t i = 0; i < kWords; ++i) words[i] = m_words[i].load(std::memory_order_relaxed);
            std::atomic_thread_fence(std::memory_order_acquire);
            if (m_seq.load(std::memory_order_relaxed) == s1) break;
        }
        T value;
        std::memcpy(&value, words, sizeof(T));
        return value;
    }

private:
    std::atomic<std::uint64_t> m_seq{0};
    std::atomic<std::uint64_t> m_words[kWords];
};

// The reader a realtime thread uses (realtime design 11.4, RT-F36): bounded
// reads only. A read that overlaps a write `Attempts` times keeps the last
// coherent value and adds to `failedReads()`. It has no blocking `load()`.
// Thread affinity: one realtime thread owns the reader. The SeqLock it
// borrows must outlive it.
template <typename T, int Attempts = 64>
class RealtimeSeqLockReader {
    static_assert(Attempts > 0);

public:
    explicit RealtimeSeqLockReader(const SeqLock<T>& lock) : m_lock(lock) {}

    // Copies the newest coherent value into `out`, or leaves `out` unchanged
    // and returns false when every attempt overlapped a write.
    bool tryLoad(T& out) {
        if (m_lock.tryLoad(out, Attempts)) return true;
        ++m_failedReads;
        return false;
    }

    std::uint64_t failedReads() const { return m_failedReads; }
    static constexpr int attempts() { return Attempts; }

private:
    const SeqLock<T>& m_lock;
    std::uint64_t m_failedReads = 0;
};

// The newest transport request. `seq` grows by 1 per command. Every command
// also carries the newest seek, so a rate change sent before a seek has
// started cannot hide that seek.
struct TransportCommand {
    std::uint64_t seq = 0;
    bool playing = false;
    double rate = 1.0;
    // The newest seek: play and seek start a new timeline position, and the
    // PCM rings are refilled from `seekMs`. A command whose `seekSeq` the
    // callback has already started (a rate change, a pause) continues the
    // timeline from where the current anchor has it.
    std::uint64_t seekSeq = 0;
    double seekMs = 0.0;
    std::int64_t seekIssuedNs = 0;  // monotonic time of the seek
    // A paused seek made by dragging the playhead: the device plays a short
    // burst of the mix at `seekMs` so the drag is audible.
    bool scrub = false;
    bool keepPitch = false;
    // The loop the device crosses by itself (MUSIC-MODE.md MD19): at
    // `loopEndMs` the callback continues at `loopStartMs` with no seek. Set
    // only while the loop is on, the rate is 1 and the device is the clock.
    // Both are negative when the transport loops by seeking, or not at all.
    double loopStartMs = -1.0;
    double loopEndMs = -1.0;
};

// The mapping the callback renders with: device frame `frame` carries
// timeline time `timelineMs`, and each later frame `rate / sampleRate`
// seconds more.
struct AudioAnchor {
    std::uint64_t commandSeq = 0;
    std::uint64_t seekSeq = 0;  // the seek command whose PCM this anchor reads
    std::int64_t frame = 0;
    double timelineMs = 0.0;
    double rate = 1.0;
    bool playing = false;
    bool seek = false;
    bool keepPitch = false;
};

// The anchors the callback keeps: enough for every command whose frames can
// still be in the output latency. More than this many commands inside the
// latency read the oldest kept anchor for the older frames.
constexpr int kAnchorHistory = 32;

// What the callback publishes at the start of each buffer.
struct CallbackState {
    std::int64_t framesAtStart = 0;  // frames rendered before this buffer
    std::int64_t hostTimeNs = 0;     // monotonic time at the start of this buffer
    std::int64_t bufferFrames = 0;   // frames in this buffer
    // The newest anchors, oldest first; the last one starts at or before this
    // buffer. Always at least one.
    std::int32_t anchorCount = 1;
    AudioAnchor anchors[kAnchorHistory];

    const AudioAnchor& cur() const { return anchors[anchorCount - 1]; }
};

struct DeviceInfo {
    bool running = false;
    double sampleRate = 48000.0;
    double outputLatencySec = 0.0;
    std::uint64_t generation = 0;
};

class AudioClockFeed {
public:
    SeqLock<TransportCommand> command;
    SeqLock<CallbackState> callback;
    SeqLock<DeviceInfo> device;
    audio::AudioCpuMeter cpu;
};

// The audible timeline time at monotonic time `nowNs` (D21 steps 2 and 4),
// from one callback publication and the device facts the clock anchored to.
// Returns the time with `held` set when the newest anchor is a seek or a play
// start that is not audible yet: the playhead then holds at its target.
struct AudioReading {
    double timelineMs = 0.0;
    double audibleFrames = 0.0;
    bool held = false;
};
AudioReading audibleTimeline(const CallbackState& cb, const DeviceInfo& device, std::int64_t nowNs);

// The callback half of the protocol. `beginBlock` runs at the start of each
// device buffer: it takes the newest command, starts it when it can, and
// publishes the buffer pair. It never locks or allocates.
class CallbackClockDriver {
public:
    // A seek waits for its PCM up to this long after the command (D22).
    static constexpr std::int64_t kStartDeadlineNs = 300'000'000;

    explicit CallbackClockDriver(AudioClockFeed& feed) : m_feed(feed) {}

    // `pcmReadyForSeek(seq)` answers whether the rings for that seek command
    // are primed. Returns the anchor to render this block with.
    template <typename Ready>
    AudioAnchor beginBlock(std::int64_t hostTimeNs, std::int64_t frames, double sampleRate, Ready&& pcmReadyForSeek) {
        return beginBlock(hostTimeNs, frames, sampleRate, std::forward<Ready>(pcmReadyForSeek),
                          [](std::uint64_t, double) { return false; });
    }

    // The same, for a device that crosses a loop by itself. When the block
    // reaches the command's `loopEndMs`, `wrapReady(seekSeq, loopStartMs)`
    // answers whether PCM from the loop start is primed, and claims it when
    // it is. The driver then adds an anchor at the wrap frame that carries
    // `loopStartMs`, and publishes it with this block, so the playhead wraps
    // when the wrapped audio is heard. `wrapOffset()` gives the frame in the
    // block. A wrap that is not ready is a miss: the block keeps the old
    // anchor, and the transport seeks once it sees the range end.
    template <typename Ready, typename WrapReady>
    AudioAnchor beginBlock(std::int64_t hostTimeNs, std::int64_t frames, double sampleRate, Ready&& pcmReadyForSeek,
                           WrapReady&& wrapReady) {
        // A bounded read: while the transport is mid-write, keep the last
        // coherent command for this block.
        TransportCommand cmd = m_lastCommand;
        if (m_feed.command.tryLoad(cmd, kCommandReadAttempts)) m_lastCommand = cmd;
        if (cmd.seq != m_cur.commandSeq) {
            if (cmd.seekSeq == m_cur.seekSeq) {
                // Continue the timeline exactly where the old anchor has it.
                AudioAnchor next = m_cur;
                next.commandSeq = cmd.seq;
                next.timelineMs = timelineAt(m_cur, m_framesRendered, sampleRate);
                next.frame = m_framesRendered;
                next.rate = cmd.rate;
                next.playing = cmd.playing;
                next.keepPitch = cmd.keepPitch;
                next.seek = false;
                startAnchor(next);
            } else {
                const bool ready = pcmReadyForSeek(cmd.seekSeq);
                if (!cmd.playing || ready || hostTimeNs - cmd.seekIssuedNs >= kStartDeadlineNs) {
                    AudioAnchor next;
                    next.commandSeq = cmd.seq;
                    next.seekSeq = cmd.seekSeq;
                    next.frame = m_framesRendered;
                    next.timelineMs = cmd.seekMs;
                    next.rate = cmd.rate;
                    next.playing = cmd.playing;
                    next.keepPitch = cmd.keepPitch;
                    next.seek = true;
                    if (cmd.playing) {
                        m_lastStartNs = hostTimeNs;
                        m_lastStartIssuedNs = cmd.seekIssuedNs;
                        m_lastStartLate = !ready;
                    }
                    startAnchor(next);
                }
                // Else: a play or seek still waits for its PCM. This block
                // renders with the old anchor if it plays, or silence.
            }
        }
        m_seekPending = cmd.seekSeq != m_cur.seekSeq;
        const AudioAnchor used = m_cur;
        m_wrapOffset = -1;
        m_wrapMissed = false;
        if (!m_seekPending && m_cur.playing && m_cur.rate == 1.0 && !m_cur.keepPitch && cmd.loopEndMs > cmd.loopStartMs &&
            cmd.loopStartMs >= 0.0) {
            // Frame i of this block carries t0 + i frames. The wrap comes at
            // the first frame at or past the loop end, and the frames before
            // it play from the current PCM. The 1e-6 frame tolerance absorbs
            // the rounding of a whole-frame loop length. An end less than one
            // frame behind the block start lay inside the last frame of the
            // block before, which had no frame at or past it: this block
            // wraps at its frame 0. An end further behind that this pass has
            // not wrapped at is a miss.
            const double t0 = timelineAt(m_cur, m_framesRendered, sampleRate);
            const double toEnd = (cmd.loopEndMs - t0) * sampleRate / 1000.0;
            const double wrapAt = std::max(0.0, std::ceil(toEnd - 1e-6));
            if (toEnd - 1e-6 > -1.0 && wrapAt < static_cast<double>(frames)) {
                if (wrapReady(m_cur.seekSeq, cmd.loopStartMs)) {
                    AudioAnchor next = m_cur;
                    next.frame = m_framesRendered + static_cast<std::int64_t>(wrapAt);
                    next.timelineMs = cmd.loopStartMs;
                    next.seek = false;
                    startAnchor(next);
                    m_wrapOffset = static_cast<std::int64_t>(wrapAt);
                } else {
                    m_wrapMissed = true;
                    m_passEnded = true;
                }
            } else if (toEnd - 1e-6 <= -1.0 && !m_passEnded) {
                m_wrapMissed = true;
                m_passEnded = true;
            }
        }
        CallbackState st;
        st.framesAtStart = m_framesRendered;
        st.hostTimeNs = hostTimeNs;
        st.bufferFrames = frames;
        st.anchorCount = m_anchorCount;
        for (int i = 0; i < m_anchorCount; ++i) st.anchors[i] = m_anchors[i];
        m_feed.callback.store(st);
        m_framesRendered += frames;
        return used;
    }

    // The frame of the last block at which it wrapped to the loop start, or
    // -1 when it did not.
    std::int64_t wrapOffset() const { return m_wrapOffset; }
    // The last block reached the loop end with no wrap PCM ready, or found
    // the end already behind it with no wrap. Once per pass.
    bool wrapMissed() const { return m_wrapMissed; }
    // The command the last block ran with.
    const TransportCommand& command() const { return m_lastCommand; }

    // Timeline time of device frame `frame` under `a`.
    static double timelineAt(const AudioAnchor& a, std::int64_t frame, double sampleRate) {
        if (!a.playing) return a.timelineMs;
        return a.timelineMs + static_cast<double>(frame - a.frame) / sampleRate * 1000.0 * a.rate;
    }

    std::int64_t framesRendered() const { return m_framesRendered; }
    // True while a seek or play waits for its PCM: the block plays silence.
    bool seekPending() const { return m_seekPending; }
    // The last play start: the callback time it began and the command time.
    std::int64_t lastStartNs() const { return m_lastStartNs; }
    std::int64_t lastStartIssuedNs() const { return m_lastStartIssuedNs; }
    bool lastStartLate() const { return m_lastStartLate; }

private:
    void startAnchor(const AudioAnchor& next) {
        if (m_anchorCount == kAnchorHistory) {
            for (int i = 1; i < kAnchorHistory; ++i) m_anchors[i - 1] = m_anchors[i];
            --m_anchorCount;
        }
        m_anchors[m_anchorCount++] = next;
        m_cur = next;
        m_passEnded = false;
    }

    AudioClockFeed& m_feed;
    std::int64_t m_framesRendered = 0;
    static constexpr int kCommandReadAttempts = 64;
    TransportCommand m_lastCommand;
    AudioAnchor m_anchors[kAnchorHistory];
    int m_anchorCount = 1;
    AudioAnchor m_cur;
    std::int64_t m_lastStartNs = 0;
    std::int64_t m_lastStartIssuedNs = 0;
    bool m_lastStartLate = false;
    bool m_seekPending = false;
    std::int64_t m_wrapOffset = -1;
    bool m_wrapMissed = false;
    // The current anchor reached the loop end with no wrap, and that miss
    // was reported. A new anchor (a wrap, a seek, any command) clears it.
    bool m_passEnded = false;
};

}  // namespace nt::playback
