#include "FretboardView.h"
#include <cmath>

namespace guitarx
{

FretboardView::FretboardView(const GuitarTelemetry& telemetryRef)
    : telemetry(telemetryRef)
{
    frets.fill(-1);
    midis.fill(-1);
    energies.fill(0.0f);
    phases.fill(0.0f);
    gates.fill(false);
}

void FretboardView::refresh(int pickupPosIdx, int guitarBodyIdx)
{
    bool changed = (pickupPos != pickupPosIdx) || (guitarBody != guitarBodyIdx);
    pickupPos = pickupPosIdx;
    guitarBody = guitarBodyIdx;
    bool anyActive = false;
    for (int s = 0; s < 6; ++s)
    {
        const auto idx = static_cast<size_t>(s);
        const int f = telemetry.activeFret[idx].load(std::memory_order_relaxed);
        const int m = telemetry.activeMidi[idx].load(std::memory_order_relaxed);
        const float e = telemetry.stringEnergy[idx].load(std::memory_order_relaxed);
        const float p = telemetry.stringPhase[idx].load(std::memory_order_relaxed);
        const bool g = telemetry.stringGate[idx].load(std::memory_order_relaxed);
        if (f != frets[idx] || m != midis[idx] || g != gates[idx])
            changed = true;
        if (e > 1.0e-4f || g)
            anyActive = true;
        frets[idx] = f;
        midis[idx] = m;
        energies[idx] = e > 1.0e-4f ? e : 0.0f;
        phases[idx] = p;
        gates[idx] = g;
    }
    if (!changed && !anyActive && wasIdle)
        return;
    wasIdle = !anyActive;
    repaint();
}

juce::String FretboardView::midiNoteName(int midiNote)
{
    if (midiNote < 0) return {};
    static constexpr const char* kNames[12] = { "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B" };
    const int oct = (midiNote / 12) - 1;
    return juce::String(kNames[midiNote % 12]) + juce::String(oct);
}

void FretboardView::paint(juce::Graphics& g)
{
    const auto bounds = getLocalBounds().toFloat().reduced(1.0f);

    // Outer studio recessed frame
    g.setColour(juce::Colour(0xFF100D0B));
    g.fillRoundedRectangle(bounds, 7.0f);
    g.setColour(Palette::tweedBorder);
    g.drawRoundedRectangle(bounds, 7.0f, 1.2f);

    const auto inner = bounds.reduced(6.0f, 6.0f);

    // Geometry:
    // Leftmost 34px: Headstock / Open-string tuning labels (e B G D A E from top to bottom!)
    // Middle ~75%: 22-fret Rosewood Neck
    // Right ~21%: Sunburst Guitar Body with Neck / Mid / Bridge Pickup Zone + Bridge Saddle
    const float labelW = 44.0f;
    const float bodyW  = std::max(184.0f, inner.getWidth() * 0.21f);
    const float nutX   = inner.getX() + labelW;
    const float neckW  = inner.getWidth() - labelW - bodyW;
    const float neckRight = nutX + neckW;

    // Leave top 18px for crisp fret numbers & pickup labels on dark studio background
    const float topFretNumH = 18.0f;
    const float boardTop    = inner.getY() + topFretNumH;
    const float boardBottom = inner.getBottom() - 4.0f;
    const float boardH      = boardBottom - boardTop;

    // 1. Right-side Sunburst Guitar Body Cutaway & Pickup Zone (starts cleanly below top label strip!)
    const auto bodyRect = juce::Rectangle<float>(neckRight - 6.0f, boardTop - 3.0f, bodyW + 6.0f, boardH + 6.0f);
    {
        juce::Graphics::ScopedSaveState ss(g);
        juce::Path clipP;
        clipP.addRoundedRectangle(bodyRect, 6.0f);
        g.reduceClipRegion(clipP);

        // Warm 3-tone vintage sunburst radial gradient
        juce::Colour outerCol = (guitarBody == 1) ? juce::Colour(0xFF5D3A14) // Butterscotch Tele
                              : (guitarBody == 3) ? juce::Colour(0xFF3E180B) // Vintage Archtop Burst
                              : juce::Colour(0xFF280E08);                    // Classic Sunburst
        juce::Colour midCol   = (guitarBody == 1) ? juce::Colour(0xFFC4882E)
                              : (guitarBody == 2) ? juce::Colour(0xFF9F3814)
                              : juce::Colour(0xFFB3531C);
        juce::Colour coreCol  = (guitarBody == 1) ? juce::Colour(0xFFE3B152)
                              : juce::Colour(0xFFD98B32);

        juce::ColourGradient burst(coreCol, bodyRect.getCentreX() - 10.0f, bodyRect.getCentreY(),
                                   outerCol, bodyRect.getRight(), bodyRect.getBottom(), true);
        burst.addColour(0.55, midCol);
        g.setGradientFill(burst);
        g.fillRect(bodyRect);

        // Cream pickguard accent silhouette on Strat/Tele
        if (guitarBody <= 1)
        {
            g.setColour(juce::Colour(0xFFE8DEC8).withAlpha(0.14f));
            g.fillRoundedRectangle(bodyRect.reduced(8.0f, 10.0f).withTrimmedRight(26.0f), 10.0f);
        }

        // Subtle metallic bridge saddle plate on far right
        const float bridgeX = bodyRect.getRight() - 18.0f;
        g.setColour(juce::Colour(0xFF8C867B));
        g.fillRoundedRectangle(bridgeX, boardTop + 4.0f, 10.0f, boardH - 8.0f, 2.5f);
        g.setColour(juce::Colour(0xFFDFD8CC).withAlpha(0.55f));
        g.drawVerticalLine(static_cast<int>(bridgeX + 3.0f), boardTop + 6.0f, boardBottom - 6.0f);
    }
    g.setColour(Palette::tweedBorder.withAlpha(0.75f));
    g.drawRoundedRectangle(bodyRect, 6.0f, 1.0f);

    // 2. Rosewood Fretboard Wood Surface
    const auto neckRect = juce::Rectangle<float>(nutX, boardTop, neckW, boardH);
    {
        juce::ColourGradient woodGrad(Palette::rosewoodMid, neckRect.getX(), neckRect.getY(),
                                      Palette::rosewoodDark, neckRect.getX(), neckRect.getBottom(), false);
        woodGrad.addColour(0.5, juce::Colour(0xFF2D1910));
        g.setGradientFill(woodGrad);
        g.fillRoundedRectangle(neckRect, 3.0f);

        // Subtle horizontal rosewood grain lines
        g.setColour(juce::Colour(0xFF180C07).withAlpha(0.35f));
        for (int i = 1; i < 12; ++i)
        {
            const float gy = boardTop + boardH * (static_cast<float>(i) / 12.0f);
            g.drawHorizontalLine(static_cast<int>(gy), neckRect.getX() + 4.0f, neckRect.getRight() - 2.0f);
        }

        // Cream neck binding along top & bottom edges
        g.setColour(Palette::nutIvory.withAlpha(0.45f));
        g.drawHorizontalLine(static_cast<int>(boardTop), neckRect.getX(), neckRect.getRight());
        g.drawHorizontalLine(static_cast<int>(boardBottom - 1.0f), neckRect.getX(), neckRect.getRight());
    }

    // 3. Physically-proportioned 22-Fret Positions (compressed slightly for readability at high frets)
    constexpr int kNumFrets = 22;
    std::array<float, kNumFrets + 1> fretX{};
    const double maxNorm = 1.0 - std::pow(2.0, -static_cast<double>(kNumFrets) / 15.5); // gently relaxed exponent so frets 15..22 stay legible
    for (int f = 0; f <= kNumFrets; ++f)
    {
        const double frac = (1.0 - std::pow(2.0, -static_cast<double>(f) / 15.5)) / maxNorm;
        fretX[static_cast<size_t>(f)] = nutX + 5.0f + static_cast<float>(frac) * (neckW - 10.0f);
    }

    // Mother-of-pearl dot inlays (frets 3, 5, 7, 9, double-12, 15, 17, 19, 21)
    auto drawInlay = [&](int fret, bool isDouble)
    {
        const float cx = 0.5f * (fretX[static_cast<size_t>(fret - 1)] + fretX[static_cast<size_t>(fret)]);
        const float r = 4.2f;
        g.setColour(Palette::pearlInlay.withAlpha(0.72f));
        if (isDouble)
        {
            g.fillEllipse(cx - r, boardTop + boardH * 0.28f - r, r * 2.0f, r * 2.0f);
            g.fillEllipse(cx - r, boardTop + boardH * 0.72f - r, r * 2.0f, r * 2.0f);
        }
        else
        {
            g.fillEllipse(cx - r, boardTop + boardH * 0.50f - r, r * 2.0f, r * 2.0f);
        }
    };
    for (int f : { 3, 5, 7, 9, 15, 17, 19, 21 }) drawInlay(f, false);
    drawInlay(12, true);

    // Metallic fret wires + subtle fret numbers above neck
    g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
    for (int f = 1; f <= kNumFrets; ++f)
    {
        const float x = fretX[static_cast<size_t>(f)];
        g.setColour(Palette::fretWire.withAlpha(0.62f));
        g.drawVerticalLine(static_cast<int>(std::round(x)), boardTop + 1.0f, boardBottom - 1.0f);
        g.setColour(juce::Colours::black.withAlpha(0.45f));
        g.drawVerticalLine(static_cast<int>(std::round(x)) + 1, boardTop + 1.0f, boardBottom - 1.0f);

        if (f == 3 || f == 5 || f == 7 || f == 9 || f == 12 || f == 15 || f == 17 || f == 19 || f == 21)
        {
            const float cx = 0.5f * (fretX[static_cast<size_t>(f - 1)] + x);
            g.setColour(Palette::subtleLabel);
            g.drawFittedText(juce::String(f),
                             juce::Rectangle<int>(static_cast<int>(cx) - 10, static_cast<int>(inner.getY()), 20, 14),
                             juce::Justification::centred, 1);
        }
    }

    // Ivory Nut
    g.setColour(Palette::nutIvory);
    g.fillRoundedRectangle(nutX, boardTop, 5.5f, boardH, 1.5f);

    // 4. Physical Pickup Coils on Sunburst Body (Neck, Mid, Bridge) with Active Selection Glow!
    const bool neckOn   = (pickupPos == 0 || pickupPos == 1);
    const bool midOn    = (pickupPos == 1 || pickupPos == 2 || pickupPos == 3);
    const bool bridgeOn = (pickupPos == 3 || pickupPos == 4);
    const bool isHumbucker = (guitarBody == 2 || guitarBody == 3);

    const float pickupZoneLeft  = neckRight + 14.0f;
    const float pickupZoneWidth = bodyRect.getRight() - 28.0f - pickupZoneLeft;

    auto drawPickup = [&](float normX, bool active, const char* lbl, bool slanted)
    {
        const float px = pickupZoneLeft + normX * pickupZoneWidth;
        const float pw = isHumbucker ? 22.0f : 14.0f;
        const float ph = boardH - 10.0f;
        const auto pr = juce::Rectangle<float>(px - pw * 0.5f, boardTop + 5.0f, pw, ph);

        {
            juce::Graphics::ScopedSaveState ss(g);
            if (slanted)
                g.addTransform(juce::AffineTransform::rotation(-0.12f, pr.getCentreX(), pr.getCentreY()));

            if (active)
            {
                g.setColour(Palette::sunburstAmber.withAlpha(0.28f));
                g.fillRoundedRectangle(pr.expanded(4.0f), 6.0f);
            }

            // Bobbin / Chrome cover
            g.setColour(isHumbucker ? juce::Colour(0xFF3E3832) : juce::Colour(0xFF191512));
            g.fillRoundedRectangle(pr, 4.0f);
            g.setColour(active ? Palette::sunburstAmber : juce::Colour(0xFF7B6F5F));
            g.drawRoundedRectangle(pr, 4.0f, active ? 1.7f : 1.0f);

            // 6 magnetic pole pieces
            for (int s = 0; s < 6; ++s)
            {
                const float sy = boardTop + boardH * (0.09f + 0.82f * (static_cast<float>(s) / 5.0f));
                g.setColour(active ? Palette::brushedGold : juce::Colour(0xFFA69F95));
                if (isHumbucker)
                {
                    g.fillEllipse(pr.getCentreX() - 5.5f, sy - 2.0f, 4.0f, 4.0f);
                    g.fillEllipse(pr.getCentreX() + 1.5f, sy - 2.0f, 4.0f, 4.0f);
                }
                else
                {
                    g.fillEllipse(pr.getCentreX() - 2.2f, sy - 2.2f, 4.4f, 4.4f);
                }
            }
        }

        // Crisp horizontal pickup label on dark header strip above body (never tilted or low-contrast!)
        g.setColour(active ? Palette::sunburstAmber : Palette::mutedCream.withAlpha(0.78f));
        g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
        g.drawFittedText(lbl,
                         juce::Rectangle<int>(static_cast<int>(px) - 20, static_cast<int>(inner.getY()), 40, 14),
                         juce::Justification::centred, 1);
    };

    drawPickup(0.14f, neckOn,   "NECK",   false);
    drawPickup(0.50f, midOn,    "MID",    false);
    drawPickup(0.86f, bridgeOn, "BRIDGE", guitarBody <= 1);

    // 5. Draw 6 Vibrating Guitar Strings (Top = High e4 string idx 5, Bottom = Low E2 string idx 0!)
    static constexpr const char* kStringLabels[6] = { "E2", "A2", "D3", "G3", "B3", "E4" };
    const float bridgeAnchorX = bodyRect.getRight() - 14.0f;

    for (int s = 0; s < 6; ++s)
    {
        // Visual row 0 at top is string 5 (high E4), row 5 at bottom is string 0 (low E2)
        const int visualRow = 5 - s;
        const float sy = boardTop + boardH * (0.09f + 0.82f * (static_cast<float>(visualRow) / 5.0f));
        const float gaugeThick = 1.15f + 0.36f * static_cast<float>(5 - s); // Wound low E thicker than high e

        const int fret = frets[static_cast<size_t>(s)];
        const int midi = midis[static_cast<size_t>(s)];
        const float energy = clampf(energies[static_cast<size_t>(s)] * 2.2f, 0.0f, 1.0f);
        const float phase = phases[static_cast<size_t>(s)];
        const bool isActive = (fret >= 0 && energy > 0.015f);

        // Left-side string tuning indicator (spaced cleanly left of nut with zero pill overlap)
        g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
        g.setColour(isActive ? Palette::sunburstAmber : Palette::mutedCream.withAlpha(0.75f));
        g.drawFittedText(kStringLabels[s],
                         juce::Rectangle<int>(static_cast<int>(inner.getX()) + 2, static_cast<int>(sy) - 7, 22, 14),
                         juce::Justification::centredRight, 1);

        // Determine vibrating span: from fretted X (or nut if open) to bridge saddle
        float fretAnchorX = nutX + 3.0f;
        if (fret > 0)
        {
            const int clampedFret = std::min(fret, kNumFrets);
            fretAnchorX = fretX[static_cast<size_t>(clampedFret)];
        }

        // Unvibrating string segment behind the fretted finger (nut -> fretAnchorX)
        const juce::Colour baseStringCol = (s <= 2) ? juce::Colour(0xFFCBB894) : juce::Colour(0xFFDAD5CC);
        if (fret > 0)
        {
            g.setColour(baseStringCol.withAlpha(0.50f));
            g.drawLine(nutX, sy, fretAnchorX, sy, gaugeThick);
        }

        // Vibrating string segment (fretAnchorX -> bridgeAnchorX)
        if (isActive)
        {
            const float maxAmp = std::min(7.5f, (1.4f + 5.8f * energy));
            juce::Path vibPath;
            constexpr int kSegs = 40;
            const float span = bridgeAnchorX - fretAnchorX;
            for (int k = 0; k <= kSegs; ++k)
            {
                const float u = static_cast<float>(k) / static_cast<float>(kSegs);
                const float x = fretAnchorX + u * span;
                const float env = std::sin(static_cast<float>(kPi) * u); // pinned at fret & bridge!
                const float dy = env * maxAmp * std::sin(phase + u * 6.28318f);
                if (k == 0) vibPath.startNewSubPath(x, sy + dy);
                else vibPath.lineTo(x, sy + dy);
            }

            // Soft golden motion-blur envelope + crisp core string
            g.setColour(Palette::sunburstAmber.withAlpha(0.32f * energy));
            g.strokePath(vibPath, juce::PathStrokeType(gaugeThick + 4.5f));
            g.setColour(Palette::creamText);
            g.strokePath(vibPath, juce::PathStrokeType(gaugeThick + 0.4f));
        }
        else
        {
            g.setColour(baseStringCol.withAlpha(0.68f));
            g.drawLine(nutX, sy, bridgeAnchorX, sy, gaugeThick);
        }

        // Currently held (gated) note: vivid, unmistakable marker + lit string
        const bool isHeld = gates[static_cast<size_t>(s)] && fret >= 0 && midi >= 0;
        if (isHeld)
        {
            float cx = nutX + 16.0f;
            if (fret > 0)
            {
                const int cf = std::min(fret, kNumFrets);
                cx = 0.5f * (fretX[static_cast<size_t>(cf - 1)] + fretX[static_cast<size_t>(cf)]);
            }
            const juce::Colour hot(0xFFFF7A00);
            g.setColour(hot.withAlpha(0.45f));
            g.drawLine(fretAnchorX, sy, bridgeAnchorX, sy, gaugeThick + 6.0f);
            g.setColour(juce::Colour(0xFFFFD36B));
            g.drawLine(fretAnchorX, sy, bridgeAnchorX, sy, gaugeThick + 1.0f);

            const auto pillR = juce::Rectangle<float>(cx - 18.0f, sy - 11.0f, 36.0f, 22.0f);
            g.setColour(hot.withAlpha(0.45f));
            g.fillRoundedRectangle(pillR.expanded(5.0f), 14.0f);
            g.setColour(hot);
            g.fillRoundedRectangle(pillR, 11.0f);
            g.setColour(juce::Colours::white);
            g.drawRoundedRectangle(pillR, 11.0f, 2.0f);
            g.setColour(juce::Colour(0xFF140F0B));
            g.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
            g.drawFittedText(midiNoteName(midi), pillR.toNearestInt(), juce::Justification::centred, 1);
        }
        // Glowing Fretted Note Pill Badge (released, decaying)
        else if (isActive && midi >= 0)
        {
            // Open strings sit cleanly just right of the ivory nut so left tuning labels are never obscured
            float pillCx = nutX + 16.0f;
            if (fret > 0)
            {
                const int cf = std::min(fret, kNumFrets);
                pillCx = 0.5f * (fretX[static_cast<size_t>(cf - 1)] + fretX[static_cast<size_t>(cf)]);
            }

            const float pillW = 28.0f;
            const float pillH = 16.0f;
            const auto pillR = juce::Rectangle<float>(pillCx - pillW * 0.5f, sy - pillH * 0.5f, pillW, pillH);

            // Halo
            g.setColour(Palette::sunburstAmber.withAlpha(0.35f));
            g.fillRoundedRectangle(pillR.expanded(3.0f), 8.0f);

            // Pill fill
            g.setColour(gates[static_cast<size_t>(s)] ? Palette::sunburstAmber : Palette::brushedGold.withAlpha(0.85f));
            g.fillRoundedRectangle(pillR, 7.5f);
            g.setColour(Palette::creamText);
            g.drawRoundedRectangle(pillR, 7.5f, 1.0f);

            g.setColour(juce::Colour(0xFF140F0B));
            g.setFont(juce::Font(juce::FontOptions(9.5f, juce::Font::bold)));
            g.drawFittedText(midiNoteName(midi), pillR.toNearestInt(), juce::Justification::centred, 1);
        }
    }
}

} // namespace guitarx
