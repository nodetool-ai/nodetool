#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_core/juce_core.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <mutex>
#include <vector>

namespace physix
{

// Sample-accurate, lock-free & allocation-free MIDI file & built-in demo player.
// Control thread loads/builds immutable SequenceSnapshots and publishes them via an atomic pointer
// (retaining previous snapshots off-thread so the audio thread never locks, allocates, or deletes).
// Audio thread reads due events into a fixed-capacity BlockEvents array with zero SpinLock and
// zero MidiBuffer heap allocations.
class MidiFilePlayer
{
public:
    enum class BuiltInDemo : int
    {
        PreludeArpeggio = 0,
        NocturneSketch  = 1,
        DynamicEtude    = 2
    };

    enum class EventKind : uint8_t
    {
        NoteOn      = 0,
        NoteOff     = 1,
        SustainCC64 = 2,
        AllNotesOff = 3
    };

    struct BlockEvent
    {
        int       sampleOffset = 0;
        EventKind kind         = EventKind::NoteOff;
        int       noteOrCCVal  = 0;
        float     velocity01   = 0.0f;
    };

    static constexpr int kMaxBlockEvents = 256;

    struct BlockEvents
    {
        std::array<BlockEvent, kMaxBlockEvents> events{};
        int count = 0;

        void clear() noexcept { count = 0; }
        void push(const BlockEvent& ev) noexcept
        {
            if (count < kMaxBlockEvents)
                events[static_cast<size_t>(count++)] = ev;
        }
    };

    static_assert(std::atomic<bool>::is_always_lock_free, "MidiFilePlayer bool atomics must be lock-free");
    static_assert(std::atomic<double>::is_always_lock_free, "MidiFilePlayer double atomics must be lock-free");

    MidiFilePlayer()
    {
        loadBuiltInDemo(BuiltInDemo::PreludeArpeggio);
    }

    bool loadFile(const juce::File& file)
    {
        juce::FileInputStream stream(file);
        if (!stream.openedOk())
            return false;

        juce::MidiFile midiFile;
        if (!midiFile.readFrom(stream))
            return false;

        midiFile.convertTimestampTicksToSeconds();

        auto seq = std::make_shared<juce::MidiMessageSequence>();
        for (int t = 0; t < midiFile.getNumTracks(); ++t)
        {
            if (const auto* track = midiFile.getTrack(t))
                seq->addSequence(*track, 0.0);
        }

        publishFromSequence(*seq, file.getFileNameWithoutExtension());
        return true;
    }

    void loadCustomSequence(std::shared_ptr<juce::MidiMessageSequence> seq, const juce::String& title)
    {
        if (!seq)
            return;
        seq->updateMatchedPairs();
        seq->sort();
        publishFromSequence(*seq, title);
    }

