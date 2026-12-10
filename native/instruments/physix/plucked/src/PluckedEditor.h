#pragma once

#include "PluckedProcessor.h"
#include "nt/BackgroundCache.h"
#include <juce_audio_utils/juce_audio_utils.h>

class TensionFretVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_plucked::PluckedTelemetry& t)
    {
        const bool silent = t.activeVoices == 0 && t.fretImpactLevel < 1.0e-4f
            && nt::isAudioSilent(t.tensionHistory.data(), static_cast<int>(t.tensionHistory.size()))
            && nt::isAudioSilent(t.fretHistory.data(), static_cast<int>(t.fretHistory.size()));
        telemetry_ = t;
        if (silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff1a1512));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff3b2d23));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xfffef3c7));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Kirchhoff Tension Pitch-Glide & Fret Collision", hdr, juce::Justification::centredLeft);

        // Status badges (Fret Impact + Tension Glide)
        auto fretBadge = hdr.removeFromRight(76.0f).reduced(0.0f, 2.0f);
        const bool buzzActive = telemetry_.fretImpactLevel > 0.04f;
        g.setColour(buzzActive ? juce::Colour(0xff38bdf8) : juce::Colour(0xff2c231c));
        g.fillRoundedRectangle(fretBadge, 4.0f);
        g.setColour(buzzActive ? juce::Colour(0xff120f0d) : juce::Colour(0xff9c8c7e));
        g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        g.drawText(buzzActive ? "FRET HIT" : "FRET IDLE", fretBadge, juce::Justification::centred);

        hdr.removeFromRight(6.0f);
        auto glideBadge = hdr.removeFromRight(72.0f).reduced(0.0f, 2.0f);
        g.setColour(juce::Colour(0xff2c2115));
        g.fillRoundedRectangle(glideBadge, 4.0f);
        g.setColour(juce::Colour(0xfffbbf24));
        g.drawText("+" + juce::String(telemetry_.tensionGlideCents, 1) + " ct", glideBadge, juce::Justification::centred);

        // Dual horizontal bar meters
        area.removeFromTop(4.0f);
        auto metersArea = area.removeFromTop(30.0f);

        auto drawMeter = [&](juce::Rectangle<float> row, const juce::String& lbl, float normVal, juce::Colour fillCol)
        {
            g.setColour(juce::Colour(0xffc4b5a6));
            g.setFont(juce::FontOptions(10.0f));
            g.drawText(lbl, row.removeFromLeft(88.0f), juce::Justification::centredLeft);
            auto bar = row.reduced(0.0f, 2.5f);
            g.setColour(juce::Colour(0xff261e18));
            g.fillRoundedRectangle(bar, 3.0f);
            const float clamped = std::clamp(normVal, 0.0f, 1.0f);
            if (clamped > 0.002f)
            {
                g.setColour(fillCol);
                g.fillRoundedRectangle(bar.withWidth(bar.getWidth() * clamped), 3.0f);
            }
        };

        drawMeter(metersArea.removeFromTop(14.0f), "Tension Glide", telemetry_.tensionGlideCents / 90.0f, juce::Colour(0xfffbbf24));
        metersArea.removeFromTop(2.0f);
        drawMeter(metersArea.removeFromTop(14.0f), "Fret Impact", telemetry_.fretImpactLevel, juce::Colour(0xff38bdf8));

        // Dual scrolling history plot
        area.removeFromTop(6.0f);
        g.setColour(juce::Colour(0xff14100e));
        g.fillRoundedRectangle(area, 5.0f);
        g.setColour(juce::Colour(0xff2d221b));
        g.drawHorizontalLine(static_cast<int>(area.getCentreY()), area.getX(), area.getRight());

        const int n = static_cast<int>(telemetry_.tensionHistory.size());
        juce::Path tensionPath;
        juce::Path fretPath;
        for (int i = 0; i < n; ++i)
        {
            const float x  = area.getX() + (static_cast<float>(i) / static_cast<float>(n - 1)) * area.getWidth();
            const float tn = std::clamp(telemetry_.tensionHistory[static_cast<size_t>(i)] / 90.0f, 0.0f, 1.0f);
            const float fn = std::clamp(telemetry_.fretHistory[static_cast<size_t>(i)], 0.0f, 1.0f);
            const float yt = area.getBottom() - 4.0f - tn * (area.getHeight() - 8.0f);
            const float yf = area.getBottom() - 4.0f - fn * (area.getHeight() - 8.0f);
            if (i == 0)
            {
                tensionPath.startNewSubPath(x, yt);
                fretPath.startNewSubPath(x, yf);
            }
            else
            {
                tensionPath.lineTo(x, yt);
                fretPath.lineTo(x, yf);
            }
        }

        g.setColour(juce::Colour(0xfffbbf24));
        g.strokePath(tensionPath, juce::PathStrokeType(2.0f));
        g.setColour(juce::Colour(0xff38bdf8));
        g.strokePath(fretPath, juce::PathStrokeType(1.75f));
    }

