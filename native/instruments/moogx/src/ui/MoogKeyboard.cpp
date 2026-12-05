#include "MoogKeyboard.h"

namespace moogx::ui {

MoogKeyboard::MoogKeyboard()
{
    externalDown_.fill(false);
}

bool MoogKeyboard::isBlackKey(int midiNote) noexcept
{
    const int pc = midiNote % 12;
    return pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10;
}

void MoogKeyboard::setExternalNoteState(int midiNote, bool isDown)
{
    if (midiNote < 0 || midiNote > 127)
        return;
    if (externalDown_[static_cast<size_t>(midiNote)] != isDown)
    {
        externalDown_[static_cast<size_t>(midiNote)] = isDown;
        repaint();
    }
}

void MoogKeyboard::resized()
{
    rebuildKeyGeometry();
}

void MoogKeyboard::rebuildKeyGeometry()
{
    whiteKeys_.clear();
    blackKeys_.clear();

    const auto area = getLocalBounds().toFloat().reduced(2.0f, 2.0f);
    int numWhite = 0;
    for (int n = kStartNote; n <= kEndNote; ++n)
        if (!isBlackKey(n)) ++numWhite;

    const float whiteW = area.getWidth() / static_cast<float>(std::max(1, numWhite));
    const float whiteH = area.getHeight();
    const float blackW = whiteW * 0.60f;
    const float blackH = whiteH * 0.62f;

    int whiteIdx = 0;
    for (int n = kStartNote; n <= kEndNote; ++n)
    {
        if (!isBlackKey(n))
        {
            const float x = area.getX() + static_cast<float>(whiteIdx) * whiteW;
            whiteKeys_.push_back({ n, false, { x, area.getY(), whiteW, whiteH } });
            ++whiteIdx;
        }
        else
        {
            // Place black key straddling the boundary between previous and next white key
            const float boundaryX = area.getX() + static_cast<float>(whiteIdx) * whiteW;
            // Subtle authentic Pratt-Read key offset per pitch class
            const int pc = n % 12;
            float offset = 0.0f;
            if (pc == 1 || pc == 6)      offset = -whiteW * 0.05f;
            else if (pc == 3 || pc == 10) offset =  whiteW * 0.05f;

            blackKeys_.push_back({ n, true, { boundaryX - blackW * 0.5f + offset, area.getY(), blackW, blackH } });
        }
    }
}

void MoogKeyboard::paint(juce::Graphics& g)
{
    // Dark keybed recess shadow
    g.setColour(juce::Colour(0xff0A0B0C));
    g.fillRect(getLocalBounds());

    // Red vintage felt strip along top of keys (authentic Pratt-Read Minimoog detail!)
    g.setColour(juce::Colour(0xff7E1B1B));
    g.fillRect(2, 0, getWidth() - 4, 4);

    // Draw ivory white keys
    for (const auto& k : whiteKeys_)
    {
        const bool down = (mouseHeldNote_ == k.midiNote) || externalDown_[static_cast<size_t>(k.midiNote)]
                          || (isNoteHeldProvider && isNoteHeldProvider(k.midiNote));
        auto r = k.bounds.reduced(0.75f, 0.0f);
        r.setTop(r.getY() + 2.0f);

        juce::Colour topCol = down ? juce::Colour(0xffDFD7C2) : juce::Colour(0xffF6F3EA);
        juce::Colour botCol = down ? juce::Colour(0xffC5BBA0) : juce::Colour(0xffE4DEC9);
        juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(r, 2.5f);

        // Front key lip shadow
        g.setColour(juce::Colours::black.withAlpha(down ? 0.35f : 0.22f));
        g.drawRoundedRectangle(r, 2.5f, 0.9f);
        if (!down)
        {
            g.setColour(juce::Colour(0xffC8C1AD));
            g.fillRect(r.getX() + 1.0f, r.getBottom() - 4.0f, r.getWidth() - 2.0f, 3.5f);
        }
        else
        {
            // Vivid pressed-key highlight: full saturated amber fill + bright outline
            g.setColour(juce::Colour(0xffFF8C00));
            g.fillRoundedRectangle(r, 2.5f);
            g.setColour(juce::Colour(0xffFFE08A));
            g.drawRoundedRectangle(r.reduced(1.0f), 2.5f, 2.0f);
        }

        // Subtle octave C labels (C2, C3, C4, C5)
        if (k.midiNote % 12 == 0)
        {
            const int oct = (k.midiNote / 12) - 1;
            g.setColour(juce::Colour(0xff7A7568));
            g.setFont(juce::Font(juce::FontOptions(9.0f).withStyle("Bold")));
            g.drawText("C" + juce::String(oct),
                       juce::Rectangle<float>(r.getX(), r.getBottom() - 22.0f, r.getWidth(), 14.0f),
                       juce::Justification::centred, false);
        }
    }

    // Draw ebony black keys on top
    for (const auto& k : blackKeys_)
    {
        const bool down = (mouseHeldNote_ == k.midiNote) || externalDown_[static_cast<size_t>(k.midiNote)]
                          || (isNoteHeldProvider && isNoteHeldProvider(k.midiNote));
        auto r = k.bounds;
        r.setTop(r.getY() + 2.0f);

        // Cast drop shadow onto ivory keys
        g.setColour(juce::Colours::black.withAlpha(0.45f));
        g.fillRoundedRectangle(r.translated(1.5f, 2.5f), 2.0f);

        juce::Colour topCol = down ? juce::Colour(0xff353840) : juce::Colour(0xff25272C);
        juce::Colour botCol = down ? juce::Colour(0xff1A1C20) : juce::Colour(0xff0E0F12);
        juce::ColourGradient grad(topCol, r.getX(), r.getY(), botCol, r.getX(), r.getBottom(), false);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(r, 2.0f);

        // Top glossy chamfered ebony facet
        auto topFace = r.reduced(2.5f, 2.0f).withBottom(r.getBottom() - (down ? 4.0f : 8.5f));
        juce::ColourGradient sheen(juce::Colour(0xff424650).withAlpha(0.65f), topFace.getX(), topFace.getY(),
                                   juce::Colour(0xff1A1C20).withAlpha(0.3f), topFace.getX(), topFace.getBottom(), false);
        g.setGradientFill(sheen);
        g.fillRoundedRectangle(topFace, 1.5f);

        if (down)
        {
            // Vivid pressed-key highlight: full saturated amber fill + bright outline
            g.setColour(juce::Colour(0xffFF8C00));
            g.fillRoundedRectangle(r, 2.0f);
            g.setColour(juce::Colour(0xffFFE08A));
            g.drawRoundedRectangle(r.reduced(1.0f), 2.0f, 2.0f);
        }
    }
}

int MoogKeyboard::hitTestNote(juce::Point<float> pos) const noexcept
{
    for (const auto& k : blackKeys_)
        if (k.bounds.contains(pos))
            return k.midiNote;

    for (const auto& k : whiteKeys_)
        if (k.bounds.contains(pos))
            return k.midiNote;

    return -1;
}

void MoogKeyboard::mouseDown(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note >= 0)
    {
        mouseHeldNote_ = note;
        // Expressive vertical velocity across key height (0.65 .. 1.0)
        const float vel = std::clamp(0.65f + 0.35f * (e.position.y / std::max(1.0f, static_cast<float>(getHeight()))), 0.5f, 1.0f);
        if (onNoteOn)
            onNoteOn(note, vel);
        repaint();
    }
}

void MoogKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note != mouseHeldNote_)
    {
        if (mouseHeldNote_ >= 0 && onNoteOff)
            onNoteOff(mouseHeldNote_);
        mouseHeldNote_ = note;
        if (mouseHeldNote_ >= 0 && onNoteOn)
            onNoteOn(mouseHeldNote_, 0.85f);
        repaint();
    }
}

void MoogKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (mouseHeldNote_ >= 0)
    {
        if (onNoteOff)
            onNoteOff(mouseHeldNote_);
        mouseHeldNote_ = -1;
        repaint();
    }
}

} // namespace moogx::ui
