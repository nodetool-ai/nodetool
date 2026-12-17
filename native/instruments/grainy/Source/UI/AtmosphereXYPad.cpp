#include "AtmosphereXYPad.h"
#include <cmath>

namespace strata::ui
{
    AtmosphereXYPad::AtmosphereXYPad(StrataAudioProcessor& proc)
        : processor(proc)
    {
    }

    bool AtmosphereXYPad::updateTrail()
    {
        const float bx = processor.getAPVTS().getRawParameterValue(ParamID::xyX)->load();
        const float by = processor.getAPVTS().getRawParameterValue(ParamID::xyY)->load();
        const bool orbitOn = processor.getAPVTS().getRawParameterValue(ParamID::orbitEnable)->load() > 0.5f;
        const float ex = processor.getEffectiveXY_X();
        const float ey = processor.getEffectiveXY_Y();
        const bool moved = std::abs(ex - lastEffX) > 1.0e-4f || std::abs(ey - lastEffY) > 1.0e-4f
            || std::abs(bx - lastBaseX) > 1.0e-4f || std::abs(by - lastBaseY) > 1.0e-4f
            || orbitOn != lastOrbitOn;
        if (moved)
            settleFrames = 28;
        if (!moved && settleFrames <= 0)
            return false;
        if (!moved)
            --settleFrames;
        lastBaseX = bx;
        lastBaseY = by;
        lastEffX = ex;
        lastEffY = ey;
        lastOrbitOn = orbitOn;
        trail.emplace_back(ex, ey);
        while (trail.size() > 28)
            trail.pop_front();
        return true;
    }

    void AtmosphereXYPad::paint(juce::Graphics& g)
    {
        const auto bounds = getLocalBounds().toFloat();
        const auto pad = bounds.reduced(8.0f, 6.0f);

        // Deep obsidian radial gradient backdrop
        juce::ColourGradient grad(juce::Colour(0xFF141A24), pad.getCentreX(), pad.getCentreY(),
                                  juce::Colour(0xFF0A0D12), pad.getX(), pad.getY(), true);
        g.setGradientFill(grad);
        g.fillRoundedRectangle(pad, 6.0f);

        // Architectural concentric constellation rings & crosshairs
        const auto centre = pad.getCentre();
        const float maxR = std::min(pad.getWidth(), pad.getHeight()) * 0.44f;

        g.setColour(Palette::borderSubtle.withAlpha(0.55f));
        for (float frac : { 0.33f, 0.66f, 1.0f })
        {
            const float r = maxR * frac;
            g.drawEllipse(centre.x - r, centre.y - r, r * 2.0f, r * 2.0f, 0.8f);
        }
        g.drawLine(pad.getX() + 10.0f, centre.y, pad.getRight() - 10.0f, centre.y, 0.7f);
        g.drawLine(centre.x, pad.getY() + 10.0f, centre.x, pad.getBottom() - 10.0f, 0.7f);

        // Axis labels
        g.setFont(juce::FontOptions(9.0f).withStyle("Bold"));
        g.setColour(Palette::textMuted);
        g.drawText("BLOOM", pad.reduced(6.0f, 4.0f), juce::Justification::centredTop);
        g.drawText("DARK", pad.reduced(6.0f, 4.0f), juce::Justification::centredBottom);
        g.drawText("STILL", pad.reduced(6.0f, 4.0f), juce::Justification::centredLeft);
        g.drawText("MOTION", pad.reduced(6.0f, 4.0f), juce::Justification::centredRight);

        const auto toScreen = [&](float nx, float ny) -> juce::Point<float>
        {
            return {
                pad.getX() + 10.0f + nx * (pad.getWidth() - 20.0f),
                pad.getBottom() - 10.0f - ny * (pad.getHeight() - 20.0f)
            };
        };

        const float baseX = processor.getAPVTS().getRawParameterValue(ParamID::xyX)->load();
        const float baseY = processor.getAPVTS().getRawParameterValue(ParamID::xyY)->load();
        const float effX  = processor.getEffectiveXY_X();
        const float effY  = processor.getEffectiveXY_Y();
        const bool orbitOn = processor.getAPVTS().getRawParameterValue(ParamID::orbitEnable)->load() > 0.5f;

        const auto anchorPt = toScreen(baseX, baseY);
        const auto livePt   = toScreen(effX, effY);

        // Phosphor orbit / gesture trail
        if (trail.size() > 1)
        {
            for (size_t i = 1; i < trail.size(); ++i)
            {
                const float alpha = static_cast<float>(i) / static_cast<float>(trail.size());
                const auto p0 = toScreen(trail[i - 1].x, trail[i - 1].y);
                const auto p1 = toScreen(trail[i].x, trail[i].y);
                const auto col = Palette::accentGold.interpolatedWith(Palette::accentCyan, alpha);
                g.setColour(col.withAlpha(alpha * 0.42f));
                g.drawLine(p0.x, p0.y, p1.x, p1.y, 1.4f + alpha * 1.2f);
            }
        }

        // Orbit tether line if Orbit LFO is active
        if (orbitOn)
        {
            g.setColour(Palette::accentCyan.withAlpha(0.35f));
            g.drawLine(anchorPt.x, anchorPt.y, livePt.x, livePt.y, 1.0f);
            g.drawEllipse(anchorPt.x - 4.0f, anchorPt.y - 4.0f, 8.0f, 8.0f, 1.0f);
        }

        // Glowing aura around live cursor
        const auto glowCol = Palette::accentGold.interpolatedWith(Palette::accentCyan, effY * 0.55f);
        g.setColour(glowCol.withAlpha(0.14f));
        g.fillEllipse(livePt.x - 22.0f, livePt.y - 22.0f, 44.0f, 44.0f);
        g.setColour(glowCol.withAlpha(0.28f));
        g.fillEllipse(livePt.x - 11.0f, livePt.y - 11.0f, 22.0f, 22.0f);

        // Crisp sculptural cursor ring + alabaster core
        g.setColour(glowCol);
        g.drawEllipse(livePt.x - 6.5f, livePt.y - 6.5f, 13.0f, 13.0f, 1.6f);
        g.setColour(Palette::textPrimary);
        g.fillEllipse(livePt.x - 2.6f, livePt.y - 2.6f, 5.2f, 5.2f);

        // Outer hairline border
        g.setColour(Palette::borderSubtle);
        g.drawRoundedRectangle(pad, 6.0f, 1.0f);
    }

    void AtmosphereXYPad::setFromMouse(juce::Point<float> pos)
    {
        const auto pad = getLocalBounds().toFloat().reduced(8.0f, 6.0f);
        const float nx = std::clamp((pos.x - (pad.getX() + 10.0f)) / std::max(1.0f, pad.getWidth() - 20.0f), 0.0f, 1.0f);
        const float ny = std::clamp(((pad.getBottom() - 10.0f) - pos.y) / std::max(1.0f, pad.getHeight() - 20.0f), 0.0f, 1.0f);

        if (auto* px = processor.getAPVTS().getParameter(ParamID::xyX))
            px->setValueNotifyingHost(nx);
        if (auto* py = processor.getAPVTS().getParameter(ParamID::xyY))
            py->setValueNotifyingHost(ny);
        repaint();
    }

    void AtmosphereXYPad::mouseDown(const juce::MouseEvent& e)
    {
        setFromMouse(e.position);
    }

    void AtmosphereXYPad::mouseDrag(const juce::MouseEvent& e)
    {
        setFromMouse(e.position);
    }
}
