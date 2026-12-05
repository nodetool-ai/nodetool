#pragma once

#include "MoogLookAndFeel.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <array>
#include <functional>

namespace moogx::ui {

// Authentic 44-key Minimoog Model D keyboard (F1 MIDI 29 .. C5 MIDI 72)
class MoogKeyboard : public juce::Component
{
public:
    static constexpr int kStartNote = 29; // F1 (iconic Model D lowest key!)
    static constexpr int kEndNote   = 72; // C5 (44 keys total = 26 white, 18 black)

    MoogKeyboard();

    void setExternalNoteState(int midiNote, bool isDown);

    std::function<void(int midiNote, float velocity)> onNoteOn;
    std::function<void(int midiNote)> onNoteOff;

    // Optional lock-free query of host-held notes, read directly at paint time
    std::function<bool(int midiNote)> isNoteHeldProvider;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    struct KeyRect
    {
        int midiNote = 0;
        bool isBlack = false;
        juce::Rectangle<float> bounds;
    };

    static bool isBlackKey(int midiNote) noexcept;
    int hitTestNote(juce::Point<float> pos) const noexcept;
    void rebuildKeyGeometry();

    std::vector<KeyRect> whiteKeys_;
    std::vector<KeyRect> blackKeys_;
    std::array<bool, 128> externalDown_ {};
    int mouseHeldNote_ = -1;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MoogKeyboard)
};

} // namespace moogx::ui