    void loadBuiltInDemo(BuiltInDemo demo)
    {
        auto seq = std::make_shared<juce::MidiMessageSequence>();
        juce::String title;

        auto addNote = [&](int note, float vel, double startSec, double durSec)
        {
            seq->addEvent(juce::MidiMessage::noteOn(1, note, vel), startSec);
            seq->addEvent(juce::MidiMessage::noteOff(1, note), startSec + durSec);
        };
        auto addSustain = [&](bool down, double timeSec)
        {
            seq->addEvent(juce::MidiMessage::controllerEvent(1, 64, down ? 127 : 0), timeSec);
        };

        if (demo == BuiltInDemo::PreludeArpeggio)
        {
            title = "Demo: Prelude Arpeggio (C Maj)";
            struct Chord { int notes[5]; };
            const std::vector<Chord> chords = {
                {{ 48, 52, 55, 60, 64 }},
                {{ 48, 50, 57, 62, 65 }},
                {{ 47, 50, 55, 62, 65 }},
                {{ 48, 52, 55, 60, 64 }},
                {{ 48, 52, 57, 64, 69 }},
                {{ 48, 50, 54, 57, 62 }},
                {{ 47, 50, 55, 62, 67 }},
                {{ 48, 52, 55, 60, 64 }}
            };

            const double step = 0.16;
            double t = 0.05;
            for (const auto& c : chords)
            {
                addSustain(true, t);
                for (int rep = 0; rep < 2; ++rep)
                {
                    const int pattern[8] = { 0, 1, 2, 3, 4, 2, 3, 4 };
                    for (int i = 0; i < 8; ++i)
                    {
                        const float vel = (i == 0) ? 0.72f : (i == 4 ? 0.65f : 0.48f + 0.04f * static_cast<float>(i % 3));
                        addNote(c.notes[pattern[i]], vel, t, step * 2.2);
                        t += step;
                    }
                }
                addSustain(false, t - 0.03);
            }
            addSustain(true, t);
            for (int n : { 36, 48, 55, 60, 64, 72 })
                addNote(n, 0.74f, t, 2.2);
            addSustain(false, t + 2.4);
        }
        else if (demo == BuiltInDemo::NocturneSketch)
        {
            title = "Demo: Nocturne Sketch (Eb Maj)";
            const double beat = 0.42;
            double t = 0.05;

            struct Bar { int bass; int mid1; int mid2; int mel[3]; };
            const std::vector<Bar> bars = {
                { 39, 51, 55, { 70, 75, 74 } },
                { 43, 55, 58, { 75, 72, 70 } },
                { 36, 48, 55, { 68, 70, 72 } },
                { 41, 53, 56, { 70, 68, 67 } },
                { 34, 46, 53, { 65, 68, 70 } },
                { 39, 51, 55, { 75, 74, 75 } }
            };

            for (const auto& b : bars)
            {
                addSustain(true, t);
                addNote(b.bass, 0.62f, t, beat * 2.6);
                addNote(b.mid1, 0.44f, t + beat * 0.5, beat * 1.4);
                addNote(b.mid2, 0.42f, t + beat * 1.0, beat * 1.2);
                addNote(b.mid1, 0.40f, t + beat * 1.5, beat * 1.1);
                addNote(b.mid2, 0.43f, t + beat * 2.0, beat * 0.9);

                addNote(b.mel[0], 0.76f, t, beat * 1.3);
                addNote(b.mel[1], 0.70f, t + beat * 1.5, beat * 0.9);
                addNote(b.mel[2], 0.66f, t + beat * 2.25, beat * 0.7);
                addSustain(false, t + beat * 2.92);
                t += beat * 3.0;
            }
            addSustain(true, t);
            for (int n : { 39, 51, 55, 58, 63, 75 })
                addNote(n, 0.68f, t, 2.2);
            addSustain(false, t + 2.4);
        }
        else
        {
            title = "Demo: Dynamic Etude (Bass to Treble)";
            double t = 0.05;
            const int notes[] = { 28, 35, 40, 47, 52, 59, 64, 71, 76, 83, 88, 95 };
            addSustain(true, t);
            for (int i = 0; i < 12; ++i)
            {
                const float vel = 0.22f + 0.068f * static_cast<float>(i);
                addNote(notes[i], vel, t, 0.75);
                t += 0.20;
            }
            addSustain(false, t + 0.25);
            t += 0.40;

            for (int i = 11; i >= 0; --i)
            {
                addNote(notes[i], 0.78f, t, 0.14);
                t += 0.20;
            }
            addSustain(true, t);
            for (int n : { 28, 40, 47, 52, 56, 64, 76 })
                addNote(n, 0.88f, t, 2.0);
            addSustain(false, t + 2.2);
        }

        seq->updateMatchedPairs();
        seq->sort();
        publishFromSequence(*seq, title);
    }

    void play() noexcept
    {
        if (totalLengthSec_.load(std::memory_order_relaxed) <= 0.0)
            return;
        if (playheadSec_.load(std::memory_order_relaxed) >= totalLengthSec_.load(std::memory_order_relaxed) - 0.01)
            seek(0.0);
        playing_.store(true, std::memory_order_release);
    }

    void pause() noexcept
    {
        playing_.store(false, std::memory_order_release);
        pendingAllNotesOff_.store(true, std::memory_order_release);
    }

    void stop() noexcept
    {
        playing_.store(false, std::memory_order_release);
        seek(0.0);
        pendingAllNotesOff_.store(true, std::memory_order_release);
    }

    void seek(double seconds) noexcept
    {
        const double total   = std::max(0.0, totalLengthSec_.load(std::memory_order_relaxed));
        const double clamped = std::clamp(seconds, 0.0, total);
        pendingSeekSec_.store(clamped, std::memory_order_relaxed);
        hasPendingSeek_.store(true, std::memory_order_release);
        playheadSec_.store(clamped, std::memory_order_relaxed);
        pendingAllNotesOff_.store(true, std::memory_order_release);
    }

