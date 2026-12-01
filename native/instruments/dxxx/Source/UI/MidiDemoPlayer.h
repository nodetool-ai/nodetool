#pragma once

#include "../DSP/SynthEngine.h"
#include <vector>
#include <cstdint>

namespace dxxx {

/**
 * Built-in Expressive MIDI Demo Sequencer for instant auditioning of
 * velocity-sensitive Rhodes bark, soft jazz ballads, and DX7 classics
 * directly from the standalone app or DAW plugin UI!
 */
class MidiDemoPlayer {
public:
    enum class DemoSong {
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

    void start(DemoSong song, double sampleRate) {
        sampleRate_ = sampleRate;
        currentSong_ = song;
        sampleCursor_ = 0;
        eventIdx_ = 0;
        events_.clear();

        if (song == DemoSong::NeoSoulRhodes) {
            buildNeoSoulRhodes();
        } else if (song == DemoSong::DX7Ballad) {
            buildDX7Ballad();
        }
        playing_ = !events_.empty();
    }

    void stop(SynthEngine& engine) {
        if (playing_) {
            playing_ = false;
            currentSong_ = DemoSong::None;
            engine.setSustainPedal(false);
            engine.allNotesOff();
        }
    }

    bool isPlaying() const { return playing_; }
    DemoSong getCurrentSong() const { return currentSong_; }

    void process(SynthEngine& engine, int numSamples) {
        if (!playing_) return;

        double blockEndSec = static_cast<double>(sampleCursor_ + numSamples) / sampleRate_;
        while (eventIdx_ < events_.size() && events_[eventIdx_].timeSec <= blockEndSec) {
            const auto& e = events_[eventIdx_];
            if (e.type == 0)      engine.noteOn(e.note, e.vel);
            else if (e.type == 1) engine.noteOff(e.note);
            else if (e.type == 2) engine.setSustainPedal(e.vel > 0);
            ++eventIdx_;
        }

        sampleCursor_ += numSamples;
        if (eventIdx_ >= events_.size() && blockEndSec > loopLengthSec_) {
            // Loop cleanly!
            sampleCursor_ = 0;
            eventIdx_ = 0;
            engine.setSustainPedal(false);
        }
    }

private:
    void addChord(double startSec, double durSec, const std::vector<int>& notes,
                  const std::vector<int>& vels, double strumSec = 0.022) {
        for (size_t i = 0; i < notes.size(); ++i) {
            double tOn = startSec + static_cast<double>(i) * strumSec;
            int v = (i < vels.size()) ? vels[i] : vels.back();
            events_.push_back({ tOn, 0, notes[i], v });
            events_.push_back({ startSec + durSec, 1, notes[i], 0 });
        }
    }

    void sortEvents() {
        std::sort(events_.begin(), events_.end(),
                  [](const Event& a, const Event& b) { return a.timeSec < b.timeSec; });
    }

    void buildNeoSoulRhodes() {
        // Expressive Dbmaj9 -> Bbm11 -> Ebm9 -> Ab13sus4 -> Ab7b9 groove
        // Moves from silky pp (vel 45-62) into juicy barky ff accents (vel 115-124)!
        events_.push_back({ 0.00, 2, 64, 127 }); // Sustain ON
        // Bar 1: Soft dreamy Dbmaj9 roll
        addChord(0.05, 1.85, { 49, 56, 60, 63, 65, 68 }, { 56, 48, 52, 58, 64, 70 }, 0.032);
        // Gentle upper bell melody
        addChord(1.20, 0.55, { 75 }, { 68 }, 0.0);
        addChord(1.65, 0.40, { 73 }, { 78 }, 0.0);

        // Pedal refresh
        events_.push_back({ 1.98, 2, 64, 0 });
        events_.push_back({ 2.02, 2, 64, 127 });

        // Bar 2: Expressive medium-strong Bbm11 (warm midrange growl!)
        addChord(2.05, 1.45, { 46, 53, 56, 60, 63, 65 }, { 88, 82, 85, 92, 96, 100 }, 0.018);
        // Barky syncopated funk stab! (vel 122!)
        addChord(3.60, 0.35, { 46, 56, 60, 63, 68 }, { 118, 114, 120, 124, 122 }, 0.008);

        events_.push_back({ 3.98, 2, 64, 0 });
        events_.push_back({ 4.02, 2, 64, 127 });

        // Bar 3: Juicy Ebm9 with bass bark + sparkling bell top
        addChord(4.05, 1.85, { 39, 51, 54, 58, 61, 65 }, { 116, 98, 95, 102, 108, 114 }, 0.016);
        addChord(5.15, 0.50, { 70, 73 }, { 92, 104 }, 0.012);

        events_.push_back({ 5.98, 2, 64, 0 });
        events_.push_back({ 6.02, 2, 64, 127 });

        // Bar 4: Ab13 -> warm resolution back down to silky pp
        addChord(6.05, 0.95, { 44, 54, 60, 63, 65, 68 }, { 108, 96, 102, 105, 110, 116 }, 0.014);
        addChord(7.10, 0.85, { 44, 54, 59, 63, 64 },     { 72, 66, 70, 76, 80 }, 0.025);
        events_.push_back({ 8.00, 2, 64, 0 });

        loopLengthSec_ = 8.20;
        sortEvents();
    }

    void buildDX7Ballad() {
        // Classic 1985 LA Ballad progression (Eadd9 -> C#m9 -> Aadd9 -> B11)
        events_.push_back({ 0.00, 2, 64, 127 });
        addChord(0.05, 1.90, { 40, 52, 56, 59, 63, 66 }, { 82, 74, 78, 86, 92, 98 }, 0.045);
        events_.push_back({ 1.98, 2, 64, 0 });
        events_.push_back({ 2.02, 2, 64, 127 });
        addChord(2.05, 1.90, { 49, 56, 59, 63, 64, 68 }, { 86, 78, 82, 90, 96, 102 }, 0.040);
        events_.push_back({ 3.98, 2, 64, 0 });
        events_.push_back({ 4.02, 2, 64, 127 });
        addChord(4.05, 1.90, { 45, 52, 57, 59, 64, 68 }, { 92, 84, 88, 94, 100, 108 }, 0.036);
        events_.push_back({ 5.98, 2, 64, 0 });
        events_.push_back({ 6.02, 2, 64, 127 });
        addChord(6.05, 1.85, { 47, 54, 57, 61, 64, 68 }, { 88, 80, 84, 90, 96, 100 }, 0.042);
        events_.push_back({ 7.95, 2, 64, 0 });

        loopLengthSec_ = 8.15;
        sortEvents();
    }

    double sampleRate_ = 44100.0;
    DemoSong currentSong_ = DemoSong::None;
    bool playing_ = false;
    int64_t sampleCursor_ = 0;
    size_t eventIdx_ = 0;
    double loopLengthSec_ = 8.0;
    std::vector<Event> events_;
};

} // namespace dxxx
