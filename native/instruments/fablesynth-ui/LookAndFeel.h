// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/LookAndFeel.h.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once
#include <juce_gui_basics/juce_gui_basics.h>
#include "Theme.h"

// Dark styling for the stock widgets of the device editors. Message thread only.
namespace fui {

class DarkLNF : public juce::LookAndFeel_V4 {
public:
    DarkLNF() {
        setColour(juce::PopupMenu::backgroundColourId, juce::Colour(0xff0c0f16));
        setColour(juce::PopupMenu::textColourId, col::text);
        setColour(juce::PopupMenu::highlightedBackgroundColourId, col::acA.withAlpha(0.18f));
        setColour(juce::PopupMenu::highlightedTextColourId, col::acA);
        setColour(juce::ComboBox::textColourId, col::text);
        // Tooltips (the editors own a juce::TooltipWindow each).
        setColour(juce::TooltipWindow::backgroundColourId, juce::Colour(0xff0c0f16));
        setColour(juce::TooltipWindow::textColourId, col::text);
        setColour(juce::TooltipWindow::outlineColourId, col::line);
    }

    void drawComboBox(juce::Graphics& g, int w, int h, bool, int, int, int, int, juce::ComboBox& box) override {
        auto r = juce::Rectangle<float>(0, 0, (float)w, (float)h);
        g.setColour(juce::Colour(0xff0c0f16));
        g.fillRoundedRectangle(r, 5.0f);
        g.setColour(box.hasKeyboardFocus(false) ? col::acN : col::line);
        g.drawRoundedRectangle(r.reduced(0.5f), 5.0f, 1.0f);
        // arrow
        juce::Path p;
        float ax = (float)w - 13, ay = (float)h * 0.5f - 2;
        p.addTriangle(ax, ay, ax + 7, ay, ax + 3.5f, ay + 5);
        g.setColour(col::textDim);
        g.fillPath(p);
    }
    juce::Font getComboBoxFont(juce::ComboBox&) override { return monoFont(10.0f); }
    void positionComboBoxText(juce::ComboBox& box, juce::Label& label) override {
        label.setBounds(9, 0, box.getWidth() - 22, box.getHeight());
        label.setFont(monoFont(10.0f));
    }

    void drawButtonBackground(juce::Graphics& g, juce::Button& b, const juce::Colour&,
                              bool over, bool down) override {
        auto r = b.getLocalBounds().toFloat();
        // Toggle buttons (SYNC / TRIG) carry their own buttonOnColourId — a bright
        // accent fill paired with a dark textColourOnId for contrast. Without this
        // branch the fill never changed, so the on-state's dark text landed on the
        // same dark off-state fill and read as unreadable / deactivated.
        bool on = b.getToggleState();
        g.setColour(on ? b.findColour(juce::TextButton::buttonOnColourId) : juce::Colour(0xff11141c));
        g.fillRoundedRectangle(r, 6.0f);
        g.setColour(on ? b.findColour(juce::TextButton::buttonOnColourId) : (over || down ? col::acA : col::line));
        g.drawRoundedRectangle(r.reduced(0.5f), 6.0f, 1.0f);
    }
    juce::Font getTextButtonFont(juce::TextButton&, int) override { return monoFont(11.0f); }
};

} // namespace fui
