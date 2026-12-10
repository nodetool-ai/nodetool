#include "WaveformCloudView.h"
#include "../DSP/WindowFunctions.h"
#include <cmath>

namespace strata::ui
{
    WaveformCloudView::WaveformCloudView(StrataAudioProcessor& proc)
        : processor(proc)
    {
    }

    void WaveformCloudView::setStatusMessage(const juce::String& msg)
    {
        statusBanner = msg;
        statusFramesLeft = 90;
        repaint();
    }

    void WaveformCloudView::refreshIfNeeded()
    {
        auto sample = processor.getCurrentSample();
        const void* samplePtr = sample.get();
        const float pos = processor.getAPVTS().getRawParameterValue(ParamID::position)->load();
        const float spray = processor.getAPVTS().getRawParameterValue(ParamID::posSpray)->load();
        const float livePos = processor.getPlayheadPosition();
        const int activeGrains = processor.getActiveGrainCount();
        const int winType = static_cast<int>(processor.getAPVTS().getRawParameterValue(ParamID::windowType)->load());
        const bool active = activeGrains > 0 || statusFramesLeft > 0;
        const bool changed = samplePtr != lastSamplePtr
            || std::abs(pos - lastPos) > 1.0e-4f
            || std::abs(spray - lastSpray) > 1.0e-4f
            || std::abs(livePos - lastLivePos) > 1.0e-4f
            || winType != lastWinType;
        if (!active && !wasActive && !changed)
            return;
        lastSamplePtr = samplePtr;
        lastPos = pos;
        lastSpray = spray;
        lastLivePos = livePos;
        lastWinType = winType;
        wasActive = active;
        repaint();
    }

