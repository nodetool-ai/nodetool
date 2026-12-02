#include "WorldKeyboard.h"

namespace worldx::ui
{

WorldKeyboard::WorldKeyboard()
{
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
}

void WorldKeyboard::setScaleInfo(dsp::ScaleType scale, int rootPitchClass)
{
    if (activeScale != scale || activeRoot != rootPitchClass)
    {
        activeScale = scale;
        activeRoot = ((rootPitchClass % 12) + 12) % 12;
        repaint();
    }
}

void WorldKeyboard::setHeldNotes(const std::array<bool, 128>& held)
{
    if (heldNotes != held)
    {
        heldNotes = held;
        repaint();
    }
}

bool WorldKeyboard::isBlackKey(int midiNote) noexcept
{
    const int pc = midiNote % 12;
    return pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10;
}

juce::Rectangle<float> WorldKeyboard::getKeyRect(int midiNote) const noexcept
{
    // Count total white keys from C2 (36) to C7 (96) -> 36 white keys
    constexpr int kNumWhiteKeys = 36;
    const auto inner = getLocalBounds().toFloat().reduced(6.0f, 6.0f);
    const float whiteW = inner.getWidth() / static_cast<float>(kNumWhiteKeys);
    const float whiteH = inner.getHeight();

    int whiteIdx = 0;
    for (int n = kFirstNote; n < midiNote; ++n)
        if (!isBlackKey(n))
            ++whiteIdx;

    if (!isBlackKey(midiNote))
    {
        return {inner.getX() + static_cast<float>(whiteIdx) * whiteW, inner.getY(), whiteW, whiteH};
    }

    const float blackW = whiteW * 0.64f;
    const float blackH = whiteH * 0.60f;
    const float bx = inner.getX() + static_cast<float>(whiteIdx) * whiteW - blackW * 0.5f;
    return {bx, inner.getY(), blackW, blackH};
}

int WorldKeyboard::noteAtPosition(juce::Point<float> pos) const noexcept
{
    // Check black keys first (they sit on top)
    for (int n = kFirstNote; n <= kLastNote; ++n)
    {
        if (isBlackKey(n) && getKeyRect(n).contains(pos))
            return n;
    }
    for (int n = kFirstNote; n <= kLastNote; ++n)
    {
        if (!isBlackKey(n) && getKeyRect(n).contains(pos))
            return n;
    }
    return -1;
}

void WorldKeyboard::mouseDown(const juce::MouseEvent& e)
{
    const int note = noteAtPosition(e.position);
    if (note >= 0)
    {
        mouseNote = note;
        const float vel = std::clamp(0.45f + 0.55f * (e.position.y / std::max(1.0f, static_cast<float>(getHeight()))), 0.2f, 1.0f);
        if (onNoteOn)
            onNoteOn(note, vel);
    }
}

void WorldKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = noteAtPosition(e.position);
    if (note != mouseNote)
    {
        if (mouseNote >= 0 && onNoteOff)
            onNoteOff(mouseNote);
        mouseNote = note;
        if (mouseNote >= 0 && onNoteOn)
            onNoteOn(mouseNote, 0.80f);
    }
}

void WorldKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (mouseNote >= 0 && onNoteOff)
        onNoteOff(mouseNote);
    mouseNote = -1;
}

