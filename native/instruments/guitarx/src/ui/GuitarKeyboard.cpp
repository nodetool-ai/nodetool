#include "GuitarKeyboard.h"

namespace guitarx
{

GuitarKeyboard::GuitarKeyboard(juce::MidiKeyboardState& stateRef)
    : keyboardState(stateRef)
{
}

bool GuitarKeyboard::isBlackKey(int midiNote) noexcept
{
    const int n = midiNote % 12;
    return n == 1 || n == 3 || n == 6 || n == 8 || n == 10;
}

void GuitarKeyboard::resized()
{
    rebuildLayout();
}

void GuitarKeyboard::rebuildLayout()
{
    whiteKeys.clear();
    blackKeys.clear();

    int numWhite = 0;
    for (int m = kLowestNote; m <= kHighestNote; ++m)
        if (!isBlackKey(m)) ++numWhite;

    const auto area = getLocalBounds().toFloat().reduced(3.0f, 3.0f);
    const float whiteW = area.getWidth() / static_cast<float>(std::max(1, numWhite));
    const float whiteH = area.getHeight();
    const float blackW = whiteW * 0.62f;
    const float blackH = whiteH * 0.60f;

    int wIdx = 0;
    for (int m = kLowestNote; m <= kHighestNote; ++m)
    {
        if (!isBlackKey(m))
        {
            KeyRect kr;
            kr.midiNote = m;
            kr.isBlack = false;
            kr.rect = juce::Rectangle<float>(area.getX() + static_cast<float>(wIdx) * whiteW,
                                             area.getY(), whiteW, whiteH);
            whiteKeys.push_back(kr);
            ++wIdx;
        }
        else
        {
            KeyRect kr;
            kr.midiNote = m;
            kr.isBlack = true;
            const float xCenter = area.getX() + static_cast<float>(wIdx) * whiteW;
            kr.rect = juce::Rectangle<float>(xCenter - blackW * 0.5f, area.getY(), blackW, blackH);
            blackKeys.push_back(kr);
        }
    }
}

int GuitarKeyboard::noteAtPoint(juce::Point<float> p) const
{
    for (const auto& k : blackKeys)
        if (k.rect.contains(p)) return k.midiNote;
    for (const auto& k : whiteKeys)
        if (k.rect.contains(p)) return k.midiNote;
    return -1;
}

void GuitarKeyboard::mouseDown(const juce::MouseEvent& e)
{
    const int note = noteAtPoint(e.position);
    if (note >= 0)
    {
        activeMouseNote = note;
        const float vel = juce::jlimit(0.35f, 0.98f, 0.45f + 0.50f * (e.position.y / std::max(1.0f, static_cast<float>(getHeight()))));
        keyboardState.noteOn(1, note, vel);
        repaint();
    }
}

void GuitarKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = noteAtPoint(e.position);
    if (note != activeMouseNote)
    {
        if (activeMouseNote >= 0)
            keyboardState.noteOff(1, activeMouseNote, 0.0f);
        activeMouseNote = note;
        if (activeMouseNote >= 0)
            keyboardState.noteOn(1, activeMouseNote, 0.80f);
        repaint();
    }
}

void GuitarKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (activeMouseNote >= 0)
    {
        keyboardState.noteOff(1, activeMouseNote, 0.0f);
        activeMouseNote = -1;
        repaint();
    }
}

void GuitarKeyboard::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(juce::Colour(0xFF0E0B09));
    g.fillRoundedRectangle(r, 6.0f);
    g.setColour(Palette::tweedBorder);
    g.drawRoundedRectangle(r, 6.0f, 1.0f);

    // Draw ivory/warm-white keys
    for (const auto& k : whiteKeys)
    {
        const bool down = keyboardState.isNoteOnForChannels(0xFFFF, k.midiNote);
        auto kr = k.rect.reduced(0.75f, 0.5f);

        if (down)
        {
            g.setColour(juce::Colour(0xFFFF7A00));
        }
        else
        {
            juce::ColourGradient grad(juce::Colour(0xFFEEE6D8), kr.getX(), kr.getY(),
                                      juce::Colour(0xFFD6CBB8), kr.getX(), kr.getBottom(), false);
            g.setGradientFill(grad);
        }
        g.fillRoundedRectangle(kr, 3.0f);
        g.setColour(juce::Colour(0xFF28211B).withAlpha(0.75f));
        g.drawRoundedRectangle(kr, 3.0f, 0.8f);
        if (down)
        {
            g.setColour(juce::Colour(0xFFFFE9A8));
            g.drawRoundedRectangle(kr.reduced(1.0f), 3.0f, 2.0f);
        }

        // Octave & guitar range markers (E2, C3, C4, C5, C6, E6)
        if (k.midiNote == 40 || k.midiNote == 48 || k.midiNote == 60 || k.midiNote == 72 || k.midiNote == 84 || k.midiNote == 88)
        {
            const juce::String lbl = (k.midiNote == 40) ? "E2"
                                   : (k.midiNote == 88) ? "E6"
                                   : ("C" + juce::String((k.midiNote / 12) - 1));
            g.setColour(down ? juce::Colour(0xFF1A1410) : juce::Colour(0xFF5D5042));
            g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
            g.drawFittedText(lbl, kr.withTop(kr.getBottom() - 16.0f).toNearestInt(), juce::Justification::centred, 1);
        }
    }

    // Draw ebony black keys
    for (const auto& k : blackKeys)
    {
        const bool down = keyboardState.isNoteOnForChannels(0xFFFF, k.midiNote);
        auto kr = k.rect;

        if (down)
        {
            g.setColour(juce::Colour(0xFFFF7A00).withAlpha(0.45f));
            g.fillRoundedRectangle(kr.expanded(2.0f), 3.5f);
            g.setColour(juce::Colour(0xFFFF7A00));
            g.fillRoundedRectangle(kr, 2.5f);
            g.setColour(juce::Colour(0xFFFFE9A8));
            g.drawRoundedRectangle(kr.reduced(0.5f), 2.5f, 2.0f);
        }
        else
        {
            juce::ColourGradient grad(juce::Colour(0xFF2F2823), kr.getX(), kr.getY(),
                                      juce::Colour(0xFF110D0A), kr.getX(), kr.getBottom(), false);
            g.setGradientFill(grad);
            g.fillRoundedRectangle(kr, 2.5f);
            g.setColour(juce::Colour(0xFF574A3E).withAlpha(0.55f));
            g.drawRoundedRectangle(kr.reduced(0.5f), 2.5f, 0.7f);
        }
    }
}

} // namespace guitarx
