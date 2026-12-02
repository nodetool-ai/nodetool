#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <array>

namespace prophetx::ui
{

// Authentic 5-Octave (61-Key, C2..C7) Prophet-5 Playable Keybed with Red Felt Rail
class ProphetKeyboard : public juce::Component
{
public:
    static constexpr int kLowestNote  = 36; // C2
    static constexpr int kHighestNote = 96; // C7 (61 keys = authentic Prophet-5!)

    explicit ProphetKeyboard(juce::MidiKeyboardState& keyboardState);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    static bool isBlackKey(int midiNote) noexcept;
    int getNumWhiteKeys() const noexcept;
    juce::Rectangle<float> getKeyRect(int midiNote) const noexcept;
    int hitTestNote(juce::Point<float> pos) const noexcept;

    juce::MidiKeyboardState& state;
    int activeMouseNote = -1;
};

} // namespace prophetx::ui
