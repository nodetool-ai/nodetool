#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_core/juce_core.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <vector>

namespace physix
{

// Sample-accurate, real-time-safe MIDI file & built-in demo player.
// Merges all tracks from a Standard MIDI File (SMF), converts timestamps to seconds,
// and injects NoteOn, NoteOff, and Sustain Pedal (CC64) messages directly into processBlock.
class MidiFilePlayer
{
public:
    enum class BuiltInDemo : int
    {
        PreludeArpeggio = 0,
        NocturneSketch  = 1,
        DynamicEtude    = 2
    };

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
        // Ensure at identical timestamps: NoteOff -> CC64 off -> CC64 on -> NoteOn
        // so legato repeated notes never cancel each other out.
        struct EventOrder
        {
            static int priority(const juce::MidiMessage& m) noexcept
            {
                if (m.isNoteOff()) return 0;
                if (m.isController() && m.getControllerNumber() == 64 && m.getControllerValue() < 64) return 1;
                if (m.isController() && m.getControllerNumber() == 64) return 2;
                if (m.isNoteOn()) return 3;
                return 4;
            }
        };

        auto ordered = std::make_shared<juce::MidiMessageSequence>();
        std::vector<juce::MidiMessage> msgs;
        msgs.reserve(static_cast<size_t>(seq->getNumEvents()));
        for (int i = 0; i < seq->getNumEvents(); ++i)
            if (const auto* e = seq->getEventPointer(i))
                msgs.push_back(e->message);

        std::stable_sort(msgs.begin(), msgs.end(), [](const juce::MidiMessage& a, const juce::MidiMessage& b)
        {
            const double dt = a.getTimeStamp() - b.getTimeStamp();
            if (std::abs(dt) > 1.0e-7)
                return dt < 0.0;
            return EventOrder::priority(a) < EventOrder::priority(b);
        });

        for (const auto& m : msgs)
            ordered->addEvent(m);

        setSequence(std::move(ordered), file.getFileNameWithoutExtension());
        return true;
    }

    void loadCustomSequence(std::shared_ptr<juce::MidiMessageSequence> seq, const juce::String& title)
    {
        if (!seq) return;
        seq->updateMatchedPairs();
        seq->sort();
        setSequence(std::move(seq), title);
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
            // Bach-inspired 4-bar harmonic progression: C -> Dm7/C -> G7/B -> C -> Am7 -> D7 -> G -> C
            struct Chord { int notes[5]; };
            const std::vector<Chord> chords = {
                {{ 48, 52, 55, 60, 64 }}, // C
                {{ 48, 50, 57, 62, 65 }}, // Dm7/C
                {{ 47, 50, 55, 62, 65 }}, // G7/B
                {{ 48, 52, 55, 60, 64 }}, // C
                {{ 48, 52, 57, 64, 69 }}, // Am/C
                {{ 48, 50, 54, 57, 62 }}, // D7/C
                {{ 47, 50, 55, 62, 67 }}, // G/B
                {{ 48, 52, 55, 60, 64 }}  // C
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
            // Final warm C major chord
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
                { 39, 51, 55, { 70, 75, 74 } }, // Eb
                { 43, 55, 58, { 75, 72, 70 } }, // Gm
                { 36, 48, 55, { 68, 70, 72 } }, // Cm
                { 41, 53, 56, { 70, 68, 67 } }, // Fm
                { 34, 46, 53, { 65, 68, 70 } }, // Bb7
                { 39, 51, 55, { 75, 74, 75 } }  // Eb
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
            // Ascending piano octaves from pp to ff to showcase Hunt-Crossley hammer brightness
            // and bass-to-treble Euler-Bernoulli inharmonicity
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

            // Descending staccato (damped) run to showcase damper muting
            for (int i = 11; i >= 0; --i)
            {
                addNote(notes[i], 0.78f, t, 0.14);
                t += 0.20;
            }
            // Final resonant bass + treble chord
            addSustain(true, t);
            for (int n : { 28, 40, 47, 52, 56, 64, 76 })
                addNote(n, 0.88f, t, 2.0);
            addSustain(false, t + 2.2);
        }

        seq->updateMatchedPairs();
        seq->sort();
        setSequence(std::move(seq), title);
    }

    void play()
    {
        if (totalLengthSec_.load() <= 0.0)
            return;
        if (playheadSec_.load() >= totalLengthSec_.load() - 0.01)
            seek(0.0);
        playing_.store(true);
    }

    void pause()
    {
        playing_.store(false);
        pendingAllNotesOff_.store(true);
    }

    void stop()
    {
        playing_.store(false);
        seek(0.0);
        pendingAllNotesOff_.store(true);
    }