private:
    physix_plucked::PluckedTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class PluckedScopeVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_plucked::PluckedTelemetry& t)
    {
        const bool silent = t.activeVoices == 0
            && nt::isAudioSilent(t.scopeSamples.data(), static_cast<int>(t.scopeSamples.size()));
        telemetry_ = t;
        if (silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff1a1512));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff3b2d23));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xfffef3c7));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Bridge & Soundboard Output Oscilloscope", hdr, juce::Justification::centredLeft);

        area.removeFromTop(4.0f);
        g.setColour(juce::Colour(0xff14100e));
        g.fillRoundedRectangle(area, 5.0f);

        const float midY = area.getCentreY();
        g.setColour(juce::Colour(0xff2d221b));
        g.drawHorizontalLine(static_cast<int>(midY), area.getX(), area.getRight());
        g.drawHorizontalLine(static_cast<int>(area.getY() + area.getHeight() * 0.25f), area.getX(), area.getRight());
        g.drawHorizontalLine(static_cast<int>(area.getY() + area.getHeight() * 0.75f), area.getX(), area.getRight());

        juce::Path p;
        const int n = static_cast<int>(telemetry_.scopeSamples.size());
        for (int i = 0; i < n; ++i)
        {
            const float x = area.getX() + static_cast<float>(i) / static_cast<float>(n - 1) * area.getWidth();
            const float y = midY - std::clamp(telemetry_.scopeSamples[static_cast<size_t>(i)], -1.0f, 1.0f) * (area.getHeight() * 0.44f);
            if (i == 0) p.startNewSubPath(x, y);
            else        p.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xffd97706).withAlpha(0.35f));
        g.strokePath(p, juce::PathStrokeType(4.0f));
        g.setColour(juce::Colour(0xfffbbf24));
        g.strokePath(p, juce::PathStrokeType(2.0f));
    }

private:
    physix_plucked::PluckedTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class PhysixPluckedAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                                private juce::Timer
{
public:
    explicit PhysixPluckedAudioProcessorEditor(PhysixPluckedAudioProcessor&);
    ~PhysixPluckedAudioProcessorEditor() override = default;

    void paint(juce::Graphics&) override;
    void resized() override;

private:
    void timerCallback() override;

    struct KnobControl
    {
        juce::Slider slider;
        juce::Label  label;
        std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment> attachment;
    };

    void initKnob(KnobControl& k, const juce::String& paramId, const juce::String& title, const juce::String& suffix = {});

    PhysixPluckedAudioProcessor& processor_;

    juce::ComboBox     presetBox_;
    juce::ComboBox     instBox_;
    juce::ToggleButton palmMuteBtn_{ "Palm Mute" };
    juce::Label        telemetryLabel_;

    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> instAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment>   palmMuteAttach_;

    TensionFretVisualizer  tensionVis_;
    PluckedScopeVisualizer scopeVis_;

    KnobControl kPluckPos_, kHardness_, kTensionMod_, kFretBuzz_;
    KnobControl kBright_, kDecay_, kStiffness_, kSympathetic_;
    KnobControl kBodyMix_, kBodySize_, kRoomMix_, kMaster_;

    // MIDI Player bar
    juce::TextButton   loadMidiBtn_{ "Load MIDI..." };
    juce::TextButton   playPauseBtn_{ "Play" };
    juce::TextButton   stopMidiBtn_{ "Stop" };
    juce::ToggleButton loopMidiBtn_{ "Loop" };
    juce::Slider       seekSlider_;
    juce::Label        timeLabel_;
    std::unique_ptr<juce::FileChooser> fileChooser_;
    bool               isSeeking_ = false;

    juce::MidiKeyboardComponent keyboard_;
    bool lastPlaying_ = false;
    bool stateInit_ = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPluckedAudioProcessorEditor)
};