void WorldKeyboard::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat();
    g.setColour(palette::ebonyDeep);
    g.fillRoundedRectangle(bounds, 7.0f);
    g.setColour(palette::bronzeBorder);
    g.drawRoundedRectangle(bounds.reduced(0.5f), 7.0f, 1.1f);

    const bool showScaleOverlay = (activeScale != dsp::ScaleType::Equal12TET);

    // 1. Draw White Keys
    for (int n = kFirstNote; n <= kLastNote; ++n)
    {
        if (isBlackKey(n))
            continue;

        const auto r = getKeyRect(n).reduced(0.8f, 0.5f);
        const bool isHeld = heldNotes[static_cast<size_t>(n)] || (mouseNote == n);
        const bool inScale = dsp::isNoteInScale(n, activeScale, activeRoot);
        const bool isMicro = dsp::isNoteMicrotonal(n, activeScale, activeRoot);
        const bool isRoot = ((n % 12) == activeRoot);

        if (isHeld)
        {
            juce::ColourGradient grad(palette::goldAccent, r.getX(), r.getY(),
                                      palette::terracotta, r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        else if (showScaleOverlay && !inScale)
        {
            g.setColour(juce::Colour(0xffbfb2a1)); // slightly muted warm ivory for out-of-scale keys
        }
        else
        {
            juce::ColourGradient grad(juce::Colour(0xfff4eadb), r.getX(), r.getY(),
                                      juce::Colour(0xffe1d2bc), r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        g.fillRoundedRectangle(r, 3.0f);

        g.setColour(palette::ebonyBg.withAlpha(0.7f));
        g.drawRoundedRectangle(r, 3.0f, 0.9f);

        // Scale degree / microtonal / root markers near bottom of white key
        if (showScaleOverlay && (inScale || isMicro))
        {
            if (isRoot)
            {
                g.setColour(palette::terracotta);
                g.fillEllipse(r.getCentreX() - 4.0f, r.getBottom() - 25.0f, 8.0f, 8.0f);
            }
            else if (isMicro)
            {
                g.setColour(palette::terracotta);
                g.fillRoundedRectangle(r.getX() + 3.0f, r.getBottom() - 26.0f, r.getWidth() - 6.0f, 12.0f, 2.5f);
                g.setColour(palette::sandstone);
                g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
                g.drawFittedText("1/4", juce::Rectangle<int>(static_cast<int>(r.getX()), static_cast<int>(r.getBottom() - 27.0f),
                                                              static_cast<int>(r.getWidth()), 13),
                                 juce::Justification::centred, 1);
            }
            else if (inScale)
            {
                g.setColour(palette::goldAccent.darker(0.15f));
                g.fillRoundedRectangle(r.getX() + 4.0f, r.getBottom() - 22.0f, r.getWidth() - 8.0f, 4.0f, 2.0f);
            }
        }

        // C octave labels (C2..C7)
        if ((n % 12) == 0)
        {
            const int oct = (n / 12) - 1;
            g.setColour(isHeld ? palette::ebonyDeep : palette::sandMuted.darker(0.25f));
            g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
            g.drawFittedText("C" + juce::String(oct),
                             juce::Rectangle<int>(static_cast<int>(r.getX()), static_cast<int>(r.getBottom() - 14.0f),
                                                  static_cast<int>(r.getWidth()), 12),
                             juce::Justification::centred, 1);
        }
    }

    // 2. Draw Black Keys on top
    for (int n = kFirstNote; n <= kLastNote; ++n)
    {
        if (!isBlackKey(n))
            continue;

        const auto r = getKeyRect(n);
        const bool isHeld = heldNotes[static_cast<size_t>(n)] || (mouseNote == n);
        const bool inScale = dsp::isNoteInScale(n, activeScale, activeRoot);
        const bool isMicro = dsp::isNoteMicrotonal(n, activeScale, activeRoot);
        const bool isRoot = ((n % 12) == activeRoot);

        if (isHeld)
        {
            juce::ColourGradient grad(palette::terracotta, r.getX(), r.getY(),
                                      palette::goldAccent, r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        else
        {
            juce::ColourGradient grad(juce::Colour(0xff2c231d), r.getX(), r.getY(),
                                      juce::Colour(0xff14100d), r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        g.fillRoundedRectangle(r, 2.5f);

        g.setColour(isHeld ? palette::goldAccent : palette::bronzeBorder.withAlpha(0.65f));
        g.drawRoundedRectangle(r, 2.5f, 0.9f);

        if (showScaleOverlay && (inScale || isMicro))
        {
            if (isRoot)
            {
                g.setColour(palette::terracotta);
                g.fillEllipse(r.getCentreX() - 3.5f, r.getBottom() - 12.0f, 7.0f, 7.0f);
            }
            else if (isMicro)
            {
                g.setColour(palette::terracotta);
                g.fillEllipse(r.getCentreX() - 3.5f, r.getBottom() - 12.0f, 7.0f, 7.0f);
            }
            else if (inScale)
            {
                g.setColour(palette::goldAccent);
                g.fillRoundedRectangle(r.getX() + 3.0f, r.getBottom() - 8.0f, r.getWidth() - 6.0f, 3.5f, 1.5f);
            }
        }
    }
}

} // namespace worldx::ui
