// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/Theme.h. The glyph and shadow caches, the mod-source palette,
// the navigation accent and the icon paths are dropped: they are static
// mutable state or serve removed panels.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once
#include <juce_gui_basics/juce_gui_basics.h>

// Shared palette and drawing helpers of the machined-dark panel styling.
// Message thread only.
namespace fui {

namespace col {
    const juce::Colour bg       {0xff06070b};
    const juce::Colour panelHi  {0xff181c26};
    const juce::Colour panelLo  {0xff0d1017};
    const juce::Colour line     {juce::Colours::white.withAlpha(0.07f)};
    const juce::Colour text     {0xffdfe6f3};
    const juce::Colour textDim  {0xff6b768c};
    const juce::Colour textHint {0xff93a0b8};
    const juce::Colour acA      {0xff4de8ff}; // osc A  (cyan)
    const juce::Colour acB      {0xffffa14d}; // osc B  (amber)
    const juce::Colour acF      {0xffb18cff}; // filter (violet)
    const juce::Colour acN      {0xff9fb4d8}; // neutral
    const juce::Colour acBass   {0xff4dff9a}; // BL-1 acid green
    const juce::Colour display  {0xff07090e};
    const juce::Colour knobBody {0xff161b25};
    const juce::Colour ptr      {0xffe8edf7};
}

enum class Accent { A, B, F, N };

// The primary accent is a value of each editor, not a global: BL-1 passes
// its acid green, WT-1 and DR-1 keep cyan.
inline juce::Colour accentColour(Accent a, juce::Colour primary = col::acA) {
    switch (a) { case Accent::A: return primary; case Accent::B: return col::acB;
                 case Accent::F: return col::acF; case Accent::N: return col::acN; }
    return col::acN;
}

// Panel: rounded rect, vertical gradient and top inner highlight.
inline void drawPanel(juce::Graphics& g, juce::Rectangle<float> r, float radius = 12.0f) {
    g.setColour(juce::Colours::black.withAlpha(0.3f));
    g.fillRoundedRectangle(r.translated(0.0f, 4.0f), radius);
    g.setGradientFill(juce::ColourGradient(col::panelHi, r.getX(), r.getY(),
                                           col::panelLo, r.getX(), r.getBottom(), false));
    g.fillRoundedRectangle(r, radius);
    g.setColour(juce::Colours::white.withAlpha(0.05f));
    g.drawHorizontalLine(static_cast<int>(r.getY()) + 1, r.getX() + radius, r.getRight() - radius);
    g.setColour(col::line);
    g.drawRoundedRectangle(r.reduced(0.5f), radius, 1.0f);
}

inline void drawDisplayBox(juce::Graphics& g, juce::Rectangle<float> r, float radius = 9.0f) {
    g.setColour(col::display);
    g.fillRoundedRectangle(r, radius);
    g.setColour(col::line);
    g.drawRoundedRectangle(r.reduced(0.5f), radius, 1.0f);
}

// Text with manual letter-spacing, one glyph at a time.
inline void drawSpaced(juce::Graphics& g, const juce::String& s, juce::Rectangle<int> area,
                       float tracking, juce::Justification just = juce::Justification::centredLeft) {
    if (s.isEmpty()) return;
    const auto f = g.getCurrentFont();
    float total = 0;
    for (int i = 0; i < s.length(); ++i)
        total += juce::GlyphArrangement::getStringWidth(f, s.substring(i, i + 1)) + tracking;
    total -= tracking;
    auto x = static_cast<float>(area.getX());
    const auto width = static_cast<float>(area.getWidth());
    if (just.testFlags(juce::Justification::horizontallyCentred)) x += (width - total) * 0.5f;
    else if (just.testFlags(juce::Justification::right)) x += width - total;
    for (int i = 0; i < s.length(); ++i) {
        const auto ch = s.substring(i, i + 1);
        g.drawText(ch, juce::Rectangle<float>(x, static_cast<float>(area.getY()), 40.0f,
                                              static_cast<float>(area.getHeight())).toNearestInt(),
                   juce::Justification::centredLeft, false);
        x += juce::GlyphArrangement::getStringWidth(f, ch) + tracking;
    }
}

// FableSynth embeds Michroma and IBM Plex Mono. This copy uses the system
// stand-ins of the original fallback path.
inline juce::Font monoFont(float h, bool bold = false) {
    return juce::Font(juce::FontOptions(juce::Font::getDefaultMonospacedFontName(), h,
                                        bold ? juce::Font::bold : juce::Font::plain));
}
inline juce::Font dispFont(float h) { return juce::Font(juce::FontOptions(h, juce::Font::bold)); }

} // namespace fui
