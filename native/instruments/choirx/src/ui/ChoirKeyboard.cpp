#include "ui/ChoirKeyboard.h"
#include <cstdint>
#include "ui/ChoirLookAndFeel.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace choirx
{

namespace
{
constexpr int kNumWhiteKeys = 36; // C2..C7 inclusive (5 octaves + top C7)
constexpr float kRailHeight = 19.0f;

struct ComputerKeyMap
{
    int keyCode;
    int semitone;
    const char* label;
};

// Standard DAW / Musical Typing QWERTY piano layout (1.5 octaves: C through F+1)
constexpr std::array<ComputerKeyMap, ChoirKeyboard::kNumComputerKeys> kComputerKeyMaps {{
    { 'a',  0, "A" },
    { 'w',  1, "W" },
    { 's',  2, "S" },
    { 'e',  3, "E" },
    { 'd',  4, "D" },
    { 'f',  5, "F" },
    { 't',  6, "T" },
    { 'g',  7, "G" },
    { 'y',  8, "Y" },
    { 'h',  9, "H" },
    { 'u', 10, "U" },
    { 'j', 11, "J" },
    { 'k', 12, "K" },
    { 'o', 13, "O" },
    { 'l', 14, "L" },
    { 'p', 15, "P" },
    { ';', 16, ";" },
    { '\'', 17, "'" }
}};

bool hasBlockingModifier(const juce::ModifierKeys& mods) noexcept
{
    return mods.isCommandDown() || mods.isCtrlDown() || mods.isAltDown();
}

bool isSameAsciiKey(const juce::KeyPress& key, int asciiCode) noexcept
{
    const int kc = key.getKeyCode();
    if (kc == asciiCode)
        return true;

    if (asciiCode >= 'a' && asciiCode <= 'z')
    {
        const int upper = asciiCode - 'a' + 'A';
        if (kc == upper)
            return true;
    }

    const auto ch = key.getTextCharacter();
    if (ch != 0)
    {
        const auto lowerCh = static_cast<int>(static_cast<std::uint32_t>(juce::CharacterFunctions::toLowerCase(ch)));
        if (lowerCh == asciiCode)
            return true;
    }

    return false;
}
} // namespace

ChoirKeyboard::ChoirKeyboard(const ChoirSynth& synthRef,
                             std::function<void(int, float)> onNoteOn,
                             std::function<void(int)> onNoteOff,
                             std::function<void(bool)> onSustainPedal,
                             std::function<void()> onAllNotesOff)
    : synth(synthRef),
      noteOnCallback(std::move(onNoteOn)),
      noteOffCallback(std::move(onNoteOff)),
      sustainCallback(std::move(onSustainPedal)),
      allNotesOffCallback(std::move(onAllNotesOff))
{
    activeKeyNotes.fill(-1);
}

void ChoirKeyboard::setComputerKeyboardEnabled(bool enabled)
{
    if (computerKeyboardEnabled == enabled)
        return;

    if (!enabled)
        releaseAllComputerKeys();

    computerKeyboardEnabled = enabled;
    setWantsKeyboardFocus(enabled);
    repaint();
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

bool ChoirKeyboard::isComputerKeyNoteHeld(int midiNote) const noexcept
{
    for (int n : activeKeyNotes)
        if (n == midiNote)
            return true;
    return false;
}

bool ChoirKeyboard::isNoteHeldLocally(int midiNote) const noexcept
{
    return (mouseHeldNote == midiNote) || isComputerKeyNoteHeld(midiNote);
}

const char* ChoirKeyboard::getKeyCapLabelForNote(int midiNote) const noexcept
{
    if (!computerKeyboardEnabled)
        return nullptr;

    const int offset = midiNote - computerBaseNote;
    if (offset < 0 || offset >= static_cast<int>(kNumComputerKeys))
        return nullptr;

    return kComputerKeyMaps[static_cast<size_t>(offset)].label;
}

void ChoirKeyboard::mouseDown(const juce::MouseEvent& e)
{
    if (computerKeyboardEnabled)
        grabKeyboardFocus();

    const int note = hitTestNote(e.position);
    if (note >= 0)
    {
        mouseHeldNote = note;
        if (noteOnCallback) noteOnCallback(note, computerVelocity);
        repaint();
    }
}

void ChoirKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = hitTestNote(e.position);
    if (note != mouseHeldNote)
    {
        const int prevNote = mouseHeldNote;
        mouseHeldNote = note;

        if (prevNote >= 0 && !isNoteHeldLocally(prevNote) && noteOffCallback)
            noteOffCallback(prevNote);
        if (mouseHeldNote >= 0 && noteOnCallback)
            noteOnCallback(mouseHeldNote, computerVelocity);
        repaint();
    }
}

void ChoirKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (mouseHeldNote >= 0)
    {
        const int prevNote = mouseHeldNote;
        mouseHeldNote = -1;
        if (!isNoteHeldLocally(prevNote) && noteOffCallback)
            noteOffCallback(prevNote);
    }
    repaint();
}

