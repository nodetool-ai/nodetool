#pragma once

#include "synth/ChoirSynth.h"

#include <juce_gui_basics/juce_gui_basics.h>

#include <array>
#include <functional>

namespace choirx
{

// Playable 5-Octave Keyboard (C2..C7, MIDI 36..96) with SATB Register Range Rail
// and optional computer-keyboard (QWERTY) musical typing for Standalone playback.
class ChoirKeyboard : public juce::Component
{
public:
    static constexpr int kLowestNote = 36;  // C2
    static constexpr int kHighestNote = 96; // C7 (inclusive -> 61 keys, 36 white keys)
    static constexpr int kMinBaseNote = 36; // C2
    static constexpr int kMaxBaseNote = 84; // C6
    static constexpr size_t kNumComputerKeys = 18;

    ChoirKeyboard(const ChoirSynth& synthRef,
                  std::function<void(int, float)> onNoteOn,
                  std::function<void(int)> onNoteOff,
                  std::function<void(bool)> onSustainPedal = nullptr,
                  std::function<void()> onAllNotesOff = nullptr);

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

    bool keyPressed(const juce::KeyPress& key) override;
    bool keyStateChanged(bool isKeyDown) override;
    void focusLost(FocusChangeType cause) override;

    void setVoiceSection(VoiceSection section) noexcept { currentSection = section; }

    void setComputerKeyboardEnabled(bool enabled);
    bool isComputerKeyboardEnabled() const noexcept { return computerKeyboardEnabled; }

    bool handleComputerKeyPressed(const juce::KeyPress& key);
    bool handleComputerKeyStateChanged(bool isKeyDown);
    void releaseAllComputerKeys();

    int getComputerBaseNote() const noexcept { return computerBaseNote; }
    float getComputerVelocity() const noexcept { return computerVelocity; }
    bool isSustainKeyDown() const noexcept { return sustainKeyDown; }

private:
    static bool isBlackKey(int midiNote) noexcept;
    int getWhiteKeyIndex(int midiNote) const noexcept;
    int hitTestNote(juce::Point<float> pos) const noexcept;
    bool isComputerKeyNoteHeld(int midiNote) const noexcept;
    bool isNoteHeldLocally(int midiNote) const noexcept;
    const char* getKeyCapLabelForNote(int midiNote) const noexcept;

    const ChoirSynth& synth;
    std::function<void(int, float)> noteOnCallback;
    std::function<void(int)> noteOffCallback;
    std::function<void(bool)> sustainCallback;
    std::function<void()> allNotesOffCallback;

    VoiceSection currentSection = VoiceSection::AutoSATB;
    int mouseHeldNote = -1;

    bool computerKeyboardEnabled = false;
    int computerBaseNote = 60; // C4 (Middle C)
    float computerVelocity = 0.85f;
    bool sustainKeyDown = false;
    std::array<int, kNumComputerKeys> activeKeyNotes;
};

} // namespace choirx
