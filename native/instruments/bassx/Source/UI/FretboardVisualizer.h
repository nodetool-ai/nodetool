#pragma once

#include "../PluginProcessor.h"
#include "BassLookAndFeel.h"

#include <array>
#include <cmath>

namespace bassx::ui {

// Live Interactive 5-String Bass Fretboard Visualizer (B0, E1, A1, D2, G2).
// - Draws realistic rosewood neck, frets 0..15, pearl inlays, bridge & dual pickups
// - Animates standing-wave string vibration in real time from DSP telemetry
// - Click any fret on any string to audition/pluck that exact bass note!
class FretboardVisualizer : public juce::Component
{
public:
    static constexpr int kNumStrings = 5;
    static constexpr int kNumFrets = 15;
    // Open MIDI notes from bottom (low B0) to top (high G2) — displayed G at top, B at bottom like tab/player view!
    static constexpr std::array<int, kNumStrings> kOpenNotes = { 23, 28, 33, 38, 43 };

    explicit FretboardVisualizer(BassXAudioProcessor& proc)
        : processor(proc)
    {
        setMouseCursor(juce::MouseCursor::PointingHandCursor);
    }

    void updateFromTelemetry(const BassXAudioProcessor::TelemetrySnapshot& snap, float pluckPos, float pickupBlend)
    {
        bool changed = std::abs(currentPluckPos - pluckPos) > 1.0e-4f
            || std::abs(currentPickupBlend - pickupBlend) > 1.0e-4f
            || telemetry.stringFret != snap.stringFret
            || telemetry.stringHeld != snap.stringHeld;
        bool active = false;
        for (int s = 0; s < kNumStrings; ++s)
        {
            if (snap.stringAmp[static_cast<size_t>(s)] > 1.0e-4f || snap.stringHeld[static_cast<size_t>(s)])
            {
                active = true;
                break;
            }
        }
        telemetry = snap;
        currentPluckPos = pluckPos;
        currentPickupBlend = pickupBlend;
        if (!changed && !active && wasIdle)
            return;
        wasIdle = !active;
        if (active)
        {
            animPhase += 0.58f;
            if (animPhase > 62.8318f) animPhase -= 62.8318f;
        }
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        const auto bounds = getLocalBounds().toFloat().reduced(1.0f);

        // Outer bezel
        g.setColour(juce::Colour(0xff14171c));
        g.fillRoundedRectangle(bounds, 8.0f);

        const float leftPad = 36.0f;
        const float rightBodyWidth = 115.0f;
        const auto neckRect = bounds.withTrimmedLeft(leftPad).withTrimmedRight(rightBodyWidth)
                                    .withTrimmedTop(8.0f).withTrimmedBottom(18.0f);
        const auto bodyRect = bounds.withLeft(neckRect.getRight() - 4.0f).reduced(2.0f, 4.0f);

        // Glossy dark sunburst bass body edge on right side (pickups + bridge area)
        juce::ColourGradient bodyGrad(juce::Colour(0xff2c1a10), bodyRect.getX(), bodyRect.getCentreY(),
                                      juce::Colour(0xff100b09), bodyRect.getRight(), bodyRect.getCentreY(), false);
        g.setGradientFill(bodyGrad);
        g.fillRoundedRectangle(bodyRect, 6.0f);

        // Rosewood fretboard with rich organic gradient
        juce::ColourGradient woodGrad(juce::Colour(0xff382219), neckRect.getX(), neckRect.getY(),
                                      juce::Colour(0xff21130e), neckRect.getX(), neckRect.getBottom(), false);
        g.setGradientFill(woodGrad);
        g.fillRoundedRectangle(neckRect, 3.0f);

        // Compute realistic logarithmic fret X positions
        std::array<float, kNumFrets + 1> fretX {};
        const float neckW = neckRect.getWidth();
        const double maxRatio = 1.0 - std::pow(2.0, -static_cast<double>(kNumFrets) / 12.0);
        for (int f = 0; f <= kNumFrets; ++f)
        {
            const double r = (1.0 - std::pow(2.0, -static_cast<double>(f) / 12.0)) / maxRatio;
            fretX[static_cast<size_t>(f)] = neckRect.getX() + static_cast<float>(r) * neckW;
        }

        // Nut (ivory bone bar at fret 0)
        g.setColour(juce::Colour(0xffe6dfd1));
        g.fillRect(neckRect.getX() - 3.0f, neckRect.getY(), 5.0f, neckRect.getHeight());

        // Pearloid position dot inlays (frets 3, 5, 7, 9, 12 double, 15)
        const std::array<int, 6> inlayFrets = { 3, 5, 7, 9, 12, 15 };
        for (int f : inlayFrets)
        {
            const float cx = 0.5f * (fretX[static_cast<size_t>(f - 1)] + fretX[static_cast<size_t>(f)]);
            g.setColour(juce::Colour(0xffdfd9cc).withAlpha(0.55f));
            if (f == 12)
            {
                g.fillEllipse(cx - 4.0f, neckRect.getY() + neckRect.getHeight() * 0.28f - 4.0f, 8.0f, 8.0f);
                g.fillEllipse(cx - 4.0f, neckRect.getY() + neckRect.getHeight() * 0.72f - 4.0f, 8.0f, 8.0f);
            }
            else
            {
                g.fillEllipse(cx - 4.0f, neckRect.getCentreY() - 4.0f, 8.0f, 8.0f);
            }
        }

        // Nickel-silver fretwires
        for (int f = 1; f <= kNumFrets; ++f)
        {
            const float fx = fretX[static_cast<size_t>(f)];
            g.setColour(juce::Colour(0xffb8bcc4).withAlpha(0.75f));
            g.drawLine(fx, neckRect.getY(), fx, neckRect.getBottom(), 1.6f);
        }

        // Draw Neck & Bridge magnetic pickups on the body section
        const float bridgeX = bodyRect.getRight() - 16.0f;
        const float neckPupX = bodyRect.getX() + bodyRect.getWidth() * 0.30f;
        const float bridgePupX = bodyRect.getX() + bodyRect.getWidth() * 0.66f;

        auto drawPickup = [&](float px, float activeWeight)
        {
            const juce::Rectangle<float> pup(px - 8.0f, neckRect.getY() + 4.0f, 16.0f, neckRect.getHeight() - 8.0f);
            g.setColour(juce::Colour(0xff121316));
            g.fillRoundedRectangle(pup, 3.0f);
            g.setColour(Palette::amber.withAlpha(0.18f + 0.65f * activeWeight));
            g.drawRoundedRectangle(pup, 3.0f, 1.2f);
            for (int s = 0; s < kNumStrings; ++s)
            {
                const float sy = getStringY(s, neckRect);
                g.setColour(juce::Colour(0xffcfd4dc));
                g.fillEllipse(px - 2.6f, sy - 2.6f, 5.2f, 5.2f);
            }
        };

        drawPickup(neckPupX, 1.0f - currentPickupBlend);
        drawPickup(bridgePupX, currentPickupBlend);

        // Pluck position vertical marker line
        const float pluckX = bridgeX - ((currentPluckPos - 0.08f) / 0.37f) * (bridgeX - bodyRect.getX() - 6.0f);
        g.setColour(Palette::teal.withAlpha(0.48f));
        g.drawLine(pluckX, neckRect.getY() + 2.0f, pluckX, neckRect.getBottom() - 2.0f, 1.5f);

        // Heavy chrome bass bridge
        g.setColour(juce::Colour(0xff7d8590));
        g.fillRoundedRectangle(bridgeX - 4.0f, neckRect.getY() + 2.0f, 10.0f, neckRect.getHeight() - 4.0f, 2.0f);

        // String names on left side (G, D, A, E, B from top to bottom)
        const std::array<const char*, kNumStrings> names = { "B", "E", "A", "D", "G" };
        g.setFont(juce::FontOptions(11.0f, juce::Font::bold));

        // Draw all 5 wound strings with real-time vibrating standing wave!
        for (int s = 0; s < kNumStrings; ++s)
        {
            const float sy = getStringY(s, neckRect);
            const float amp = telemetry.stringAmp[static_cast<size_t>(s)];
            const int fret = telemetry.stringFret[static_cast<size_t>(s)];
            const bool held = telemetry.stringHeld[static_cast<size_t>(s)];

            // Gauge thickness: low B0 (s=0) thickest -> high G2 (s=4) thinnest
            const float thickness = 3.4f - 0.48f * static_cast<float>(s);

            // String name badge
            g.setColour(amp > 0.03f ? Palette::amberGlow : Palette::textSecondary);
            g.drawText(names[static_cast<size_t>(s)],
                       juce::Rectangle<float>(bounds.getX() + 4.0f, sy - 9.0f, 24.0f, 18.0f),
                       juce::Justification::centred, false);

            // Determine where the vibrating speaking section begins
            const int clampedFret = std::max(0, std::min(kNumFrets, fret));
            const float speakStartX = (fret > 0) ? fretX[static_cast<size_t>(clampedFret)] : neckRect.getX();

            // Draw un-vibrating portion behind active fret
            if (fret > 0)
            {
                g.setColour(juce::Colour(0xff8e8a82).withAlpha(0.55f));
                g.drawLine(neckRect.getX(), sy, speakStartX, sy, thickness);
            }

            // Draw vibrating portion from speakStartX to bridgeX
            const float vibMaxPx = std::min(7.5f, amp * 8.5f);
            if (vibMaxPx > 0.25f)
            {
                juce::Path wave;
                const int segs = 36;
                const float span = bridgeX - speakStartX;
                const float osc = std::sin(animPhase * (1.0f + 0.35f * static_cast<float>(s)));
                for (int i = 0; i <= segs; ++i)
                {
                    const float u = static_cast<float>(i) / static_cast<float>(segs);
                    const float px = speakStartX + u * span;
                    const float standing = std::sin(3.14159265f * u) * vibMaxPx * osc;
                    const float py = sy + standing;
                    if (i == 0) wave.startNewSubPath(px, py);
                    else wave.lineTo(px, py);
                }

                // Warm amber glow halo on active vibrating string
                g.setColour(Palette::amber.withAlpha(std::min(0.55f, amp * 0.7f)));
                g.strokePath(wave, juce::PathStrokeType(thickness + 4.0f));

                g.setColour(juce::Colour(0xfff1ece1));
                g.strokePath(wave, juce::PathStrokeType(thickness));
            }
            else
            {
                g.setColour(juce::Colour(0xffcbc5b9).withAlpha(0.88f));
                g.drawLine(speakStartX, sy, bridgeX, sy, thickness);
            }

            // Currently played (held) note: vivid, unmistakable marker + lit string
            if (held && fret >= 0)
            {
                const float dotX = (fret == 0)
                    ? neckRect.getX() - 1.0f
                    : 0.5f * (fretX[static_cast<size_t>(clampedFret - 1)] + fretX[static_cast<size_t>(clampedFret)]);

                // Light the speaking length of the string
                g.setColour(Palette::amberGlow.withAlpha(0.45f));
                g.drawLine(dotX, sy, bridgeX, sy, thickness + 6.0f);
                g.setColour(juce::Colour(0xffffe08a));
                g.drawLine(dotX, sy, bridgeX, sy, thickness + 1.0f);

                // Glow halo
                g.setColour(Palette::amberGlow.withAlpha(0.40f));
                g.fillEllipse(dotX - 19.0f, sy - 19.0f, 38.0f, 38.0f);
                // Solid saturated marker
                const float r = 13.0f;
                g.setColour(juce::Colour(0xffff8a00));
                g.fillEllipse(dotX - r, sy - r, 2.0f * r, 2.0f * r);
                g.setColour(juce::Colours::white);
                g.drawEllipse(dotX - r, sy - r, 2.0f * r, 2.0f * r, 2.0f);

                // Note name inside marker
                static const char* noteNames[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
                const int midi = kOpenNotes[static_cast<size_t>(s)] + fret;
                g.setColour(juce::Colour(0xff101215));
                g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
                g.drawText(noteNames[midi % 12], juce::Rectangle<float>(dotX - r, sy - r, 2.0f * r, 2.0f * r),
                           juce::Justification::centred, false);
                g.setFont(juce::FontOptions(11.0f, juce::Font::bold));
            }
            // Decaying (released) fret dot indicator
            else if (fret >= 0 && amp > 0.015f)
            {
                const float dotX = (fret == 0)
                    ? neckRect.getX() - 1.0f
                    : 0.5f * (fretX[static_cast<size_t>(clampedFret - 1)] + fretX[static_cast<size_t>(clampedFret)]);
                g.setColour(Palette::amber.withAlpha(0.35f));
                g.fillEllipse(dotX - 10.0f, sy - 10.0f, 20.0f, 20.0f);
                g.setColour(held ? Palette::amberGlow : Palette::amber);
                g.fillEllipse(dotX - 6.0f, sy - 6.0f, 12.0f, 12.0f);
            }
        }

        // Subtle interactive hint neatly below rosewood neck
        g.setColour(Palette::textMuted);
        g.setFont(juce::FontOptions(9.0f, juce::Font::bold));
        g.drawText("CLICK ANY FRET OR STRING TO PLUCK", neckRect.getX() + 2.0f, bounds.getBottom() - 15.0f, 240.0f, 12.0f,
                   juce::Justification::centredLeft, false);

        g.setColour(Palette::panelBorder);
        g.drawRoundedRectangle(bounds, 8.0f, 1.0f);
    }

    void mouseDown(const juce::MouseEvent& e) override
    {
        const int note = hitTestMidiNote(e.position);
        if (note >= 0)
        {
            // Horizontal position near bridge/center gives expressive velocity (0.72..0.95)
            const float vel = 0.86f;
            activeMouseNote = note;
            processor.triggerNoteFromUI(note, vel);
        }
    }

    void mouseUp(const juce::MouseEvent&) override
    {
        if (activeMouseNote >= 0)
        {
            processor.releaseNoteFromUI(activeMouseNote);
            activeMouseNote = -1;
        }
    }

private:
    static float getStringY(int stringIdx, const juce::Rectangle<float>& neckRect) noexcept
    {
        // High G (idx 4) at top, Low B (idx 0) at bottom
        const float norm = static_cast<float>(kNumStrings - 1 - stringIdx) / static_cast<float>(kNumStrings - 1);
        return neckRect.getY() + 14.0f + norm * (neckRect.getHeight() - 28.0f);
    }

    int hitTestMidiNote(juce::Point<float> pos) const noexcept
    {
        const auto bounds = getLocalBounds().toFloat().reduced(1.0f);
        const float leftPad = 36.0f;
        const float rightBodyWidth = 115.0f;
        const auto neckRect = bounds.withTrimmedLeft(leftPad).withTrimmedRight(rightBodyWidth)
                                    .withTrimmedTop(8.0f).withTrimmedBottom(18.0f);

        // Find nearest string
        int bestString = 1;
        float bestDist = 1.0e9f;
        for (int s = 0; s < kNumStrings; ++s)
        {
            const float d = std::fabs(pos.y - getStringY(s, neckRect));
            if (d < bestDist)
            {
                bestDist = d;
                bestString = s;
            }
        }

        // Clicking on open nut/left area or body plays open string
        if (pos.x < neckRect.getX() + 6.0f || pos.x > neckRect.getRight())
            return kOpenNotes[static_cast<size_t>(bestString)];

        // Determine fret index from logarithmic fret geometry
        const double maxRatio = 1.0 - std::pow(2.0, -static_cast<double>(kNumFrets) / 12.0);
        const double normX = std::max(0.0, std::min(1.0, static_cast<double>((pos.x - neckRect.getX()) / neckRect.getWidth())));
        for (int f = 1; f <= kNumFrets; ++f)
        {
            const double r = (1.0 - std::pow(2.0, -static_cast<double>(f) / 12.0)) / maxRatio;
            if (normX <= r)
                return kOpenNotes[static_cast<size_t>(bestString)] + f;
        }
        return kOpenNotes[static_cast<size_t>(bestString)] + kNumFrets;
    }

    BassXAudioProcessor& processor;
    BassXAudioProcessor::TelemetrySnapshot telemetry;
    float currentPluckPos = 0.27f;
    float currentPickupBlend = 0.15f;
    float animPhase = 0.0f;
    int activeMouseNote = -1;
    bool wasIdle = false;
};

} // namespace bassx::ui
