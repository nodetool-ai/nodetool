#pragma once

#include "GuitarLookAndFeel.h"
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <vector>

namespace guitarx
{

// Playable Audition Keyboard spanning Electric Guitar range (E2 = MIDI 40 .. E6 = MIDI 88)
class GuitarKeyboard : public juce::Component
{
public:
    explicit GuitarKeyboard(juce::MidiKeyboardState& stateRef);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;
    void resized() override;

    static constexpr int kLowestNote = 40;  // E2
    static constexpr int kHighestNote = 88; // E6

private:
    struct KeyRect
    {
        int midiNote = 60;
        bool isBlack = false;
        juce::Rectangle<float> rect;
    };

    void rebuildLayout();
    int noteAtPoint(juce::Point<float> p) const;
    static bool isBlackKey(int midiNote) noexcept;

    juce::MidiKeyboardState& keyboardState;
    std::vector<KeyRect> whiteKeys;
    std::vector<KeyRect> blackKeys;
    int activeMouseNote = -1;
};

} // namespace guitarx