    void WaveformCloudView::paint(juce::Graphics& g)
    {
        const auto bounds = getLocalBounds().toFloat();

        // Deep architectural dark stage
        juce::ColourGradient bgGrad(juce::Colour(0xFF0E1219), bounds.getX(), bounds.getY(),
                                    juce::Colour(0xFF090B10), bounds.getX(), bounds.getBottom(), false);
        g.setGradientFill(bgGrad);
        g.fillRoundedRectangle(bounds, 7.0f);

        // Subtle architectural grid lines
        const auto waveArea = bounds.reduced(14.0f, 12.0f).withTrimmedTop(22.0f).withTrimmedBottom(6.0f);
        g.setColour(juce::Colour(0xFF1A202D));
        for (int i = 1; i < 8; ++i)
        {
            const float gx = waveArea.getX() + waveArea.getWidth() * (static_cast<float>(i) / 8.0f);
            g.drawVerticalLine(static_cast<int>(gx), waveArea.getY(), waveArea.getBottom());
        }
        g.drawHorizontalLine(static_cast<int>(waveArea.getCentreY()), waveArea.getX(), waveArea.getRight());

        auto sample = processor.getCurrentSample();
        const float paramPos = processor.getAPVTS().getRawParameterValue(ParamID::position)->load();
        const float spray    = processor.getAPVTS().getRawParameterValue(ParamID::posSpray)->load();
        const float livePos  = processor.getPlayheadPosition();
        const int activeGrains = processor.getActiveGrainCount();
        const int winType    = static_cast<int>(processor.getAPVTS().getRawParameterValue(ParamID::windowType)->load());

        // 1. Spray region subtle translucent amber veil
        const float sprayHalfW = std::max(4.0f, spray * 0.45f * waveArea.getWidth());
        const float centerPx = waveArea.getX() + livePos * waveArea.getWidth();
        const auto sprayRect = juce::Rectangle<float>(centerPx - sprayHalfW, waveArea.getY(),
                                                      sprayHalfW * 2.0f, waveArea.getHeight())
                                   .getIntersection(waveArea);
        if (!sprayRect.isEmpty())
        {
            juce::ColourGradient veil(Palette::accentGold.withAlpha(0.0f), sprayRect.getX(), waveArea.getCentreY(),
                                      Palette::accentGold.withAlpha(0.0f), sprayRect.getRight(), waveArea.getCentreY(), false);
            veil.addColour(0.5, Palette::accentGold.withAlpha(0.11f));
            g.setGradientFill(veil);
            g.fillRect(sprayRect);
        }

        // 2. Crisp architectural waveform silhouette
        if (sample != nullptr && !sample->waveformPeaks.empty())
        {
            const auto& peaks = sample->waveformPeaks;
            const int numBins = static_cast<int>(peaks.size());
            const float midY = waveArea.getCentreY();
            const float maxH = waveArea.getHeight() * 0.44f;

            juce::Path upperPath, fillPath;
            for (int i = 0; i < numBins; ++i)
            {
                const float normX = static_cast<float>(i) / static_cast<float>(numBins - 1);
                const float x = waveArea.getX() + normX * waveArea.getWidth();
                const float h = std::pow(peaks[static_cast<size_t>(i)], 0.78f) * maxH;
                if (i == 0)
                {
                    upperPath.startNewSubPath(x, midY - h);
                    fillPath.startNewSubPath(x, midY - h);
                }
                else
                {
                    upperPath.lineTo(x, midY - h);
                    fillPath.lineTo(x, midY - h);
                }
            }
            for (int i = numBins - 1; i >= 0; --i)
            {
                const float normX = static_cast<float>(i) / static_cast<float>(numBins - 1);
                const float x = waveArea.getX() + normX * waveArea.getWidth();
                const float h = std::pow(peaks[static_cast<size_t>(i)], 0.78f) * maxH;
                fillPath.lineTo(x, midY + h);
            }
            fillPath.closeSubPath();

            juce::ColourGradient wfGrad(Palette::accentCyan.withAlpha(0.20f), waveArea.getX(), waveArea.getY(),
                                        Palette::accentGold.withAlpha(0.14f), waveArea.getX(), waveArea.getBottom(), false);
            g.setGradientFill(wfGrad);
            g.fillPath(fillPath);

            // Fine vertical architectural bars sampled every 3px
            const int barCount = std::max(60, static_cast<int>(waveArea.getWidth() / 3.5f));
            for (int b = 0; b < barCount; ++b)
            {
                const float norm = static_cast<float>(b) / static_cast<float>(barCount - 1);
                const int idx = std::clamp(static_cast<int>(norm * static_cast<float>(numBins - 1)), 0, numBins - 1);
                const float x = waveArea.getX() + norm * waveArea.getWidth();
                const float h = std::pow(peaks[static_cast<size_t>(idx)], 0.78f) * maxH;
                const float distToHead = std::abs(norm - livePos);
                const bool nearHead = distToHead < (spray * 0.45f + 0.025f);
                g.setColour(nearHead ? Palette::accentGold.withAlpha(0.55f)
                                     : juce::Colour(0xFF4F627D).withAlpha(0.45f));
                g.drawLine(x, midY - h, x, midY + h, 1.2f);
            }

            g.setColour(Palette::textSecondary.withAlpha(0.35f));
            g.strokePath(upperPath, juce::PathStrokeType(1.0f));
        }

        // 3. Real-time Glowing Grain Particle Cloud
        processor.copyVisualGrains(grainSnapshot);
        for (const auto& pt : grainSnapshot)
        {
            if (!pt.active || pt.amplitude < 0.02f) continue;

            const float gx = waveArea.getX() + pt.position * waveArea.getWidth();
            const float gy = waveArea.getBottom() - pt.pitchNorm * waveArea.getHeight();
            const float radius = 2.2f + pt.amplitude * 4.5f;

            // Stereo pan blends warm champagne gold (left) to glacial cyan (right)
            const juce::Colour col = Palette::accentGold.interpolatedWith(Palette::accentCyan, pt.pan);

            // Soft luminous halo
            g.setColour(col.withAlpha(pt.amplitude * 0.20f));
            g.fillEllipse(gx - radius * 2.5f, gy - radius * 2.5f, radius * 5.0f, radius * 5.0f);

            // Crisp core spark
            g.setColour(col.withAlpha(0.35f + pt.amplitude * 0.65f));
            g.fillEllipse(gx - radius * 0.7f, gy - radius * 0.7f, radius * 1.4f, radius * 1.4f);

            // Hairline vertical tether to center axis
            g.setColour(col.withAlpha(pt.amplitude * 0.18f));
            g.drawLine(gx, gy, gx, waveArea.getCentreY(), 0.8f);
        }

        // 4. Anchor position marker (subtle cyan tick) & Live scanning playhead (warm gold)
        const float anchorX = waveArea.getX() + paramPos * waveArea.getWidth();
        g.setColour(Palette::textSecondary.withAlpha(0.42f));
        g.drawLine(anchorX, waveArea.getY(), anchorX, waveArea.getBottom(), 1.0f);

        g.setColour(Palette::accentGold.withAlpha(0.28f));
        g.drawLine(centerPx, waveArea.getY(), centerPx, waveArea.getBottom(), 4.0f);
        g.setColour(Palette::accentGold);
        g.drawLine(centerPx, waveArea.getY(), centerPx, waveArea.getBottom(), 1.3f);

        // Diamond cap on top of playhead
        juce::Path diamond;
        diamond.startNewSubPath(centerPx, waveArea.getY() - 4.0f);
        diamond.lineTo(centerPx + 4.0f, waveArea.getY());
        diamond.lineTo(centerPx, waveArea.getY() + 4.0f);
        diamond.lineTo(centerPx - 4.0f, waveArea.getY());
        diamond.closeSubPath();
        g.fillPath(diamond);

        // 5. Top telemetry bar inside waveform stage
        const auto header = bounds.reduced(14.0f, 8.0f).withHeight(18.0f);
        g.setFont(juce::FontOptions(10.5f).withStyle("Bold"));
        g.setColour(Palette::textPrimary.withAlpha(0.85f));
        const juce::String dot = juce::String::fromUTF8("  \xC2\xB7  ");
        const juce::String srcTitle = sample ? (sample->name.toUpperCase() + dot + sample->category.toUpperCase())
                                             : "NO SOURCE";
        g.drawText(srcTitle, header.withWidth(280.0f), juce::Justification::centredLeft);

        // Mini Window Envelope Curve Icon
        const auto winBox = juce::Rectangle<float>(header.getRight() - 180.0f, header.getY() + 2.0f, 44.0f, 14.0f);
        juce::Path winPath;
        for (int i = 0; i <= 24; ++i)
        {
            const float t = static_cast<float>(i) / 24.0f;
            const float v = dsp::evaluateWindow(static_cast<dsp::WindowType>(winType), t);
            const float px = winBox.getX() + t * winBox.getWidth();
            const float py = winBox.getBottom() - v * (winBox.getHeight() - 1.0f);
            if (i == 0) winPath.startNewSubPath(px, py);
            else winPath.lineTo(px, py);
        }
        g.setColour(Palette::accentCyan.withAlpha(0.85f));
        g.strokePath(winPath, juce::PathStrokeType(1.25f));

        // Active grain counter pill
        g.setFont(juce::FontOptions(10.0f).withStyle("Bold"));
        g.setColour(activeGrains > 0 ? Palette::accentGold : Palette::textMuted);
        g.drawText(juce::String(activeGrains) + " GRAINS",
                   header.withLeft(header.getRight() - 120.0f), juce::Justification::centredRight);

        // Subtle drag-and-drop hint or transient status message
        if (statusFramesLeft > 0)
        {
            --statusFramesLeft;
            g.setFont(juce::FontOptions(10.5f));
            g.setColour(Palette::accentGold);
            g.drawText(statusBanner, header, juce::Justification::centred);
        }
        else if (activeGrains == 0)
        {
            g.setFont(juce::FontOptions(9.5f));
            g.setColour(Palette::textMuted.withAlpha(0.75f));
            g.drawText(juce::String::fromUTF8("DRAG TO SCRUB  \xC2\xB7  WHEEL FOR SPRAY  \xC2\xB7  DROP WAV / AIFF / FLAC"),
                       header, juce::Justification::centred);
        }

        // Drag-and-drop overlay highlight
        if (isDragHovering)
        {
            g.setColour(Palette::accentGold.withAlpha(0.14f));
            g.fillRoundedRectangle(bounds.reduced(2.0f), 6.0f);
            g.setColour(Palette::accentGold);
            g.drawRoundedRectangle(bounds.reduced(2.0f), 6.0f, 1.8f);
            g.setFont(juce::FontOptions(14.0f).withStyle("Bold"));
            g.drawText("DROP AUDIO SAMPLE INTO STRATA", bounds, juce::Justification::centred);
        }
        else
        {
            g.setColour(Palette::borderSubtle);
            g.drawRoundedRectangle(bounds.reduced(0.5f), 7.0f, 1.0f);
        }
    }

