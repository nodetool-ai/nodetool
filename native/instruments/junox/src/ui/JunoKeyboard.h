#pragma once

#include <juce_audio_utils/juce_audio_utils.h>

namespace junox::ui
{

// Custom-styled vintage Roland ivory/ebony 4-octave keyboard
class JunoKeyboard final : public juce::MidiKeyboardComponent
{
public:
    explicit JunoKeyboard(juce::MidiKeyboardState& state);

protected:
    void drawWhiteNote(int midiNoteNumber, juce::Graphics& g,
                       juce::Rectangle<float> area, bool isDown, bool isOver,
                       juce::Colour lineColour, juce::Colour textColour) override;

    void drawBlackNote(int midiNoteNumber, juce::Graphics& g,
                       juce::Rectangle<float> area, bool isDown, bool isOver,
                       juce::Colour noteFillColour) override;

private:
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JunoKeyboard)
};

} // namespace junox::ui