    void seek(double seconds)
    {
        const double clamped = std::clamp(seconds, 0.0, std::max(0.0, totalLengthSec_.load()));
        const juce::SpinLock::ScopedLockType lock(seqLock_);
        playheadSec_.store(clamped);
        nextEventIdx_ = findEventIndexAt(clamped);
        pendingAllNotesOff_.store(true);
    }

    void setLooping(bool shouldLoop) noexcept { looping_.store(shouldLoop); }
    void setTempoScale(double scale) noexcept { tempoScale_.store(std::clamp(scale, 0.25, 2.5)); }

    bool   isPlaying() const noexcept      { return playing_.load(); }
    bool   isLooping() const noexcept      { return looping_.load(); }
    double getPlayheadSec() const noexcept { return playheadSec_.load(); }
    double getTotalLengthSec() const noexcept { return totalLengthSec_.load(); }
    double getTempoScale() const noexcept  { return tempoScale_.load(); }

    juce::String getTrackName() const
    {
        const juce::SpinLock::ScopedLockType lock(seqLock_);
        return trackName_;
    }

    // Called from the audio thread in processBlock
    void processBlock(juce::MidiBuffer& outMidi, int numSamples, double sampleRate)
    {
        if (pendingAllNotesOff_.exchange(false))
        {
            // Reset the previous playback before same-sample incoming notes.
            juce::MidiBuffer resetMidi;
            resetMidi.addEvent(juce::MidiMessage::controllerEvent(1, 64, 0), 0);
            resetMidi.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            resetMidi.addEvents(outMidi, 0, numSamples, 0);
            outMidi.swapWith(resetMidi);
        }

        if (!playing_.load() || sampleRate <= 0.0 || numSamples <= 0)
            return;

        const juce::SpinLock::ScopedTryLockType lock(seqLock_);
        if (!lock.isLocked() || !sequence_)
            return;

        const double scale      = tempoScale_.load();
        const double blockDur   = (static_cast<double>(numSamples) / sampleRate) * scale;
        const double startSec   = playheadSec_.load();
        const double endSec     = startSec + blockDur;
        const double totalSec   = totalLengthSec_.load();
        const int    numEvents  = sequence_->getNumEvents();

        while (nextEventIdx_ < numEvents)
        {
            const auto* holder = sequence_->getEventPointer(nextEventIdx_);
            if (holder == nullptr)
            {
                ++nextEventIdx_;
                continue;
            }

            const double eventTime = holder->message.getTimeStamp();
            if (eventTime >= endSec)
                break;

            if (eventTime >= startSec)
            {
                const auto& msg = holder->message;
                if (msg.isNoteOnOrOff() || (msg.isController() && msg.getControllerNumber() == 64))
                {
                    const int sampleOffset = std::clamp(
                        static_cast<int>(std::round(((eventTime - startSec) / scale) * sampleRate)),
                        0, numSamples - 1);
                    outMidi.addEvent(msg, sampleOffset);
                }
            }
            ++nextEventIdx_;
        }

        if (endSec >= totalSec)
        {
            outMidi.addEvent(juce::MidiMessage::controllerEvent(1, 64, 0), numSamples - 1);
            outMidi.addEvent(juce::MidiMessage::allNotesOff(1), numSamples - 1);

            if (looping_.load() && totalSec > 0.01)
            {
                playheadSec_.store(0.0);
                nextEventIdx_ = 0;
            }
            else
            {
                playheadSec_.store(totalSec);
                playing_.store(false);
            }
        }
        else
        {
            playheadSec_.store(endSec);
        }
    }

private:
    void setSequence(std::shared_ptr<juce::MidiMessageSequence> seq, const juce::String& name)
    {
        const double endTime = seq ? (seq->getEndTime() + 0.5) : 0.0;
        {
            const juce::SpinLock::ScopedLockType lock(seqLock_);
            sequence_     = std::move(seq);
            trackName_    = name;
            nextEventIdx_ = 0;
        }
        totalLengthSec_.store(std::max(0.0, endTime));
        playheadSec_.store(0.0);
        pendingAllNotesOff_.store(true);
    }

    int findEventIndexAt(double sec) const
    {
        if (!sequence_)
            return 0;
        const int n = sequence_->getNumEvents();
        for (int i = 0; i < n; ++i)
        {
            if (const auto* e = sequence_->getEventPointer(i))
                if (e->message.getTimeStamp() >= sec)
                    return i;
        }
        return n;
    }

    mutable juce::SpinLock                     seqLock_;
    std::shared_ptr<juce::MidiMessageSequence> sequence_;
    juce::String                               trackName_;
    int                                        nextEventIdx_ = 0;

    std::atomic<bool>   playing_{ false };
    std::atomic<bool>   looping_{ true };
    std::atomic<bool>   pendingAllNotesOff_{ false };
    std::atomic<double> playheadSec_{ 0.0 };
    std::atomic<double> totalLengthSec_{ 0.0 };
    std::atomic<double> tempoScale_{ 1.0 };
};

} // namespace physix
