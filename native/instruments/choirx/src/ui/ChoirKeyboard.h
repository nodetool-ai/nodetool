#pragma once

#include "synth/ChoirSynth.h"

#include <juce_gui_basics/juce_gui_basics.h>

#include <functional>

namespace choirx
{

// Playable 5-Octave Keyboard (C2..C7, MIDI 36..96) with SATB Register Range Rail
class ChoirKeyboard : public juce::Component
{
public:
    static constexpr int kLowestNote = 36;  // C2
    static constexpr int kHighestNote = 96; // C7 (inclusive -> 61 keys, 36 white keys)

    ChoirKeyboard(const ChoirSynth& synthRef,
                  std::function<void(int, float)> onNoteOn,
                  std::function<void(int)> onNoteOff);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

    void setVoiceSection(VoiceSection section) noexcept { currentSection = section; }

private:
    static bool isBlackKey(int midiNote) noexcept;
    int getWhiteKeyIndex(int midiNote) const noexcept;
    int hitTestNote(juce::Point<float> pos) const noexcept;

    const ChoirSynth& synth;
    std::function<void(int, float)> noteOnCallback;
    std::function<void(int)> noteOffCallback;

    VoiceSection currentSection = VoiceSection::AutoSATB;
    int mouseHeldNote = -1;
};

} // namespace choirx
