#include "DreadKeyboard.h"

namespace dreadx::ui {

DreadKeyboard::DreadKeyboard(const dreadx::DreadEngine& engineRef,
                             std::function<void(int, float)> onNoteOn,
                             std::function<void(int)> onNoteOff)
    : engine(engineRef),
      noteOnCallback(std::move(onNoteOn)),
      noteOffCallback(std::move(onNoteOff)) {
    setMouseCursor(juce::MouseCursor::PointingHandCursor);
}

bool DreadKeyboard::isBlackKey(int midiNote) noexcept {
    const int pc = midiNote % 12;
    return pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10;
}

void DreadKeyboard::resized() {
    rebuildKeyGeometry();
}

void DreadKeyboard::rebuildKeyGeometry() {
    whiteKeys.clear();
    blackKeys.clear();

    const auto area = getLocalBounds().toFloat().reduced(2.0f);
    if (area.getWidth() <= 10.0f || area.getHeight() <= 10.0f) return;

    int whiteCount = 0;
    for (int n = kStartNote; n <= kEndNote; ++n) {
        if (!isBlackKey(n)) ++whiteCount;
    }

    const float wKeyW = area.getWidth() / static_cast<float>(whiteCount);
    const float wKeyH = area.getHeight();
    const float bKeyW = wKeyW * 0.62f;
    const float bKeyH = wKeyH * 0.61f;

    int whiteIdx = 0;
    for (int n = kStartNote; n <= kEndNote; ++n) {
        if (!isBlackKey(n)) {
            const float x = area.getX() + static_cast<float>(whiteIdx) * wKeyW;
            whiteKeys.push_back({ n, false, juce::Rectangle<float>(x, area.getY(), wKeyW, wKeyH) });
            ++whiteIdx;
        } else {
            // Centered on the seam between the previous white key and the next white key
            const float seamX = area.getX() + static_cast<float>(whiteIdx) * wKeyW;
            blackKeys.push_back({ n, true, juce::Rectangle<float>(seamX - bKeyW * 0.5f, area.getY(), bKeyW, bKeyH) });
        }
    }
}

int DreadKeyboard::hitTestKey(juce::Point<float> pos) const noexcept {
    // Check black keys first since they overlap white keys
    for (const auto& k : blackKeys) {
        if (k.rect.contains(pos)) return k.midiNote;
    }
    for (const auto& k : whiteKeys) {
        if (k.rect.contains(pos)) return k.midiNote;
    }
    return -1;
}

void DreadKeyboard::mouseDown(const juce::MouseEvent& e) {
    const int note = hitTestKey(e.position);
    if (note >= 0) {
        mouseHeldNote = note;
        const float relY = juce::jlimit(0.25f, 1.0f, e.position.y / std::max(1.0f, static_cast<float>(getHeight())));
        if (noteOnCallback) noteOnCallback(note, relY);
        repaint();
    }
}

void DreadKeyboard::mouseDrag(const juce::MouseEvent& e) {
    const int note = hitTestKey(e.position);
    if (note != mouseHeldNote) {
        if (mouseHeldNote >= 0 && noteOffCallback) {
            noteOffCallback(mouseHeldNote);
        }
        mouseHeldNote = note;
        if (mouseHeldNote >= 0 && noteOnCallback) {
            const float relY = juce::jlimit(0.25f, 1.0f, e.position.y / std::max(1.0f, static_cast<float>(getHeight())));
            noteOnCallback(mouseHeldNote, relY);
        }
        repaint();
    }
}

void DreadKeyboard::mouseUp(const juce::MouseEvent&) {
    if (mouseHeldNote >= 0) {
        if (noteOffCallback) noteOffCallback(mouseHeldNote);
        mouseHeldNote = -1;
        repaint();
    }
}

void DreadKeyboard::paint(juce::Graphics& g) {
    g.fillAll(DreadPalette::orbVoid);

    // Draw dark smoked-obsidian white keys
    for (const auto& k : whiteKeys) {
        const bool active = (k.midiNote == mouseHeldNote) || engine.isNoteActive(k.midiNote);
        const auto r = k.rect.reduced(0.6f, 0.5f);

        if (active) {
            juce::ColourGradient glowGrad(DreadPalette::bloodCrimson.brighter(0.15f), r.getX(), r.getY(),
                                          DreadPalette::darkCrimsonBg, r.getX(), r.getBottom(), false);
            g.setGradientFill(glowGrad);
            g.fillRoundedRectangle(r, 2.5f);

            // Vivid crimson edge bloom
            g.setColour(DreadPalette::emberCrimson);
            g.drawRoundedRectangle(r.reduced(0.5f), 2.5f, 1.5f);
        } else {
            juce::ColourGradient keyGrad(juce::Colour(0xFF232733), r.getX(), r.getY(),
                                         juce::Colour(0xFF171A22), r.getX(), r.getBottom(), false);
            g.setGradientFill(keyGrad);
            g.fillRoundedRectangle(r, 2.5f);

            g.setColour(DreadPalette::hairline);
            g.drawRoundedRectangle(r, 2.5f, 0.9f);
        }

        // Crisp octave labels on C keys (C1..C6)
        if (k.midiNote % 12 == 0) {
            const int octave = (k.midiNote / 12) - 1;
            g.setFont(juce::FontOptions(9.0f).withStyle("Bold"));
            g.setColour(active ? DreadPalette::paleSilver : DreadPalette::ghostSilver);
            g.drawText("C" + juce::String(octave),
                       r.withTop(r.getBottom() - 17.0f),
                       juce::Justification::centred, false);
        }
    }

    // Draw raised obsidian-black sharp/flat keys
    for (const auto& k : blackKeys) {
        const bool active = (k.midiNote == mouseHeldNote) || engine.isNoteActive(k.midiNote);
        const auto r = k.rect.reduced(0.5f, 0.0f);

        if (active) {
            juce::ColourGradient bGlow(DreadPalette::emberCrimson, r.getX(), r.getY(),
                                       DreadPalette::bloodCrimson.darker(0.3f), r.getX(), r.getBottom(), false);
            g.setGradientFill(bGlow);
            g.fillRoundedRectangle(r, 2.0f);
            g.setColour(DreadPalette::paleSilver.withAlpha(0.75f));
            g.drawRoundedRectangle(r, 2.0f, 1.1f);
        } else {
            juce::ColourGradient bGrad(juce::Colour(0xFF101218), r.getX(), r.getY(),
                                       juce::Colour(0xFF07080B), r.getX(), r.getBottom(), false);
            g.setGradientFill(bGrad);
            g.fillRoundedRectangle(r, 2.0f);
            g.setColour(juce::Colour(0xFF2B303D));
            g.drawRoundedRectangle(r, 2.0f, 0.8f);
        }
    }
}

} // namespace dreadx::ui