    void setLooping(bool shouldLoop) noexcept { looping_.store(shouldLoop, std::memory_order_relaxed); }
    void setTempoScale(double scale) noexcept { tempoScale_.store(std::clamp(scale, 0.25, 2.5), std::memory_order_relaxed); }

    bool   isPlaying() const noexcept      { return playing_.load(std::memory_order_acquire); }
    bool   isLooping() const noexcept      { return looping_.load(std::memory_order_relaxed); }
    double getPlayheadSec() const noexcept { return playheadSec_.load(std::memory_order_relaxed); }
    double getTotalLengthSec() const noexcept { return totalLengthSec_.load(std::memory_order_relaxed); }
    double getTempoScale() const noexcept  { return tempoScale_.load(std::memory_order_relaxed); }

    juce::String getTrackName() const
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        return trackName_;
    }

    // Wait-free, allocation-free audio-thread event extractor into fixed-capacity BlockEvents.
    void processBlock(BlockEvents& outEvents, int numSamples, double sampleRate) noexcept
    {
        outEvents.clear();

        if (numSamples <= 0 || sampleRate <= 0.0)
            return;

        if (pendingAllNotesOff_.exchange(false, std::memory_order_acq_rel))
        {
            outEvents.push({ 0, EventKind::SustainCC64, 0, 0.0f });
            outEvents.push({ 0, EventKind::AllNotesOff, 0, 0.0f });
        }

        const SequenceSnapshot* snap = publishedSnap_.load(std::memory_order_acquire);
        if (snap != activeSnap_)
        {
            activeSnap_   = snap;
            nextEventIdx_ = 0;
        }

        if (hasPendingSeek_.exchange(false, std::memory_order_acq_rel))
        {
            const double seekSec = pendingSeekSec_.load(std::memory_order_relaxed);
            playheadSec_.store(seekSec, std::memory_order_relaxed);
            nextEventIdx_ = findEventIndexAt(activeSnap_, seekSec);
        }

        if (!playing_.load(std::memory_order_acquire) || activeSnap_ == nullptr)
            return;

        const double scale     = tempoScale_.load(std::memory_order_relaxed);
        const double blockDur  = (static_cast<double>(numSamples) / sampleRate) * scale;
        const double startSec  = playheadSec_.load(std::memory_order_relaxed);
        const double endSec    = startSec + blockDur;
        const double totalSec  = activeSnap_->totalLengthSec;
        const size_t numEvents = activeSnap_->events.size();

        while (nextEventIdx_ < numEvents)
        {
            const auto& ev = activeSnap_->events[nextEventIdx_];
            if (ev.timeSec >= endSec)
                break;

            // Block event array full: leave the rest for the next block so no note-off is lost.
            if (outEvents.count >= kMaxBlockEvents)
            {
                overflowCarry_ = true;
                break;
            }

            // Events carried over from a full block are late by design: play them at offset 0.
            if (overflowCarry_ || ev.timeSec >= startSec)
            {
                const int sampleOffset = std::clamp(
                    static_cast<int>(std::round(((ev.timeSec - startSec) / scale) * sampleRate)),
                    0, numSamples - 1);
                outEvents.push({ sampleOffset, ev.kind, ev.noteOrCCVal, ev.velocity01 });
            }
            ++nextEventIdx_;
        }

        if (nextEventIdx_ < numEvents && outEvents.count >= kMaxBlockEvents)
        {
            // Overflowed: keep time moving, finish the remaining events next block.
            playheadSec_.store(endSec, std::memory_order_relaxed);
            return;
        }
        overflowCarry_ = false;

        if (endSec >= totalSec && outEvents.count > kMaxBlockEvents - 2)
        {
            // No room for the end-of-sequence sustain and all-notes-off events: retry next block.
            playheadSec_.store(endSec, std::memory_order_relaxed);
            return;
        }

        if (endSec >= totalSec)
        {
            outEvents.push({ numSamples - 1, EventKind::SustainCC64, 0, 0.0f });
            outEvents.push({ numSamples - 1, EventKind::AllNotesOff, 0, 0.0f });

            if (looping_.load(std::memory_order_relaxed) && totalSec > 0.01)
            {
                playheadSec_.store(0.0, std::memory_order_relaxed);
                nextEventIdx_ = 0;
            }
            else
            {
                playheadSec_.store(totalSec, std::memory_order_relaxed);
                playing_.store(false, std::memory_order_release);
            }
        }
        else
        {
            playheadSec_.store(endSec, std::memory_order_relaxed);
        }
    }

private:
    struct TimedEvent
    {
        double    timeSec     = 0.0;
        EventKind kind        = EventKind::NoteOff;
        int       noteOrCCVal = 0;
        float     velocity01  = 0.0f;
    };

