#pragma once

#include "../DSP/SynthEngine.h"
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <vector>

namespace dxxx {

/**
 * Lock-free, zero-allocation (on audio thread), sample-accurate MIDI Demo Sequencer.
 * Song event tables are pre-built once in the constructor and remain immutable.
 * UI calls request start/stop via atomics; the audio thread consumes requests
 * and dispatches events at exact sample offsets within each processBlock().
 */
class MidiDemoPlayer {
public:
    enum class DemoSong : int {
        None = 0,
        NeoSoulRhodes = 1, // Lush pp-to-ff Neo-Soul Rhodes progression showing bell -> bark!
        DX7Ballad     = 2  // Classic 80s DX7 E.Piano 1 arpeggiated ballad
    };

    struct Event {
        double timeSec;
        int type;   // 0=NoteOn, 1=NoteOff, 2=Sustain(val>0)
        int note;
        int vel;
    };

    struct ScheduledEvent {
        int sampleOffset;
        int type;
        int note;
        int vel;
    };

    MidiDemoPlayer() {
        buildNeoSoulRhodes(neoSoulEvents_, neoSoulLoopSec_);
        buildDX7Ballad(balladEvents_, balladLoopSec_);
    }

    // Safe to call from UI/message thread (zero lock, zero allocation)
    void start(DemoSong song, double /*sampleRate*/ = 44100.0) noexcept {
        const int s = static_cast<int>(song);
        requestedSong_.store(s, std::memory_order_release);
        uiSong_.store(s, std::memory_order_relaxed);
        uiPlaying_.store(song != DemoSong::None, std::memory_order_relaxed);
    }

    // Safe to call from UI/message thread; audio thread will silence notes safely
    void stop() noexcept {
        requestedSong_.store(0, std::memory_order_release);
        uiSong_.store(0, std::memory_order_relaxed);
        uiPlaying_.store(false, std::memory_order_relaxed);
    }

    void stop(SynthEngine& /*engine*/) noexcept {
        stop();
    }

    bool isPlaying() const noexcept { return uiPlaying_.load(std::memory_order_relaxed); }
    DemoSong getCurrentSong() const noexcept {
        return static_cast<DemoSong>(uiSong_.load(std::memory_order_relaxed));
    }

    // Called ONLY on the audio thread. Consumes pending UI requests and emits
    // sample-accurate events for [0, numSamples). Never allocates or locks.
    int collectEventsForBlock(SynthEngine& engine, int numSamples, double sampleRate,
                              ScheduledEvent* outEvents, int maxEvents) noexcept {
        const double sr = std::max(8000.0, sampleRate);
        int req = requestedSong_.exchange(-1, std::memory_order_acq_rel);
        if (req >= 0) {
            if (audioPlaying_) {
                engine.setSustainPedal(false);
                engine.allNotesOff();
            }
            const auto newSong = static_cast<DemoSong>(req);
            audioSong_ = newSong;
            sampleCursor_ = 0;
            eventIdx_ = 0;
            if (newSong == DemoSong::NeoSoulRhodes) {
                activeEvents_ = &neoSoulEvents_;
                loopLengthSec_ = neoSoulLoopSec_;
                audioPlaying_ = !neoSoulEvents_.empty();
            } else if (newSong == DemoSong::DX7Ballad) {
                activeEvents_ = &balladEvents_;
                loopLengthSec_ = balladLoopSec_;
                audioPlaying_ = !balladEvents_.empty();
            } else {
                activeEvents_ = nullptr;
                audioPlaying_ = false;
            }
            uiPlaying_.store(audioPlaying_, std::memory_order_relaxed);
            uiSong_.store(static_cast<int>(audioSong_), std::memory_order_relaxed);
        }

        if (!audioPlaying_ || activeEvents_ == nullptr || numSamples <= 0) {
            return 0;
        }

        int count = 0;
        const auto& evs = *activeEvents_;
        const int64_t blockStart = sampleCursor_;
        const int64_t blockEnd = blockStart + static_cast<int64_t>(numSamples);
        const double blockEndSec = static_cast<double>(blockEnd) / sr;

        while (eventIdx_ < evs.size() && evs[eventIdx_].timeSec < blockEndSec) {
            const auto& e = evs[eventIdx_];
            const int64_t evSample = static_cast<int64_t>(std::llround(e.timeSec * sr));
            const int offset = static_cast<int>(std::clamp<int64_t>(evSample - blockStart, 0, numSamples - 1));
            if (count < maxEvents) {
                outEvents[count++] = { offset, e.type, e.note, e.vel };
            }
            ++eventIdx_;
        }

        sampleCursor_ = blockEnd;
        if (eventIdx_ >= evs.size() && blockEndSec >= loopLengthSec_) {
            sampleCursor_ = 0;
            eventIdx_ = 0;
            if (count < maxEvents) {
                outEvents[count++] = { numSamples - 1, 2, 64, 0 }; // Sustain OFF at loop wrap
            }
        }
        return count;
    }

    // Convenience helper if called directly without external MIDI merge
    void process(SynthEngine& engine, int numSamples, double sampleRate = 44100.0) noexcept {
        ScheduledEvent buf[64];
        int n = collectEventsForBlock(engine, numSamples, sampleRate, buf, 64);
        for (int i = 0; i < n; ++i) {
            applyEvent(engine, buf[i]);
        }
    }

