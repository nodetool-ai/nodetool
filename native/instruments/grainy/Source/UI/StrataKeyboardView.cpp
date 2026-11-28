#include "StrataKeyboardView.h"
#include <cmath>
#include <algorithm>

namespace strata::ui
{
    namespace
    {
        // Standard piano QWERTY layout: C..E (+1 oct + 4st)
        constexpr int kQwertyKeyCodes[17] = {
            'a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j',
            'k', 'o', 'l', 'p', ';'
        };
    }

    StrataKeyboardView::StrataKeyboardView(juce::MidiKeyboardState& state)
        : keyboardState(state)
    {
        qwertyHeldNotes.fill(-1);
        keyboardState.addListener(this);
        setWantsKeyboardFocus(true);

        octDownBtn.setColour(juce::TextButton::buttonOnColourId, Palette::accentGold);
        octUpBtn.setColour(juce::TextButton::buttonOnColourId, Palette::accentGold);
        octDownBtn.onClick = [this] { shiftOctave(-1); };
        octUpBtn.onClick   = [this] { shiftOctave(+1); };
        addAndMakeVisible(octDownBtn);
        addAndMakeVisible(octUpBtn);
    }

    StrataKeyboardView::~StrataKeyboardView()
    {
        if (mouseActiveNote >= 0)
            keyboardState.noteOff(1, mouseActiveNote, 0.0f);
        for (int& n : qwertyHeldNotes)
        {
            if (n >= 0)
            {
                keyboardState.noteOff(1, n, 0.0f);
                n = -1;
            }
        }
        keyboardState.removeListener(this);
    }

    void StrataKeyboardView::shiftOctave(int delta)
    {
        const int nextBase = std::clamp(baseMidiNote + delta * 12, 12, 72); // C0..C5 base
        if (nextBase == baseMidiNote) return;

        // Release any active QWERTY notes before shifting range
        for (int& n : qwertyHeldNotes)
        {
            if (n >= 0)
            {
                keyboardState.noteOff(1, n, 0.0f);
                n = -1;
            }
        }
        baseMidiNote = nextBase;
        repaint();
    }

    bool StrataKeyboardView::isBlackKey(int midiNote) noexcept
    {
        const int pc = ((midiNote % 12) + 12) % 12;
        return pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10;
    }

    juce::Rectangle<float> StrataKeyboardView::getKeybedArea() const noexcept
    {
        return getLocalBounds().toFloat().reduced(6.0f, 6.0f).withTrimmedLeft(96.0f);
    }

    juce::Rectangle<float> StrataKeyboardView::getKeyRect(int midiNote) const noexcept
    {
        const auto area = getKeybedArea();
        const float whiteW = area.getWidth() / static_cast<float>(kNumWhiteKeys);
        const float blackW = whiteW * 0.62f;
        const float blackH = area.getHeight() * 0.60f;

        const int rel = midiNote - baseMidiNote;
        if (rel < 0 || rel >= kTotalKeys)
            return {};

        const int oct = rel / 12;
        const int pc  = rel % 12;

        static constexpr int kWhiteIdx[12] = { 0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6 };
        const int whitePos = oct * 7 + kWhiteIdx[pc];

        if (!isBlackKey(midiNote))
        {
            return { area.getX() + static_cast<float>(whitePos) * whiteW,
                     area.getY(),
                     whiteW,
                     area.getHeight() };
        }

        // Slight acoustic offset for natural black key spacing
        float offsetFrac = 0.0f;
        if (pc == 1 || pc == 6) offsetFrac = -0.06f;
        else if (pc == 3 || pc == 10) offsetFrac = +0.06f;

        const float boundaryX = area.getX() + static_cast<float>(whitePos + 1) * whiteW;
        return { boundaryX - blackW * 0.5f + offsetFrac * whiteW,
                 area.getY(),
                 blackW,
                 blackH };
    }

    int StrataKeyboardView::findNoteAt(juce::Point<float> pos, float& outVelocity) const noexcept
    {
        const auto area = getKeybedArea();
        if (!area.contains(pos))
            return -1;

        // Check black keys first (they sit above white keys)
        for (int i = 0; i < kTotalKeys; ++i)
        {
            const int note = baseMidiNote + i;
            if (!isBlackKey(note)) continue;
            const auto r = getKeyRect(note);
            if (r.contains(pos))
            {
                const float yNorm = std::clamp((pos.y - r.getY()) / std::max(1.0f, r.getHeight()), 0.0f, 1.0f);
                outVelocity = 0.42f + 0.58f * yNorm;
                return note;
            }
        }

        // Then check white keys
        for (int i = 0; i < kTotalKeys; ++i)
        {
            const int note = baseMidiNote + i;
            if (isBlackKey(note)) continue;
            const auto r = getKeyRect(note);
            if (r.contains(pos))
            {
                const float yNorm = std::clamp((pos.y - r.getY()) / std::max(1.0f, r.getHeight()), 0.0f, 1.0f);
                outVelocity = 0.36f + 0.64f * yNorm;
                return note;
            }
        }
        return -1;
    }