    struct SequenceSnapshot
    {
        std::vector<TimedEvent> events;
        double                  totalLengthSec = 0.0;
    };

    static int eventPriority(const TimedEvent& e) noexcept
    {
        if (e.kind == EventKind::NoteOff) return 0;
        if (e.kind == EventKind::SustainCC64 && e.noteOrCCVal < 64) return 1;
        if (e.kind == EventKind::SustainCC64) return 2;
        if (e.kind == EventKind::NoteOn) return 3;
        return 4;
    }

    static size_t findEventIndexAt(const SequenceSnapshot* snap, double sec) noexcept
    {
        if (snap == nullptr || snap->events.empty())
            return 0;
        auto it = std::lower_bound(
            snap->events.begin(), snap->events.end(), sec,
            [](const TimedEvent& e, double t) noexcept { return e.timeSec < t; });
        return static_cast<size_t>(std::distance(snap->events.begin(), it));
    }

    void publishFromSequence(const juce::MidiMessageSequence& seq, const juce::String& name)
    {
        auto snap = std::make_unique<SequenceSnapshot>();
        snap->totalLengthSec = std::max(0.0, seq.getEndTime() + 0.5);
        snap->events.reserve(static_cast<size_t>(seq.getNumEvents()));

        for (int i = 0; i < seq.getNumEvents(); ++i)
        {
            if (const auto* e = seq.getEventPointer(i))
            {
                const auto& m = e->message;
                if (m.isNoteOn())
                {
                    snap->events.push_back({ m.getTimeStamp(), EventKind::NoteOn, m.getNoteNumber(), m.getFloatVelocity() });
                }
                else if (m.isNoteOff())
                {
                    snap->events.push_back({ m.getTimeStamp(), EventKind::NoteOff, m.getNoteNumber(), 0.0f });
                }
                else if (m.isController() && m.getControllerNumber() == 64)
                {
                    snap->events.push_back({ m.getTimeStamp(), EventKind::SustainCC64, m.getControllerValue(), 0.0f });
                }
            }
        }

        std::stable_sort(snap->events.begin(), snap->events.end(), [](const TimedEvent& a, const TimedEvent& b)
        {
            const double dt = a.timeSec - b.timeSec;
            if (std::abs(dt) > 1.0e-7)
                return dt < 0.0;
            return eventPriority(a) < eventPriority(b);
        });

        const double totalSec = snap->totalLengthSec;
        const SequenceSnapshot* rawPtr = snap.get();

        {
            std::lock_guard<std::mutex> lock(controlMutex_);
            retiredSnapshots_.push_back(std::move(snap));
            trackName_ = name;
        }

        totalLengthSec_.store(totalSec, std::memory_order_relaxed);
        playheadSec_.store(0.0, std::memory_order_relaxed);
        pendingSeekSec_.store(0.0, std::memory_order_relaxed);
        hasPendingSeek_.store(true, std::memory_order_release);
        publishedSnap_.store(rawPtr, std::memory_order_release);
        pendingAllNotesOff_.store(true, std::memory_order_release);
    }

    // Control-thread-only synchronization (NEVER touched on the audio thread!)
    mutable std::mutex                             controlMutex_;
    std::vector<std::unique_ptr<SequenceSnapshot>> retiredSnapshots_;
    juce::String                                   trackName_;

    // Audio-thread lock-free state
    std::atomic<const SequenceSnapshot*> publishedSnap_{ nullptr };
    const SequenceSnapshot*              activeSnap_   = nullptr;
    size_t                               nextEventIdx_ = 0;
    bool                                 overflowCarry_ = false;

    std::atomic<bool>   playing_{ false };
    std::atomic<bool>   looping_{ true };
    std::atomic<bool>   pendingAllNotesOff_{ false };
    std::atomic<bool>   hasPendingSeek_{ false };
    std::atomic<double> pendingSeekSec_{ 0.0 };
    std::atomic<double> playheadSec_{ 0.0 };
    std::atomic<double> totalLengthSec_{ 0.0 };
    std::atomic<double> tempoScale_{ 1.0 };
};

} // namespace physix
