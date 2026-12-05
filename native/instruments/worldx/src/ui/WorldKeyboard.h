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
// Supports both mouse playing and computer (QWERTY) musical typing:
//   Notes: A W S E D F T G Y H U J K O L P ; '
//   Octave down/up: Z / X   |   Velocity down/up: C / V
class WorldKeyboard : public juce::Component,
                      public juce::KeyListener
{
public:
    static constexpr int kFirstNote = 36; // C2
    static constexpr int kLastNote  = 96; // C7 (61 keys, 5 full octaves)
    static constexpr int kMinBaseOctave = 2;
    static constexpr int kMaxBaseOctave = 6;

    WorldKeyboard();
    ~WorldKeyboard() override;
    WorldKeyboard(const WorldKeyboard&) = delete;
    WorldKeyboard& operator=(const WorldKeyboard&) = delete;
    WorldKeyboard(WorldKeyboard&&) = delete;
    WorldKeyboard& operator=(WorldKeyboard&&) = delete;

    void setScaleInfo(dsp::ScaleType scale, int rootPitchClass);
    void setHeldNotes(const std::array<bool, 128>& held);

    void setShowKeyHints(bool shouldShow);
    void setComputerBaseOctave(int octave);
    int getComputerBaseOctave() const noexcept { return computerBaseOctave; }
    float getComputerVelocity() const noexcept { return computerVelocity; }
    bool hasHeldComputerKeys() const noexcept;
    void releaseAllComputerKeys();

    std::function<void(int midiNote, float velocity)> onNoteOn;
    std::function<void(int midiNote)> onNoteOff;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

    bool keyPressed(const juce::KeyPress& key) override;
    bool keyStateChanged(bool isKeyDown) override;
    bool keyPressed(const juce::KeyPress& key, juce::Component* originatingComponent) override;
    bool keyStateChanged(bool isKeyDown, juce::Component* originatingComponent) override;
    void focusLost(FocusChangeType cause) override;

private:
    struct KeyMapping
    {
        int keyCode;
        const char* label;
        int semitoneOffset;
    };

    static constexpr std::array<KeyMapping, 18> kKeyMap = {{
        {'A', "A",  0}, // C
        {'W', "W",  1}, // C#
        {'S', "S",  2}, // D
        {'E', "E",  3}, // D#
        {'D', "D",  4}, // E
        {'F', "F",  5}, // F
        {'T', "T",  6}, // F#
        {'G', "G",  7}, // G
        {'Y', "Y",  8}, // G#
        {'H', "H",  9}, // A
        {'U', "U", 10}, // A#
        {'J', "J", 11}, // B
        {'K', "K", 12}, // C+1
        {'O', "O", 13}, // C#+1
        {'L', "L", 14}, // D+1
        {'P', "P", 15}, // D#+1
        {';', ";", 16}, // E+1
        {'\'', "'", 17} // F+1
    }};

    static bool isBlackKey(int midiNote) noexcept;
    int noteAtPosition(juce::Point<float> pos) const noexcept;
    juce::Rectangle<float> getKeyRect(int midiNote) const noexcept;
    const char* keyHintForNote(int midiNote) const noexcept;
    bool handleKeyPress(const juce::KeyPress& key);
    bool handleKeyStateChanged();

    dsp::ScaleType activeScale = dsp::ScaleType::DorianDesert;
    int activeRoot = 2; // D
    std::array<bool, 128> heldNotes{};
    std::array<bool, 128> computerHeldNotes{};
    std::array<int, kKeyMap.size()> activeKeyNotes{};
    int mouseNote = -1;
    int computerBaseOctave = 4; // C4 (MIDI 60)
    float computerVelocity = 0.82f;
    bool showKeyHints = false;
};

} // namespace worldx::ui