    void WaveformCloudView::updatePositionFromX(float x)
    {
        const auto waveArea = getLocalBounds().toFloat().reduced(14.0f, 12.0f);
        const float norm = std::clamp((x - waveArea.getX()) / std::max(1.0f, waveArea.getWidth()), 0.0f, 1.0f);
        if (auto* param = processor.getAPVTS().getParameter(ParamID::position))
            param->setValueNotifyingHost(norm);
    }

    void WaveformCloudView::mouseDown(const juce::MouseEvent& e)
    {
        updatePositionFromX(e.position.x);
    }

    void WaveformCloudView::mouseDrag(const juce::MouseEvent& e)
    {
        if (e.mods.isAltDown() || e.mods.isShiftDown())
        {
            if (auto* param = processor.getAPVTS().getParameter(ParamID::posSpray))
            {
                const float current = param->getValue();
                param->setValueNotifyingHost(std::clamp(current - static_cast<float>(e.getDistanceFromDragStartY()) * 0.0004f, 0.0f, 1.0f));
            }
        }
        else
        {
            updatePositionFromX(e.position.x);
        }
    }

    void WaveformCloudView::mouseWheelMove(const juce::MouseEvent&, const juce::MouseWheelDetails& wheel)
    {
        if (auto* param = processor.getAPVTS().getParameter(ParamID::posSpray))
        {
            const float next = std::clamp(param->getValue() + wheel.deltaY * 0.08f, 0.0f, 1.0f);
            param->setValueNotifyingHost(next);
        }
    }

    bool WaveformCloudView::isInterestedInFileDrag(const juce::StringArray& files)
    {
        for (const auto& f : files)
        {
            const auto ext = juce::File(f).getFileExtension().toLowerCase();
            if (ext == ".wav" || ext == ".aif" || ext == ".aiff" || ext == ".flac" || ext == ".mp3" || ext == ".ogg")
                return true;
        }
        return false;
    }

    void WaveformCloudView::fileDragEnter(const juce::StringArray&, int, int)
    {
        isDragHovering = true;
        repaint();
    }

    void WaveformCloudView::fileDragExit(const juce::StringArray&)
    {
        isDragHovering = false;
        repaint();
    }

    void WaveformCloudView::filesDropped(const juce::StringArray& files, int, int)
    {
        isDragHovering = false;
        if (!files.isEmpty())
        {
            juce::String err;
            const juce::File f(files[0]);
            if (processor.loadUserSampleFile(f, err))
                setStatusMessage("LOADED: " + f.getFileName().toUpperCase());
            else
                setStatusMessage("LOAD ERROR: " + err.toUpperCase());
        }
        repaint();
    }
}
