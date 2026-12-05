#include "ProphetKeyboard.h"
#include "ProphetLookAndFeel.h"

namespace prophetx::ui
{

ProphetKeyboard::ProphetKeyboard(juce::MidiKeyboardState& keyboardState)
    : state(keyboardState)
{
}

bool ProphetKeyboard::isBlackKey(int midiNote) noexcept
{
    const int pc = midiNote % 12;
    return pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10;
}

int ProphetKeyboard::getNumWhiteKeys() const noexcept
{
    int count = 0;
    for (int n = kLowestNote; n <= kHighestNote; ++n)
        if (!isBlackKey(n)) ++count;
    return count;
}

juce::Rectangle<float> ProphetKeyboard::getKeyRect(int midiNote) const noexcept
{
    const auto b = getLocalBounds().toFloat().withTrimmedTop(6.0f); // 6px red felt strip
    const float whiteW = b.getWidth() / static_cast<float>(getNumWhiteKeys());
    const float whiteH = b.getHeight();
    const float blackW = whiteW * 0.62f;
    const float blackH = whiteH * 0.62f;

    int whiteIdx = 0;
    for (int n = kLowestNote; n < midiNote; ++n)
        if (!isBlackKey(n)) ++whiteIdx;

    if (!isBlackKey(midiNote))
        return { b.getX() + static_cast<float>(whiteIdx) * whiteW, b.getY(), whiteW, whiteH };

    // Black key centered slightly musically over boundary between whiteIdx-1 and whiteIdx
    const int pc = midiNote % 12;
    float shift = 0.0f;
    if (pc == 1 || pc == 6) shift = -0.06f * whiteW;
    else if (pc == 3 || pc == 10) shift = +0.06f * whiteW;

    const float cx = b.getX() + static_cast<float>(whiteIdx) * whiteW + shift;
    return { cx - blackW * 0.5f, b.getY(), blackW, blackH };
}

int ProphetKeyboard::hitTestNote(juce::Point<float> pos) const noexcept
{
    // Black keys first (higher z-order)
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (isBlackKey(n) && getKeyRect(n).contains(pos))
            return n;
    }
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (!isBlackKey(n) && getKeyRect(n).contains(pos))
            return n;
    }
    return -1;
}

void ProphetKeyboard::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();

    // Recessed keybed background
    g.setColour(juce::Colour(0xff08090b));
    g.fillRect(b);

    // Classic Prophet-5 crimson red keybed felt strip along the top edge
    const auto felt = b.withHeight(6.0f);
    juce::ColourGradient feltGrad(juce::Colour(0xff7e1512), felt.getTopLeft(),
                                  juce::Colour(0xff420a09), felt.getBottomLeft(), false);
    g.setGradientFill(feltGrad);
    g.fillRect(felt);

    // 1. Draw White Keys
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (isBlackKey(n)) continue;
        const auto r = getKeyRect(n).reduced(0.6f, 0.0f);
        const bool down = state.isNoteOnForChannels(0xffff, n);

        juce::Colour topCol = down ? juce::Colour(0xffffd6c8) : juce::Colour(0xfff4f1e8);
        juce::Colour botCol = down ? juce::Colour(0xffe89f8a) : juce::Colour(0xffdcd8cc);

        juce::ColourGradient grad(topCol, r.getTopLeft(), botCol, r.getBottomLeft(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(r, 2.0f);

        if (down)
        {
            // Vivid pressed state: solid saturated red with a bright inner outline
            g.setColour(juce::Colour(0xffff1a0d));
            g.fillRoundedRectangle(r, 2.0f);
            g.setColour(juce::Colour(0xffffd27a));
            g.drawRoundedRectangle(r.reduced(1.0f), 2.0f, 2.0f);
        }
        else
        {
            // Subtle key border & front lip
            g.setColour(juce::Colour(0xff2a2b30).withAlpha(0.70f));
            g.drawRoundedRectangle(r, 2.0f, 0.8f);
        }

        // Octave label on C keys
        if (n % 12 == 0)
        {
            const int oct = (n / 12) - 1;
            g.setColour(down ? juce::Colours::white : juce::Colour(0xff7a7870));
            g.setFont(juce::FontOptions(8.8f, juce::Font::bold));
            g.drawText("C" + juce::String(oct),
                       r.withTop(r.getBottom() - 16.0f).toNearestInt(),
                       juce::Justification::centred, false);
        }
    }

    // 2. Draw Black Keys
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (!isBlackKey(n)) continue;
        const auto r = getKeyRect(n);
        const bool down = state.isNoteOnForChannels(0xffff, n);

        // Cast shadow
        g.setColour(juce::Colours::black.withAlpha(0.45f));
        g.fillRoundedRectangle(r.translated(1.2f, 2.0f), 2.0f);

        juce::Colour topCol = down ? juce::Colour(0xff6a231c) : juce::Colour(0xff2c2e34);
        juce::Colour botCol = down ? juce::Colour(0xff38110d) : juce::Colour(0xff0d0e11);

        juce::ColourGradient grad(topCol, r.getTopLeft(), botCol, r.getBottomLeft(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(r, 2.0f);

        // Sculpted ebony top face sheen
        const auto face = r.reduced(2.2f, 3.0f).withTrimmedBottom(6.0f);
        g.setColour(down ? Colors::ledRedOn.withAlpha(0.35f) : juce::Colours::white.withAlpha(0.11f));
        g.fillRoundedRectangle(face, 1.2f);

        g.setColour(juce::Colours::black.withAlpha(0.85f));
        g.drawRoundedRectangle(r, 2.0f, 0.9f);

        if (down)
        {
            g.setColour(juce::Colour(0xffff1a0d));
            g.fillRoundedRectangle(r, 2.0f);
            g.setColour(juce::Colour(0xffffd27a));
            g.drawRoundedRectangle(r.reduced(1.0f), 2.0f, 2.0f);
        }
    }
}

void ProphetKeyboard::mouseDown(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note >= 0)
    {
        activeMouseNote = note;
        const float vel = juce::jlimit(0.25f, 1.0f, e.position.y / std::max(1.0f, static_cast<float>(getHeight())));
        state.noteOn(1, note, vel);
        repaint();
    }
}

void ProphetKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note != activeMouseNote)
    {
        if (activeMouseNote >= 0)
            state.noteOff(1, activeMouseNote, 0.0f);
        activeMouseNote = note;
        if (activeMouseNote >= 0)
        {
            const float vel = juce::jlimit(0.25f, 1.0f, e.position.y / std::max(1.0f, static_cast<float>(getHeight())));
            state.noteOn(1, activeMouseNote, vel);
        }
        repaint();
    }
}

void ProphetKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (activeMouseNote >= 0)
    {
        state.noteOff(1, activeMouseNote, 0.0f);
        activeMouseNote = -1;
        repaint();
    }
}

} // namespace prophetx::ui
