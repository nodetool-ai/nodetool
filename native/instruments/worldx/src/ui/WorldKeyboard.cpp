#include "WorldKeyboard.h"
#include <cstdint>

namespace worldx::ui
{

WorldKeyboard::WorldKeyboard()
{
    activeKeyNotes.fill(-1);
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
    setWantsKeyboardFocus(false);
}

WorldKeyboard::~WorldKeyboard()
{
    try
    {
        releaseAllComputerKeys();
    }
    catch (...) // a throwing note-off callback must not escape the destructor
    {
        jassertfalse;
    }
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

void WorldKeyboard::setShowKeyHints(bool shouldShow)
{
    if (showKeyHints != shouldShow)
    {
        showKeyHints = shouldShow;
        repaint();
    }
}

void WorldKeyboard::setComputerBaseOctave(int octave)
{
    const int clamped = std::clamp(octave, kMinBaseOctave, kMaxBaseOctave);
    if (computerBaseOctave != clamped)
    {
        computerBaseOctave = clamped;
        repaint();
    }
}

bool WorldKeyboard::hasHeldComputerKeys() const noexcept
{
    for (int note : activeKeyNotes)
    {
        if (note >= 0)
            return true;
    }
    return false;
}

void WorldKeyboard::releaseAllComputerKeys()
{
    bool changed = false;
    for (size_t i = 0; i < activeKeyNotes.size(); ++i)
    {
        const int note = activeKeyNotes[i];
        if (note >= 0)
        {
            activeKeyNotes[i] = -1;
            if (computerHeldNotes[static_cast<size_t>(note)])
            {
                computerHeldNotes[static_cast<size_t>(note)] = false;
                if (mouseNote != note && onNoteOff)
                    onNoteOff(note);
            }
            changed = true;
        }
    }

    if (changed)
        repaint();
}

const char* WorldKeyboard::keyHintForNote(int midiNote) const noexcept
{
    const int baseMidiNote = (computerBaseOctave + 1) * 12;
    const int offset = midiNote - baseMidiNote;
    if (offset < 0 || offset >= static_cast<int>(kKeyMap.size()))
        return nullptr;

    return kKeyMap[static_cast<size_t>(offset)].label;
}

bool WorldKeyboard::handleKeyPress(const juce::KeyPress& key)
{
    const auto mods = key.getModifiers();
    if (mods.isCommandDown() || mods.isCtrlDown() || mods.isAltDown())
        return false;

    const auto upperCode = static_cast<int>(static_cast<std::uint32_t>(juce::CharacterFunctions::toUpperCase(static_cast<juce::juce_wchar>(key.getKeyCode()))));
    const auto upperText = static_cast<int>(static_cast<std::uint32_t>(juce::CharacterFunctions::toUpperCase(key.getTextCharacter())));

    if (upperCode == 'Z')
    {
        setComputerBaseOctave(computerBaseOctave - 1);
        return true;
    }
    if (upperCode == 'X')
    {
        setComputerBaseOctave(computerBaseOctave + 1);
        return true;
    }
    if (upperCode == 'C')
    {
        computerVelocity = std::clamp(computerVelocity - 0.15f, 0.25f, 1.0f);
        return true;
    }
    if (upperCode == 'V')
    {
        computerVelocity = std::clamp(computerVelocity + 0.15f, 0.25f, 1.0f);
        return true;
    }

    for (const auto& mapping : kKeyMap)
    {
        if (upperCode == mapping.keyCode || upperText == mapping.keyCode)
        {
            // Ensure note-on state is synced and swallow OS key repeats / macOS beep
            handleKeyStateChanged();
            return true;
        }
    }

    return false;
}

bool WorldKeyboard::handleKeyStateChanged()
{
    const auto mods = juce::ModifierKeys::currentModifiers;
    const bool allowNotes = !mods.isCommandDown() && !mods.isCtrlDown() && !mods.isAltDown();
    const int baseMidiNote = (computerBaseOctave + 1) * 12;

    bool used = false;
    bool changed = false;

    for (size_t i = 0; i < kKeyMap.size(); ++i)
    {
        const bool isDown = allowNotes && juce::KeyPress::isKeyCurrentlyDown(kKeyMap[i].keyCode);
        const int heldNote = activeKeyNotes[i];

        if (isDown)
        {
            if (heldNote < 0)
            {
                const int note = baseMidiNote + kKeyMap[i].semitoneOffset;
                if (note >= 0 && note <= 127)
                {
                    activeKeyNotes[i] = note;
                    const bool alreadyHeld = computerHeldNotes[static_cast<size_t>(note)] || (mouseNote == note);
                    computerHeldNotes[static_cast<size_t>(note)] = true;
                    if (!alreadyHeld && onNoteOn)
                        onNoteOn(note, computerVelocity);
                    used = true;
                    changed = true;
                }
            }
        }
        else if (heldNote >= 0)
        {
            activeKeyNotes[i] = -1;

            bool stillHeldByOtherKey = false;
            for (int otherNote : activeKeyNotes)
            {
                if (otherNote == heldNote)
                {
                    stillHeldByOtherKey = true;
                    break;
                }
            }

            if (!stillHeldByOtherKey)
            {
                computerHeldNotes[static_cast<size_t>(heldNote)] = false;
                if (mouseNote != heldNote && onNoteOff)
                    onNoteOff(heldNote);
            }
            used = true;
            changed = true;
        }
    }

    if (changed)
        repaint();

    return used;
}

bool WorldKeyboard::keyPressed(const juce::KeyPress& key)
{
    return handleKeyPress(key);
}

bool WorldKeyboard::keyStateChanged(bool /*isKeyDown*/)
{
    return handleKeyStateChanged();
}

bool WorldKeyboard::keyPressed(const juce::KeyPress& key, juce::Component* /*originatingComponent*/)
{
    return handleKeyPress(key);
}

bool WorldKeyboard::keyStateChanged(bool /*isKeyDown*/, juce::Component* /*originatingComponent*/)
{
    return handleKeyStateChanged();
}

void WorldKeyboard::focusLost(FocusChangeType /*cause*/)
{
    releaseAllComputerKeys();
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
    if (auto* parent = getParentComponent())
        if (parent->getWantsKeyboardFocus())
            parent->grabKeyboardFocus();

    const int note = noteAtPosition(e.position);
    if (note >= 0)
    {
        mouseNote = note;
        const float vel = std::clamp(0.45f + 0.55f * (e.position.y / std::max(1.0f, static_cast<float>(getHeight()))), 0.2f, 1.0f);
        if (!computerHeldNotes[static_cast<size_t>(note)] && onNoteOn)
            onNoteOn(note, vel);
        repaint();
    }
}

void WorldKeyboard::mouseDrag(const juce::MouseEvent& e)
{
    const int note = noteAtPosition(e.position);
    if (note != mouseNote)
    {
        if (mouseNote >= 0 && !computerHeldNotes[static_cast<size_t>(mouseNote)] && onNoteOff)
            onNoteOff(mouseNote);
        mouseNote = note;
        if (mouseNote >= 0 && !computerHeldNotes[static_cast<size_t>(mouseNote)] && onNoteOn)
            onNoteOn(mouseNote, 0.80f);
        repaint();
    }
}

void WorldKeyboard::mouseUp(const juce::MouseEvent&)
{
    if (mouseNote >= 0)
    {
        if (!computerHeldNotes[static_cast<size_t>(mouseNote)] && onNoteOff)
            onNoteOff(mouseNote);
        mouseNote = -1;
        repaint();
    }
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
        const bool isHeld = heldNotes[static_cast<size_t>(n)]
                         || (mouseNote == n)
                         || computerHeldNotes[static_cast<size_t>(n)];
        const bool inScale = dsp::isNoteInScale(n, activeScale, activeRoot);
        const bool isMicro = dsp::isNoteMicrotonal(n, activeScale, activeRoot);
        const bool isRoot = ((n % 12) == activeRoot);

        if (isHeld)
        {
            g.setColour(juce::Colour(0xffff7a00)); // vivid solid orange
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
        if (isHeld)
        {
            g.setColour(juce::Colour(0xffffe08a));
            g.drawRoundedRectangle(r.reduced(1.2f), 2.5f, 2.0f);
        }

        // Subtle QWERTY keycap hint on active octave keys (clear of black keys & bottom scale markers)
        if (showKeyHints)
        {
            if (const char* hint = keyHintForNote(n))
            {
                g.setColour(isHeld ? palette::ebonyDeep : palette::ebonyBg.withAlpha(0.48f));
                g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
                g.drawFittedText(hint,
                                 juce::Rectangle<int>(static_cast<int>(r.getX()),
                                                      static_cast<int>(r.getY() + r.getHeight() * 0.64f),
                                                      static_cast<int>(r.getWidth()), 14),
                                 juce::Justification::centred, 1);
            }
        }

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
        const bool isHeld = heldNotes[static_cast<size_t>(n)]
                         || (mouseNote == n)
                         || computerHeldNotes[static_cast<size_t>(n)];
        const bool inScale = dsp::isNoteInScale(n, activeScale, activeRoot);
        const bool isMicro = dsp::isNoteMicrotonal(n, activeScale, activeRoot);
        const bool isRoot = ((n % 12) == activeRoot);

        if (isHeld)
        {
            g.setColour(juce::Colour(0xffff7a00)); // vivid solid orange
        }
        else
        {
            juce::ColourGradient grad(juce::Colour(0xff2c231d), r.getX(), r.getY(),
                                      juce::Colour(0xff14100d), r.getX(), r.getBottom(), false);
            g.setGradientFill(grad);
        }
        g.fillRoundedRectangle(r, 2.5f);

        if (isHeld)
        {
            g.setColour(juce::Colour(0xffffe08a));
            g.drawRoundedRectangle(r.reduced(1.0f), 2.0f, 2.0f);
        }
        else
        {
            g.setColour(palette::bronzeBorder.withAlpha(0.65f));
            g.drawRoundedRectangle(r, 2.5f, 0.9f);
        }

        if (showKeyHints)
        {
            if (const char* hint = keyHintForNote(n))
            {
                g.setColour(isHeld ? palette::ebonyDeep : palette::sandMuted.withAlpha(0.75f));
                g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
                g.drawFittedText(hint,
                                 juce::Rectangle<int>(static_cast<int>(r.getX()),
                                                      static_cast<int>(r.getBottom() - 28.0f),
                                                      static_cast<int>(r.getWidth()), 13),
                                 juce::Justification::centred, 1);
            }
        }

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
