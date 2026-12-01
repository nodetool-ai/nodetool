#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include "DreadLookAndFeel.h"
#include "../synth/DreadEngine.h"

#include <functional>
#include <vector>

namespace dreadx::ui {

// Playable 5-octave keyboard (C1..C6, MIDI 24..84) with blood-crimson active-note glow
class DreadKeyboard : public juce::Component {
public:
    static constexpr int kStartNote = 24; // C1
    static constexpr int kEndNote   = 84; // C6 (inclusive, 61 keys = 36 white keys)

    DreadKeyboard(const dreadx::DreadEngine& engineRef,
                  std::function<void(int, float)> onNoteOn,
                  std::function<void(int)> onNoteOff);

    void paint(juce::Graphics& g) override;
    void resized() override;

    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    struct KeyRect {
        int midiNote;
        bool isBlack;
        juce::Rectangle<float> rect;
    };

    void rebuildKeyGeometry();
    int hitTestKey(juce::Point<float> pos) const noexcept;
    static bool isBlackKey(int midiNote) noexcept;

    const dreadx::DreadEngine& engine;
    std::function<void(int, float)> noteOnCallback;
    std::function<void(int)> noteOffCallback;

    std::vector<KeyRect> whiteKeys;
    std::vector<KeyRect> blackKeys;
    int mouseHeldNote = -1;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(DreadKeyboard)
};

} // namespace dreadx::ui