    static void applyEvent(SynthEngine& engine, const ScheduledEvent& e) noexcept {
        if (e.type == 0)      engine.noteOn(e.note, e.vel);
        else if (e.type == 1) engine.noteOff(e.note);
        else if (e.type == 2) engine.setSustainPedal(e.vel > 0);
    }

private:
    static void addChord(std::vector<Event>& dst, double startSec, double durSec,
                         const std::vector<int>& notes, const std::vector<int>& vels,
                         double strumSec = 0.022) {
        for (size_t i = 0; i < notes.size(); ++i) {
            double tOn = startSec + static_cast<double>(i) * strumSec;
            int v = (i < vels.size()) ? vels[i] : vels.back();
            dst.push_back({ tOn, 0, notes[i], v });
            dst.push_back({ startSec + durSec, 1, notes[i], 0 });
        }
    }

    static void sortEvents(std::vector<Event>& dst) {
        std::sort(dst.begin(), dst.end(),
                  [](const Event& a, const Event& b) { return a.timeSec < b.timeSec; });
    }

    static void buildNeoSoulRhodes(std::vector<Event>& dst, double& loopSec) {
        dst.clear();
        dst.push_back({ 0.00, 2, 64, 127 });
        addChord(dst, 0.05, 1.85, { 49, 56, 60, 63, 65, 68 }, { 56, 48, 52, 58, 64, 70 }, 0.032);
        addChord(dst, 1.20, 0.55, { 75 }, { 68 }, 0.0);
        addChord(dst, 1.65, 0.40, { 73 }, { 78 }, 0.0);

        dst.push_back({ 1.98, 2, 64, 0 });
        dst.push_back({ 2.02, 2, 64, 127 });

        addChord(dst, 2.05, 1.45, { 46, 53, 56, 60, 63, 65 }, { 88, 82, 85, 92, 96, 100 }, 0.018);
        addChord(dst, 3.60, 0.35, { 46, 56, 60, 63, 68 }, { 118, 114, 120, 124, 122 }, 0.008);

        dst.push_back({ 3.98, 2, 64, 0 });
        dst.push_back({ 4.02, 2, 64, 127 });

        addChord(dst, 4.05, 1.85, { 39, 51, 54, 58, 61, 65 }, { 116, 98, 95, 102, 108, 114 }, 0.016);
        addChord(dst, 5.15, 0.50, { 70, 73 }, { 92, 104 }, 0.012);

        dst.push_back({ 5.98, 2, 64, 0 });
        dst.push_back({ 6.02, 2, 64, 127 });

        addChord(dst, 6.05, 0.95, { 44, 54, 60, 63, 65, 68 }, { 108, 96, 102, 105, 110, 116 }, 0.014);
        addChord(dst, 7.10, 0.85, { 44, 54, 59, 63, 64 },     { 72, 66, 70, 76, 80 }, 0.025);
        dst.push_back({ 8.00, 2, 64, 0 });

        loopSec = 8.20;
        sortEvents(dst);
    }

    static void buildDX7Ballad(std::vector<Event>& dst, double& loopSec) {
        dst.clear();
        dst.push_back({ 0.00, 2, 64, 127 });
        addChord(dst, 0.05, 1.90, { 40, 52, 56, 59, 63, 66 }, { 82, 74, 78, 86, 92, 98 }, 0.045);
        dst.push_back({ 1.98, 2, 64, 0 });
        dst.push_back({ 2.02, 2, 64, 127 });
        addChord(dst, 2.05, 1.90, { 49, 56, 59, 63, 64, 68 }, { 86, 78, 82, 90, 96, 102 }, 0.040);
        dst.push_back({ 3.98, 2, 64, 0 });
        dst.push_back({ 4.02, 2, 64, 127 });
        addChord(dst, 4.05, 1.90, { 45, 52, 57, 59, 64, 68 }, { 92, 84, 88, 94, 100, 108 }, 0.036);
        dst.push_back({ 5.98, 2, 64, 0 });
        dst.push_back({ 6.02, 2, 64, 127 });
        addChord(dst, 6.05, 1.85, { 47, 54, 57, 61, 64, 68 }, { 88, 80, 84, 90, 96, 100 }, 0.042);
        dst.push_back({ 7.95, 2, 64, 0 });

        loopSec = 8.15;
        sortEvents(dst);
    }

    // Immutable pre-built song tables (constructed once, never mutated)
    std::vector<Event> neoSoulEvents_;
    double neoSoulLoopSec_ = 8.20;
    std::vector<Event> balladEvents_;
    double balladLoopSec_ = 8.15;

    // Cross-thread atomic mailboxes
    std::atomic<int> requestedSong_{-1};
    std::atomic<bool> uiPlaying_{false};
    std::atomic<int> uiSong_{0};

    // Audio-thread-only playback state
    DemoSong audioSong_ = DemoSong::None;
    bool audioPlaying_ = false;
    const std::vector<Event>* activeEvents_ = nullptr;
    int64_t sampleCursor_ = 0;
    size_t eventIdx_ = 0;
    double loopLengthSec_ = 8.0;
};

} // namespace dxxx
