#pragma once

#include "../dsp/PianoSynth.h"
#include "nt/BackgroundCache.h"
#include <juce_gui_basics/juce_gui_basics.h>
#include <algorithm>
#include <cmath>

namespace physix
{

// Real-time visualizer displaying:
//  - 1D FDTD String Displacement lattice u_l^n (when FDTD/Hybrid-FDTD is active)
//  - Live Audio Output Oscilloscope
//  - Strike Point (x_h) marker & Hunt-Crossley Hammer Impact Force meter
class StringVisualizer final : public juce::Component
{
public:
    void setTelemetry(const SynthTelemetry& t, double strikePos, SynthesisParadigm paradigm)
    {
        const double nextStrike = std::clamp(strikePos, 0.05, 0.48);
        const bool metaChanged = (std::abs(strikePos_ - nextStrike) > 1.0e-4)
            || (paradigm_ != paradigm)
            || (std::abs(telemetry_.peakHammerForce - t.peakHammerForce) > 0.05);
        const bool silent = t.activeVoices == 0 && t.peakHammerForce < 0.05
            && nt::isAudioSilent(t.stringProfile.data(), static_cast<int>(t.stringProfile.size()), 1.0e-6f)
            && nt::isAudioSilent(t.scopeSamples.data(), static_cast<int>(t.scopeSamples.size()));
        telemetry_ = t;
        strikePos_ = nextStrike;
        paradigm_  = paradigm;
        if (!metaChanged && silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto bounds = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff141820));
        g.fillRoundedRectangle(bounds, 8.0f);
        g.setColour(juce::Colour(0xff2a3242));
        g.drawRoundedRectangle(bounds.reduced(0.5f), 8.0f, 1.0f);

        auto area   = bounds.reduced(12.0f, 10.0f);
        auto header = area.removeFromTop(20.0f);

        const bool hasStringProfile = std::any_of(
            telemetry_.stringProfile.begin(), telemetry_.stringProfile.end(),
            [](float v) { return std::abs(v) > 1.0e-7f; });

        g.setColour(juce::Colour(0xffd6deeb));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText(hasStringProfile ? "FDTD Stiff String Lattice u(x,t) + Output Scope"
                                    : "Live Bridge / Soundboard Oscilloscope",
                   header, juce::Justification::centredLeft);

        // Hammer force meter bar at bottom
        auto forceBar = area.removeFromBottom(18.0f);
        area.removeFromBottom(6.0f);

        // Center equilibrium line
        const float midY = area.getCentreY();
        g.setColour(juce::Colour(0xff242c3b));
        g.drawHorizontalLine(static_cast<int>(midY), area.getX(), area.getRight());

        // Strike point vertical marker
        const float strikeX = area.getX() + static_cast<float>(strikePos_) * area.getWidth();
        g.setColour(juce::Colour(0xfffbbf24).withAlpha(0.35f));
        g.drawVerticalLine(static_cast<int>(strikeX), area.getY() + 4.0f, area.getBottom() - 4.0f);

        // Draw output oscilloscope
        juce::Path scopePath;
        const int nScope = static_cast<int>(telemetry_.scopeSamples.size());
        for (int i = 0; i < nScope; ++i)
        {
            const float x = area.getX() + (static_cast<float>(i) / static_cast<float>(nScope - 1)) * area.getWidth();
            const float y = midY - std::clamp(telemetry_.scopeSamples[static_cast<size_t>(i)], -1.0f, 1.0f) * (area.getHeight() * 0.44f);
            if (i == 0)
                scopePath.startNewSubPath(x, y);
            else
                scopePath.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xff38bdf8).withAlpha(hasStringProfile ? 0.45f : 0.92f));
        g.strokePath(scopePath, juce::PathStrokeType(1.75f));

        // Overlay FDTD string displacement u_l^n if active
        if (hasStringProfile)
        {
            float maxAbs = 1.0e-5f;
            for (float v : telemetry_.stringProfile)
                maxAbs = std::max(maxAbs, std::abs(v));
            const float scale = (area.getHeight() * 0.42f) / std::max(maxAbs, 0.0008f);

            juce::Path stringPath;
            const int nPts = static_cast<int>(telemetry_.stringProfile.size());
            for (int i = 0; i < nPts; ++i)
            {
                const float x = area.getX() + (static_cast<float>(i) / static_cast<float>(nPts - 1)) * area.getWidth();
                const float y = midY - std::clamp(telemetry_.stringProfile[static_cast<size_t>(i)] * scale,
                                                  -area.getHeight() * 0.45f, area.getHeight() * 0.45f);
                if (i == 0)
                    stringPath.startNewSubPath(x, y);
                else
                    stringPath.lineTo(x, y);
            }
            g.setColour(juce::Colour(0xff34d399));
            g.strokePath(stringPath, juce::PathStrokeType(2.2f));
        }

        // Hammer Contact Force meter
        g.setColour(juce::Colour(0xff1e2430));
        g.fillRoundedRectangle(forceBar, 4.0f);
        const float forceNorm = static_cast<float>(std::clamp(telemetry_.peakHammerForce / 60.0, 0.0, 1.0));
        if (forceNorm > 0.005f)
        {
            g.setColour(juce::Colour(0xfff59e0b));
            g.fillRoundedRectangle(forceBar.withWidth(forceBar.getWidth() * forceNorm), 4.0f);
        }
        g.setColour(juce::Colour(0xffcbd5e1));
        g.setFont(juce::FontOptions(10.5f));
        g.drawText("Hunt-Crossley Hammer Force: " + juce::String(telemetry_.peakHammerForce, 1) + " N",
                   forceBar.reduced(6.0f, 0.0f), juce::Justification::centredLeft);
    }

private:
    SynthTelemetry    telemetry_{};
    double            strikePos_ = 0.125;
    SynthesisParadigm paradigm_  = SynthesisParadigm::Hybrid;
    bool              wasSilent_ = false;
};

} // namespace physix
