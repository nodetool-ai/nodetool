#pragma once

#include "WorldLookAndFeel.h"
#include "dsp/WorldScales.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <array>
#include <functional>

namespace worldx::ui
{

// Playable 5-Octave World Keyboard (C2..C7, MIDI 36..96)
// Highlights active scale degrees in warm gold and microtonal quarter-tone
// intervals with distinct terracotta markers.
class WorldKeyboard : public juce::Component
{
public:
    static constexpr int kFirstNote = 36; // C2
    static constexpr int kLastNote  = 96; // C7 (61 keys, 5 full octaves)

    WorldKeyboard();

    void setScaleInfo(dsp::ScaleType scale, int rootPitchClass);
    void setHeldNotes(const std::array<bool, 128>& held);

    std::function<void(int midiNote, float velocity)> onNoteOn;
    std::function<void(int midiNote)> onNoteOff;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    static bool isBlackKey(int midiNote) noexcept;
    int noteAtPosition(juce::Point<float> pos) const noexcept;
    juce::Rectangle<float> getKeyRect(int midiNote) const noexcept;

    dsp::ScaleType activeScale = dsp::ScaleType::DorianDesert;
    int activeRoot = 2; // D
    std::array<bool, 128> heldNotes{};
    int mouseNote = -1;
};

} // namespace worldx::ui