bool ChoirKeyboard::keyPressed(const juce::KeyPress& key)
{
    return handleComputerKeyPressed(key);
}

bool ChoirKeyboard::keyStateChanged(bool isKeyDown)
{
    return handleComputerKeyStateChanged(isKeyDown);
}

void ChoirKeyboard::focusLost(FocusChangeType)
{
    if (mouseHeldNote >= 0)
    {
        const int prevNote = mouseHeldNote;
        mouseHeldNote = -1;
        if (!isNoteHeldLocally(prevNote) && noteOffCallback)
            noteOffCallback(prevNote);
    }
}

bool ChoirKeyboard::handleComputerKeyPressed(const juce::KeyPress& key)
{
    if (!computerKeyboardEnabled)
        return false;

    if (hasBlockingModifier(key.getModifiers()))
        return false;

    if (isSameAsciiKey(key, 'z'))
    {
        const int nextBase = std::max(kMinBaseNote, computerBaseNote - 12);
        if (nextBase != computerBaseNote)
        {
            computerBaseNote = nextBase;
            repaint();
        }
        return true;
    }

    if (isSameAsciiKey(key, 'x'))
    {
        const int nextBase = std::min(kMaxBaseNote, computerBaseNote + 12);
        if (nextBase != computerBaseNote)
        {
            computerBaseNote = nextBase;
            repaint();
        }
        return true;
    }

    if (isSameAsciiKey(key, 'c'))
    {
        computerVelocity = std::max(0.25f, std::round((computerVelocity - 0.10f) * 100.0f) / 100.0f);
        repaint();
        return true;
    }

    if (isSameAsciiKey(key, 'v'))
    {
        computerVelocity = std::min(1.00f, std::round((computerVelocity + 0.10f) * 100.0f) / 100.0f);
        repaint();
        return true;
    }

    if (key.isKeyCode(juce::KeyPress::escapeKey))
    {
        releaseAllComputerKeys();
        if (allNotesOffCallback)
            allNotesOffCallback();
        return true;
    }

    if (key.isKeyCode(juce::KeyPress::spaceKey))
    {
        handleComputerKeyStateChanged(true);
        return true;
    }

    for (const auto& mapping : kComputerKeyMaps)
    {
        if (isSameAsciiKey(key, mapping.keyCode))
        {
            handleComputerKeyStateChanged(true);
            return true;
        }
    }

    return false;
}

bool ChoirKeyboard::handleComputerKeyStateChanged(bool /*isKeyDown*/)
{
    if (!computerKeyboardEnabled)
        return false;

    const bool blocked = hasBlockingModifier(juce::ModifierKeys::currentModifiers);
    bool keyWasUsed = false;
    bool needsRepaint = false;

    // Sustain pedal via Spacebar
    const bool spaceDown = !blocked && juce::KeyPress::isKeyCurrentlyDown(juce::KeyPress::spaceKey);
    if (spaceDown != sustainKeyDown)
    {
        sustainKeyDown = spaceDown;
        if (sustainCallback)
            sustainCallback(sustainKeyDown);
        keyWasUsed = true;
        needsRepaint = true;
    }

    // Polyphonic QWERTY note keys (stores triggered MIDI note per key to prevent stuck notes on octave shift)
    for (size_t i = 0; i < kNumComputerKeys; ++i)
    {
        const auto& mapping = kComputerKeyMaps[i];
        const bool down = !blocked && juce::KeyPress::isKeyCurrentlyDown(mapping.keyCode);

        if (down)
        {
            if (activeKeyNotes[i] < 0)
            {
                const int midiNote = computerBaseNote + mapping.semitone;
                if (midiNote >= kLowestNote && midiNote <= kHighestNote)
                {
                    activeKeyNotes[i] = midiNote;
                    if (noteOnCallback)
                        noteOnCallback(midiNote, computerVelocity);
                    keyWasUsed = true;
                    needsRepaint = true;
                }
            }
        }
        else if (activeKeyNotes[i] >= 0)
        {
            const int oldNote = activeKeyNotes[i];
            activeKeyNotes[i] = -1;
            if (!isNoteHeldLocally(oldNote) && noteOffCallback)
                noteOffCallback(oldNote);
            keyWasUsed = true;
            needsRepaint = true;
        }
    }

    if (needsRepaint)
        repaint();

    return keyWasUsed;
}

