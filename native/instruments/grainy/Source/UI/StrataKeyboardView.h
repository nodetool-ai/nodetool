#pragma once
#include <juce_gui_basics/juce_gui_basics.h>
#include <juce_audio_basics/juce_audio_basics.h>
#include "StrataLookAndFeel.h"
#include <array>
#include <atomic>

namespace strata::ui
{
    /**
     * Boutique Slate + Ash inspired dark architectural piano keyboard.
     * - 4 octaves + top C (49 keys) visible at once, shiftable across full MIDI range (C0..C8).
     * - Vertical velocity sensitivity & smooth horizontal mouse glissando.
     * - Polyphonic computer QWERTY keyboard play (A W S E D F T G Y H U J K O L P ;) + Z/X octave shift.
     * - Real-time bi-directional visualization of incoming DAW/MIDI/Audition notes.
     */
    class StrataKeyboardView : public juce::Component,
                               private juce::MidiKeyboardStateListener
    {
    public:
        explicit StrataKeyboardView(juce::MidiKeyboardState& state);
        ~StrataKeyboardView() override;

        void paint(juce::Graphics& g) override;
        void resized() override;

        void mouseDown(const juce::MouseEvent& e) override;
        void mouseDrag(const juce::MouseEvent& e) override;
        void mouseUp(const juce::MouseEvent& e) override;
        void mouseMove(const juce::MouseEvent& e) override;
        void mouseExit(const juce::MouseEvent& e) override;

        bool keyPressed(const juce::KeyPress& key) override;
        bool keyStateChanged(bool isKeyDown) override;

        void shiftOctave(int delta);
        void setHostHeldNotes(const std::array<std::atomic<bool>, 128>* notes) noexcept { hostHeldNotes = notes; }
        int getBaseOctave() const noexcept { return baseMidiNote / 12 - 1; }

    private:
        void handleNoteOn(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;
        void handleNoteOff(juce::MidiKeyboardState*, int midiChannel, int midiNoteNumber, float velocity) override;

        static bool isBlackKey(int midiNote) noexcept;
        juce::Rectangle<float> getKeyRect(int midiNote) const noexcept;
        int findNoteAt(juce::Point<float> pos, float& outVelocity) const noexcept;
        juce::Rectangle<float> getKeybedArea() const noexcept;

        static constexpr int kNumWhiteKeys = 29; // 4 octaves + top C (49 keys total)
        static constexpr int kTotalKeys    = 49;

        juce::MidiKeyboardState& keyboardState;
        const std::array<std::atomic<bool>, 128>* hostHeldNotes = nullptr;
        bool isNoteActive(int note) const noexcept
        {
            if (keyboardState.isNoteOnForChannels(0xFFFF, note)) return true;
            return hostHeldNotes != nullptr && note >= 0 && note < 128
                && (*hostHeldNotes)[static_cast<size_t>(note)].load(std::memory_order_relaxed);
        }
        int baseMidiNote = 36; // C2..C6 default visible range (QWERTY maps to C3..E4)
        int qwertyOctaveOffset = 1; // +1 octave above baseMidiNote (C3 default)

        int mouseActiveNote = -1;
        int hoverNote = -1;
        std::array<int, 17> qwertyHeldNotes {};

        juce::TextButton octDownBtn { "-" };
        juce::TextButton octUpBtn   { "+" };
    };
}
