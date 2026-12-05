#include "JunoKeyboard.h"
#include "JunoLookAndFeel.h"

namespace junox::ui
{

JunoKeyboard::JunoKeyboard(juce::MidiKeyboardState& state)
    : juce::MidiKeyboardComponent(state, juce::MidiKeyboardComponent::horizontalKeyboard)
{
    setAvailableRange(36, 84); // Classic 4-octave C2..C6 playable span
    setLowestVisibleKey(36);
    setScrollButtonsVisible(false);
    setOctaveForMiddleC(4);
    setKeyPressBaseOctave(4);
}

void JunoKeyboard::drawWhiteNote(int midiNoteNumber, juce::Graphics& g,
                                 juce::Rectangle<float> area, bool isDown, bool isOver,
                                 juce::Colour, juce::Colour)
{
    auto r = area.reduced(0.5f, 0.0f);

    // Vintage warm Roland ivory key gradient
    juce::Colour topCol = isDown ? juce::Colour(0xFFD6CEC0)
                                 : (isOver ? juce::Colour(0xFFFBF8F0) : juce::Colour(0xFFF2ECE0));
    juce::Colour botCol = isDown ? juce::Colour(0xFFBEB4A3)
                                 : juce::Colour(0xFFE1D9C9);

    juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
    g.setGradientFill(grad);
    g.fillRoundedRectangle(r.withTrimmedTop(-2.0f), 2.5f);

    // Keylip bottom shadow
    g.setColour(juce::Colour(0xFF0F1115));
    g.drawRect(r, 0.8f);

    if (isDown)
    {
        // Vivid pressed-key highlight: full saturated Roland red fill + bright outline
        g.setColour(juce::Colour(0xFFFF2A14));
        g.fillRoundedRectangle(r.withTrimmedTop(-2.0f), 2.5f);
        g.setColour(juce::Colour(0xFFFFD27A));
        g.drawRoundedRectangle(r.reduced(1.0f), 2.5f, 2.0f);
    }

    // Subtle C octave labels
    if (midiNoteNumber % 12 == 0)
    {
        const int octave = (midiNoteNumber / 12) - 1;
        g.setColour(juce::Colour(0xFF6B655B));
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText("C" + juce::String(octave),
                   r.withTrimmedTop(r.getHeight() - 18.0f).toNearestInt(),
                   juce::Justification::centred);
    }
}

void JunoKeyboard::drawBlackNote(int, juce::Graphics& g,
                                 juce::Rectangle<float> area, bool isDown, bool isOver,
                                 juce::Colour)
{
    auto r = area.reduced(0.5f, 0.0f);

    // Satin ebony black key with realistic top chamfer
    g.setColour(juce::Colours::black.withAlpha(0.55f));
    g.fillRoundedRectangle(r.translated(1.0f, 2.0f), 2.0f);

    juce::Colour topCol = isDown ? juce::Colour(0xFF333842)
                                 : (isOver ? juce::Colour(0xFF2D313A) : juce::Colour(0xFF22252C));
    juce::Colour botCol = isDown ? juce::Colour(0xFF14161B) : juce::Colour(0xFF0E1014);

    juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
    g.setGradientFill(grad);
    g.fillRoundedRectangle(r.withTrimmedTop(-2.0f), 2.0f);

    // Glossy inner facet
    auto facet = r.reduced(2.2f, 2.0f).withTrimmedBottom(7.0f);
    g.setColour(isDown ? Palette::rolandRed.withAlpha(0.35f) : juce::Colour(0xFF393E48).withAlpha(0.55f));
    g.fillRoundedRectangle(facet, 1.2f);

    if (isDown)
    {
        // Vivid pressed-key highlight: full saturated Roland red fill + bright outline
        g.setColour(juce::Colour(0xFFFF2A14));
        g.fillRoundedRectangle(r.withTrimmedTop(-2.0f), 2.0f);
        g.setColour(juce::Colour(0xFFFFD27A));
        g.drawRoundedRectangle(r.reduced(1.0f), 2.0f, 2.0f);
    }
}

} // namespace junox::ui
