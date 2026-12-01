#include "ui/ChoirKeyboard.h"
#include "ui/ChoirLookAndFeel.h"

#include <algorithm>
#include <array>

namespace choirx
{

namespace
{
constexpr int kNumWhiteKeys = 36; // C2..C7 inclusive (5 octaves + top C7)
constexpr float kRailHeight = 19.0f;
} // namespace

ChoirKeyboard::ChoirKeyboard(const ChoirSynth& synthRef,
                             std::function<void(int, float)> onNoteOn,
                             std::function<void(int)> onNoteOff)
    : synth(synthRef),
      noteOnCallback(std::move(onNoteOn)),
      noteOffCallback(std::move(onNoteOff))
{
}

bool ChoirKeyboard::isBlackKey(int midiNote) noexcept
{
    const int n = midiNote % 12;
    return n == 1 || n == 3 || n == 6 || n == 8 || n == 10;
}

int ChoirKeyboard::getWhiteKeyIndex(int midiNote) const noexcept
{
    int count = 0;
    for (int n = kLowestNote; n < midiNote; ++n)
        if (!isBlackKey(n))
            ++count;
    return count;
}

int ChoirKeyboard::hitTestNote(juce::Point<float> pos) const noexcept
{
    if (pos.y < kRailHeight || pos.y > static_cast<float>(getHeight()))
        return -1;

    const float keyAreaH = static_cast<float>(getHeight()) - kRailHeight;
    const float whiteW = static_cast<float>(getWidth()) / static_cast<float>(kNumWhiteKeys);
    const float blackW = whiteW * 0.62f;
    const float blackH = keyAreaH * 0.60f;

    // Check black keys first (they sit on top of white keys)
    if (pos.y <= kRailHeight + blackH)
    {
        for (int n = kLowestNote; n <= kHighestNote; ++n)
        {
            if (isBlackKey(n))
            {
                const int wIdx = getWhiteKeyIndex(n);
                const float bx = static_cast<float>(wIdx) * whiteW - blackW * 0.5f;
                if (pos.x >= bx && pos.x <= bx + blackW)
                    return n;
            }
        }
    }

    // Otherwise check white keys
    const int wIdx = std::clamp(static_cast<int>(pos.x / whiteW), 0, kNumWhiteKeys - 1);
    int count = 0;
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (!isBlackKey(n))
        {
            if (count == wIdx)
                return n;
            ++count;
        }
    }
    return -1;
}

void ChoirKeyboard::mouseDown(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note >= 0)
    {
        mouseHeldNote = note;
        if (noteOnCallback) noteOnCallback(note, 0.85f);
        repaint();
    }
}

void ChoirKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note != mouseHeldNote)
    {
        if (mouseHeldNote >= 0 && noteOffCallback)
            noteOffCallback(mouseHeldNote);
        mouseHeldNote = note;
        if (mouseHeldNote >= 0 && noteOnCallback)
            noteOnCallback(mouseHeldNote, 0.85f);
        repaint();
    }
}

void ChoirKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (mouseHeldNote >= 0 && noteOffCallback)
        noteOffCallback(mouseHeldNote);
    mouseHeldNote = -1;
    repaint();
}