    void StrataKeyboardView::resized()
    {
        const auto leftPanel = getLocalBounds().reduced(6, 6).withWidth(88);
        octDownBtn.setBounds(leftPanel.getX() + 6,  leftPanel.getY() + 22, 26, 22);
        octUpBtn.setBounds(  leftPanel.getRight() - 32, leftPanel.getY() + 22, 26, 22);
    }

    void StrataKeyboardView::paint(juce::Graphics& g)
    {
        const auto bounds = getLocalBounds().toFloat();

        // Architectural chassis frame
        g.setColour(Palette::panelBg);
        g.fillRoundedRectangle(bounds, 7.0f);

        // Left Octave & QWERTY Control Strip
        const auto leftPanel = bounds.reduced(6.0f, 6.0f).withWidth(88.0f);
        g.setColour(Palette::bgCanvas);
        g.fillRoundedRectangle(leftPanel, 5.0f);
        g.setColour(Palette::borderSubtle);
        g.drawRoundedRectangle(leftPanel.reduced(0.5f), 5.0f, 0.9f);

        g.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
        g.setColour(Palette::textMuted);
        g.drawText("OCTAVE", leftPanel.withHeight(18.0f).translated(0.0f, 2.0f), juce::Justification::centred);

        const int lowOct = (baseMidiNote / 12) - 1;
        g.setFont(juce::FontOptions(10.5f).withStyle("Bold"));
        g.setColour(Palette::textPrimary);
        g.drawText("C" + juce::String(lowOct),
                   juce::Rectangle<float>(leftPanel.getX() + 30.0f, leftPanel.getY() + 22.0f, 28.0f, 22.0f),
                   juce::Justification::centred);

        g.setFont(juce::FontOptions(8.0f).withStyle("Bold"));
        g.setColour(Palette::accentGold.withAlpha(0.75f));
        g.drawText("KEYS  A-L", leftPanel.withTop(leftPanel.getBottom() - 16.0f), juce::Justification::centred);

        // Keybed frame
        const auto area = getKeybedArea();
        g.setColour(Palette::bgCanvas);
        g.fillRoundedRectangle(area.expanded(1.0f), 4.0f);

        // 1. Draw White Keys
        for (int i = 0; i < kTotalKeys; ++i)
        {
            const int note = baseMidiNote + i;
            if (isBlackKey(note)) continue;

            const auto r = getKeyRect(note).reduced(0.75f, 0.5f);
            const bool active = keyboardState.isNoteOnForChannels(0xFFFF, note);
            const bool hovered = (note == hoverNote);

            if (active)
            {
                juce::ColourGradient grad(Palette::accentGold.withAlpha(0.32f), r.getX(), r.getY(),
                                          Palette::accentGold.withAlpha(0.82f), r.getX(), r.getBottom(), false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(r, 2.5f);

                // Luminous top key cap indicator
                g.setColour(Palette::accentGold);
                g.fillRect(r.getX() + 2.0f, r.getBottom() - 3.5f, r.getWidth() - 4.0f, 2.5f);
            }
            else
            {
                const juce::Colour topCol = hovered ? juce::Colour(0xFF252D3C) : juce::Colour(0xFF1A202B);
                const juce::Colour botCol = hovered ? juce::Colour(0xFF1E2533) : juce::Colour(0xFF151A24);
                juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(r, 2.5f);
            }

            g.setColour(active ? Palette::accentGold.withAlpha(0.85f) : Palette::bgCanvas);
            g.drawRoundedRectangle(r, 2.5f, 0.9f);

            // Subtle octave C labels (C2, C3, C4, C5, C6)
            if ((note % 12) == 0)
            {
                const int octNum = (note / 12) - 1;
                g.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
                g.setColour(active ? Palette::bgCanvas : Palette::textMuted.withAlpha(0.85f));
                g.drawText("C" + juce::String(octNum),
                           r.withTop(r.getBottom() - 16.0f).withTrimmedBottom(3.0f),
                           juce::Justification::centred);
            }
        }

        // 2. Draw Black Keys on top
        for (int i = 0; i < kTotalKeys; ++i)
        {
            const int note = baseMidiNote + i;
            if (!isBlackKey(note)) continue;

            const auto r = getKeyRect(note);
            const bool active = keyboardState.isNoteOnForChannels(0xFFFF, note);
            const bool hovered = (note == hoverNote);

            // Soft drop shadow
            g.setColour(juce::Colours::black.withAlpha(0.55f));
            g.fillRoundedRectangle(r.translated(0.0f, 2.0f), 2.5f);

            if (active)
            {
                juce::ColourGradient grad(Palette::accentCyan.withAlpha(0.85f), r.getX(), r.getY(),
                                          Palette::accentGold.withAlpha(0.95f), r.getX(), r.getBottom(), false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(r, 2.5f);
                g.setColour(Palette::textPrimary.withAlpha(0.85f));
                g.drawRoundedRectangle(r.reduced(0.4f), 2.5f, 0.9f);
            }
            else
            {
                juce::ColourGradient grad(hovered ? juce::Colour(0xFF1F2633) : juce::Colour(0xFF11151E),
                                          r.getX(), r.getY(),
                                          juce::Colour(0xFF07090D),
                                          r.getX(), r.getBottom(), false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(r, 2.5f);

                // Subtle architectural bevel rim
                g.setColour(hovered ? Palette::borderBright : Palette::borderSubtle.withAlpha(0.75f));
                g.drawRoundedRectangle(r.reduced(0.4f), 2.5f, 0.8f);
            }
        }

        // Outer hairline border
        g.setColour(Palette::borderSubtle);
        g.drawRoundedRectangle(bounds.reduced(0.5f), 7.0f, 1.0f);
    }

    void StrataKeyboardView::mouseDown(const juce::MouseEvent& e)
    {
        grabKeyboardFocus();
        float vel = 0.8f;
        const int note = findNoteAt(e.position, vel);
        if (note >= 0)
        {
            mouseActiveNote = note;
            keyboardState.noteOn(1, note, vel);
            repaint();
        }
    }

    void StrataKeyboardView::mouseDrag(const juce::MouseEvent& e)
    {
        float vel = 0.8f;
        const int note = findNoteAt(e.position, vel);
        if (note != mouseActiveNote)
        {
            if (mouseActiveNote >= 0)
                keyboardState.noteOff(1, mouseActiveNote, 0.0f);
            mouseActiveNote = note;
            if (mouseActiveNote >= 0)
                keyboardState.noteOn(1, mouseActiveNote, vel);
            repaint();
        }
    }

    void StrataKeyboardView::mouseUp(const juce::MouseEvent&)
    {
        if (mouseActiveNote >= 0)
        {
            keyboardState.noteOff(1, mouseActiveNote, 0.0f);
            mouseActiveNote = -1;
            repaint();
        }
    }

    void StrataKeyboardView::mouseMove(const juce::MouseEvent& e)
    {
        float unused = 0.0f;
        const int note = findNoteAt(e.position, unused);
        if (note != hoverNote)
        {
            hoverNote = note;
            repaint();
        }
    }

    void StrataKeyboardView::mouseExit(const juce::MouseEvent&)
    {
        if (hoverNote >= 0)
        {
            hoverNote = -1;
            repaint();
        }
    }

    bool StrataKeyboardView::keyPressed(const juce::KeyPress& key)
    {
        const int ch = static_cast<int>(juce::CharacterFunctions::toLowerCase(key.getTextCharacter()));
        if (ch == 'z') { shiftOctave(-1); return true; }
        if (ch == 'x') { shiftOctave(+1); return true; }

        for (int i = 0; i < 17; ++i)
            if (ch == kQwertyKeyCodes[i])
                return true; // Handled smoothly via polyphonic keyStateChanged
        return false;
    }

    bool StrataKeyboardView::keyStateChanged(bool)
    {
        bool changed = false;
        const int qwertyBase = std::clamp(baseMidiNote + qwertyOctaveOffset * 12, 12, 108);

        for (int i = 0; i < 17; ++i)
        {
            const bool isDown = juce::KeyPress::isKeyCurrentlyDown(kQwertyKeyCodes[i])
                             || juce::KeyPress::isKeyCurrentlyDown(
                                    static_cast<int>(juce::CharacterFunctions::toUpperCase(static_cast<juce::juce_wchar>(kQwertyKeyCodes[i]))));
            const int held = qwertyHeldNotes[static_cast<size_t>(i)];

            if (isDown && held < 0)
            {
                const int note = std::clamp(qwertyBase + i, 0, 127);
                qwertyHeldNotes[static_cast<size_t>(i)] = note;
                keyboardState.noteOn(1, note, 0.82f);
                changed = true;
            }
            else if (!isDown && held >= 0)
            {
                keyboardState.noteOff(1, held, 0.0f);
                qwertyHeldNotes[static_cast<size_t>(i)] = -1;
                changed = true;
            }
        }

        if (changed) repaint();
        return changed;
    }

    void StrataKeyboardView::handleNoteOn(juce::MidiKeyboardState*, int, int, float)
    {
        juce::MessageManager::callAsync([safe = juce::Component::SafePointer<StrataKeyboardView>(this)]
        {
            if (safe != nullptr) safe->repaint();
        });
    }

    void StrataKeyboardView::handleNoteOff(juce::MidiKeyboardState*, int, int, float)
    {
        juce::MessageManager::callAsync([safe = juce::Component::SafePointer<StrataKeyboardView>(this)]
        {
            if (safe != nullptr) safe->repaint();
        });
    }
}
