#pragma once

#include <juce_audio_utils/juce_audio_utils.h>
#include <array>
#include <atomic>

// Lock-free record of notes held by host MIDI (written on the audio thread,
// read on the message thread). Display only: no effect on the sound.
struct HostHeldNotes {
    std::array<std::atomic<bool>, 128> held{};
    std::atomic<uint32_t> revision{0};

    void update(const juce::MidiBuffer& midi) noexcept {
        bool changed = false;
        for (const auto meta : midi) {
            const auto msg = meta.getMessage();
            if (msg.isNoteOn()) {
                held[(size_t) msg.getNoteNumber()].store(true, std::memory_order_relaxed);
                changed = true;
            } else if (msg.isNoteOff()) {
                held[(size_t) msg.getNoteNumber()].store(false, std::memory_order_relaxed);
                changed = true;
            } else if (msg.isAllNotesOff() || msg.isAllSoundOff()) {
                clear();
                changed = true;
            }
        }
        if (changed) revision.fetch_add(1, std::memory_order_release);
    }
    void clear() noexcept {
        for (auto& h : held) h.store(false, std::memory_order_relaxed);
        revision.fetch_add(1, std::memory_order_release);
    }
    bool isHeld(int n) const noexcept {
        return n >= 0 && n < 128 && held[(size_t) n].load(std::memory_order_relaxed);
    }
};

// MidiKeyboardComponent that also lights keys held by host MIDI and paints
// every pressed key as a solid, fully opaque accent block with a bright rim.
class LitMidiKeyboard : public juce::MidiKeyboardComponent {
public:
    LitMidiKeyboard(juce::MidiKeyboardState& s, Orientation o, const HostHeldNotes& h,
                    juce::Colour accent, juce::Colour rim)
        : juce::MidiKeyboardComponent(s, o), host_(h), accent_(accent), rim_(rim) {}

    // Call from the editor timer: repaints when host notes change.
    void pollHostNotes() {
        const auto rev = host_.revision.load(std::memory_order_acquire);
        if (rev != lastRev_) { lastRev_ = rev; repaint(); }
    }

protected:
    bool lit(int n, bool isDown) const { return isDown || host_.isHeld(n); }

    void drawWhiteNote(int n, juce::Graphics& g, juce::Rectangle<float> area, bool isDown,
                       bool isOver, juce::Colour lineColour, juce::Colour textColour) override {
        const bool on = lit(n, isDown);
        juce::MidiKeyboardComponent::drawWhiteNote(n, g, area, false, isOver && !on, lineColour, textColour);
        if (on) paintLit(g, area.reduced(1.0f, 0.0f));
    }

    void drawBlackNote(int n, juce::Graphics& g, juce::Rectangle<float> area, bool isDown,
                       bool isOver, juce::Colour noteFillColour) override {
        const bool on = lit(n, isDown);
        juce::MidiKeyboardComponent::drawBlackNote(n, g, area, false, isOver && !on, noteFillColour);
        if (on) paintLit(g, area);
    }

private:
    void paintLit(juce::Graphics& g, juce::Rectangle<float> r) {
        g.setColour(accent_);
        g.fillRect(r);
        g.setColour(rim_);
        g.drawRect(r.reduced(0.5f), 2.0f);
    }

    const HostHeldNotes& host_;
    juce::Colour accent_, rim_;
    uint32_t lastRev_ = 0;
};