void ChoirKeyboard::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat();
    const float whiteW = bounds.getWidth() / static_cast<float>(kNumWhiteKeys);

    // 1. SATB Register Range Rail along top (y = 0 .. kRailHeight)
    auto noteToRailX = [&](int midiNote) -> float {
        return static_cast<float>(getWhiteKeyIndex(midiNote)) * whiteW;
    };

    struct SatbZone { const char* name; int startNote; int endNote; juce::Colour col; VoiceSection sec; };
    const std::array<SatbZone, 4> zones {{
        { "BASS  (C2 - E3)",     36, 52, juce::Colour(0xFF6B7D99), VoiceSection::Bass },
        { "TENOR  (E3 - C4)",    52, 60, juce::Colour(0xFFB97D45), VoiceSection::Tenor },
        { "ALTO  (C4 - A4)",     60, 69, juce::Colour(0xFFD8B26E), VoiceSection::Alto },
        { "SOPRANO  (A4 - C7)",  69, 97, juce::Colour(0xFFC85D52), VoiceSection::Soprano }
    }};

    g.setColour(Palette::bgWell);
    g.fillRect(0.0f, 0.0f, bounds.getWidth(), kRailHeight);

    for (const auto& z : zones)
    {
        const float x0 = noteToRailX(z.startNote);
        const float x1 = (z.endNote > kHighestNote) ? bounds.getWidth() : noteToRailX(z.endNote);
        const auto zr = juce::Rectangle<float>(x0 + 1.0f, 1.0f, std::max(4.0f, x1 - x0 - 2.0f), kRailHeight - 3.0f);

        const bool highlighted = (currentSection == VoiceSection::AutoSATB) || (currentSection == z.sec);
        g.setColour(z.col.withAlpha(highlighted ? 0.24f : 0.08f));
        g.fillRoundedRectangle(zr, 2.5f);

        g.setColour(z.col.withAlpha(highlighted ? 0.72f : 0.25f));
        g.fillRect(zr.getX(), zr.getBottom() - 2.0f, zr.getWidth(), 2.0f);

        g.setColour(highlighted ? Palette::ivory.withAlpha(0.92f) : Palette::textDim);
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawText(z.name, zr.toNearestInt(), juce::Justification::centred, false);
    }

    // 2. White Keys
    const float keyTop = kRailHeight;
    const float keyH = bounds.getHeight() - kRailHeight;
    int wIdx = 0;

    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (isBlackKey(n)) continue;

        const bool active = synth.isNoteActive(n) || (n == mouseHeldNote);
        const auto kr = juce::Rectangle<float>(static_cast<float>(wIdx) * whiteW, keyTop, whiteW - 1.0f, keyH);

        if (active)
        {
            juce::ColourGradient actGrad(Palette::goldBright, kr.getX(), kr.getY(),
                                         Palette::amber, kr.getX(), kr.getBottom(), false);
            g.setGradientFill(actGrad);
            g.fillRoundedRectangle(kr, 2.5f);
        }
        else
        {
            juce::ColourGradient wGrad(juce::Colour(0xFFE7E2D7), kr.getX(), kr.getY(),
                                       juce::Colour(0xFFCFC8BA), kr.getX(), kr.getBottom(), false);
            g.setGradientFill(wGrad);
            g.fillRoundedRectangle(kr, 2.5f);
        }

        g.setColour(juce::Colour(0xFF151821));
        g.drawRoundedRectangle(kr, 2.5f, 0.8f);

        // Subtle octave labels on C keys (C2..C7)
        if (n % 12 == 0)
        {
            const int oct = (n / 12) - 1;
            g.setColour(active ? Palette::bgDeep : juce::Colour(0xFF5D5950));
            g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
            g.drawText("C" + juce::String(oct),
                       static_cast<int>(kr.getX()), static_cast<int>(kr.getBottom() - 15.0f),
                       static_cast<int>(kr.getWidth()), 13, juce::Justification::centred);
        }

        ++wIdx;
    }

    // 3. Black Keys
    const float blackW = whiteW * 0.62f;
    const float blackH = keyH * 0.60f;
    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (!isBlackKey(n)) continue;

        const bool active = synth.isNoteActive(n) || (n == mouseHeldNote);
        const int leftWhite = getWhiteKeyIndex(n);
        const float bx = static_cast<float>(leftWhite) * whiteW - blackW * 0.5f;
        const auto br = juce::Rectangle<float>(bx, keyTop, blackW, blackH);

        if (active)
        {
            juce::ColourGradient actGrad(Palette::goldBright, br.getX(), br.getY(),
                                         Palette::crimson, br.getX(), br.getBottom(), false);
            g.setGradientFill(actGrad);
            g.fillRoundedRectangle(br, 2.5f);
        }
        else
        {
            juce::ColourGradient bGrad(juce::Colour(0xFF282C36), br.getX(), br.getY(),
                                       juce::Colour(0xFF101218), br.getX(), br.getBottom(), false);
            g.setGradientFill(bGrad);
            g.fillRoundedRectangle(br, 2.5f);
        }

        g.setColour(juce::Colours::black.withAlpha(0.75f));
        g.drawRoundedRectangle(br, 2.5f, 1.0f);
    }

    // Outer metallic border around keyboard
    g.setColour(Palette::borderGold.withAlpha(0.55f));
    g.drawRect(bounds, 1.0f);
}

} // namespace choirx