void ChoirKeyboard::releaseAllComputerKeys()
{
    bool changed = false;

    for (size_t i = 0; i < kNumComputerKeys; ++i)
    {
        if (activeKeyNotes[i] >= 0)
        {
            const int oldNote = activeKeyNotes[i];
            activeKeyNotes[i] = -1;
            if (!isNoteHeldLocally(oldNote) && noteOffCallback)
                noteOffCallback(oldNote);
            changed = true;
        }
    }

    if (sustainKeyDown)
    {
        sustainKeyDown = false;
        if (sustainCallback)
            sustainCallback(false);
        changed = true;
    }

    if (changed)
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

    // Compact Standalone QWERTY status badge on far right of SATB rail
    if (computerKeyboardEnabled)
    {
        const int oct = (computerBaseNote / 12) - 1;
        const int velPct = static_cast<int>(std::lround(computerVelocity * 100.0f));
        const juce::String kbBadge = "KB C" + juce::String(oct)
                                     + " · Z/X OCT · V" + juce::String(velPct)
                                     + (sustainKeyDown ? " · SUS ON" : " · SPC SUS");
        const auto badgeRect = juce::Rectangle<float>(bounds.getWidth() - 208.0f, 2.0f, 204.0f, kRailHeight - 5.0f);
        g.setColour(sustainKeyDown ? Palette::amber.withAlpha(0.28f) : Palette::bgDeep.withAlpha(0.82f));
        g.fillRoundedRectangle(badgeRect, 3.0f);
        g.setColour(sustainKeyDown ? Palette::goldBright : Palette::borderGold.withAlpha(0.65f));
        g.drawRoundedRectangle(badgeRect, 3.0f, 0.9f);
        g.setColour(sustainKeyDown ? Palette::goldBright : Palette::ivory.withAlpha(0.86f));
        g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        g.drawText(kbBadge, badgeRect.toNearestInt(), juce::Justification::centred, false);
    }

    // 2. White Keys
    const float keyTop = kRailHeight;
    const float keyH = bounds.getHeight() - kRailHeight;
    int wIdx = 0;

    for (int n = kLowestNote; n <= kHighestNote; ++n)
    {
        if (isBlackKey(n)) continue;

        const bool active = synth.isNoteActive(n) || isNoteHeldLocally(n);
        const char* keyCap = getKeyCapLabelForNote(n);
        const auto kr = juce::Rectangle<float>(static_cast<float>(wIdx) * whiteW, keyTop, whiteW - 1.0f, keyH);

        if (active)
        {
            g.setColour(juce::Colour(0xFFFF7A00)); // solid vivid orange
            g.fillRoundedRectangle(kr, 2.5f);
            g.setColour(juce::Colour(0xFFFFE08A));
            g.drawRoundedRectangle(kr.reduced(1.2f), 2.0f, 2.0f);
        }
        else
        {
            juce::ColourGradient wGrad(juce::Colour(0xFFE7E2D7), kr.getX(), kr.getY(),
                                       juce::Colour(0xFFCFC8BA), kr.getX(), kr.getBottom(), false);
            g.setGradientFill(wGrad);
            g.fillRoundedRectangle(kr, 2.5f);
        }

        if (keyCap != nullptr && !active)
        {
            // Subtle warm gold top rim showing the active QWERTY octave span
            g.setColour(Palette::gold.withAlpha(0.55f));
            g.fillRect(kr.getX() + 1.0f, kr.getY() + 1.0f, kr.getWidth() - 2.0f, 2.5f);
        }

        g.setColour(juce::Colour(0xFF151821));
        g.drawRoundedRectangle(kr, 2.5f, 0.8f);

        // QWERTY keycap hint (positioned cleanly above C-octave labels)
        if (keyCap != nullptr)
        {
            g.setColour(active ? Palette::bgDeep : juce::Colour(0xFF3E3A33));
            g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
            g.drawText(keyCap,
                       static_cast<int>(kr.getX()), static_cast<int>(kr.getBottom() - 27.0f),
                       static_cast<int>(kr.getWidth()), 12, juce::Justification::centred);
        }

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

        const bool active = synth.isNoteActive(n) || isNoteHeldLocally(n);
        const char* keyCap = getKeyCapLabelForNote(n);
        const int leftWhite = getWhiteKeyIndex(n);
        const float bx = static_cast<float>(leftWhite) * whiteW - blackW * 0.5f;
        const auto br = juce::Rectangle<float>(bx, keyTop, blackW, blackH);

        if (active)
        {
            g.setColour(juce::Colour(0xFFFF7A00));
            g.fillRoundedRectangle(br, 2.5f);
            g.setColour(juce::Colour(0xFFFFE08A));
            g.drawRoundedRectangle(br.reduced(1.0f), 2.0f, 2.0f);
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

        if (keyCap != nullptr)
        {
            g.setColour(active ? Palette::bgDeep : Palette::goldBright.withAlpha(0.75f));
            g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
            g.drawText(keyCap,
                       static_cast<int>(br.getX()), static_cast<int>(br.getBottom() - 15.0f),
                       static_cast<int>(br.getWidth()), 12, juce::Justification::centred);
        }
    }

    // Outer metallic border around keyboard
    g.setColour(Palette::borderGold.withAlpha(0.55f));
    g.drawRect(bounds, 1.0f);
}

} // namespace choirx
