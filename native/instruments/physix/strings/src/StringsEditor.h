#pragma once

#include "StringsProcessor.h"
#include "nt/BackgroundCache.h"
#include <juce_audio_utils/juce_audio_utils.h>

class BowPhaseVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_strings::BowedTelemetry& t)
    {
        const bool metaChanged = (telemetry_.isSticking != t.isSticking)
            || (std::abs(telemetry_.bowForce - t.bowForce) > 0.01f)
            || (std::abs(telemetry_.bowVRel - t.bowVRel) > 0.01f);
        const bool silent = t.activeVoices == 0
            && nt::isAudioSilent(t.phaseVRel.data(), static_cast<int>(t.phaseVRel.size()))
            && nt::isAudioSilent(t.phaseForce.data(), static_cast<int>(t.phaseForce.size()));
        telemetry_ = t;
        if (!metaChanged && silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff17131a));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff33293a));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xfff1e9f5));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Elasto-Plastic Bow Friction Phase Portrait (v_rel vs F_f)", hdr, juce::Justification::centredLeft);

        // Stick/Slip status badge
        auto badge = hdr.removeFromRight(84.0f).reduced(0.0f, 2.0f);
        g.setColour(telemetry_.isSticking ? juce::Colour(0xff10b981) : juce::Colour(0xfff43f5e));
        g.fillRoundedRectangle(badge, 4.0f);
        g.setColour(juce::Colour(0xff0b090d));
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        g.drawText(telemetry_.isSticking ? "STICK" : "SLIP", badge, juce::Justification::centred);

        const float cx = area.getCentreX();
        const float cy = area.getCentreY();
        g.setColour(juce::Colour(0xff2b2231));
        g.drawHorizontalLine(static_cast<int>(cy), area.getX(), area.getRight());
        g.drawVerticalLine(static_cast<int>(cx), area.getY(), area.getBottom());

        juce::Path path;
        const int n = static_cast<int>(telemetry_.phaseVRel.size());
        for (int i = 0; i < n; ++i)
        {
            const float x = cx + std::clamp(telemetry_.phaseVRel[static_cast<size_t>(i)] * 1.4f, -1.0f, 1.0f) * (area.getWidth() * 0.45f);
            const float y = cy - std::clamp(telemetry_.phaseForce[static_cast<size_t>(i)] * 0.6f, -1.0f, 1.0f) * (area.getHeight() * 0.42f);
            if (i == 0) path.startNewSubPath(x, y);
            else        path.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xfff59e0b));
        g.strokePath(path, juce::PathStrokeType(2.0f));
    }

private:
    physix_strings::BowedTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class BowedScopeVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_strings::BowedTelemetry& t)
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
        g.setColour(juce::Colour(0xff17131a));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff33293a));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xfff1e9f5));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Helmholtz Bridge & Acoustic Body Output Scope", hdr, juce::Justification::centredLeft);

        const float midY = area.getCentreY();
        g.setColour(juce::Colour(0xff2b2231));
        g.drawHorizontalLine(static_cast<int>(midY), area.getX(), area.getRight());

        juce::Path p;
        const int n = static_cast<int>(telemetry_.scopeSamples.size());
        for (int i = 0; i < n; ++i)
        {
            const float x = area.getX() + static_cast<float>(i) / static_cast<float>(n - 1) * area.getWidth();
            const float y = midY - std::clamp(telemetry_.scopeSamples[static_cast<size_t>(i)], -1.0f, 1.0f) * (area.getHeight() * 0.45f);
            if (i == 0) p.startNewSubPath(x, y);
            else        p.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xfffb7185));
        g.strokePath(p, juce::PathStrokeType(2.0f));
    }

private:
    physix_strings::BowedTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class PhysixStringsAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                                private juce::Timer
{
public:
    explicit PhysixStringsAudioProcessorEditor(PhysixStringsAudioProcessor&);
    ~PhysixStringsAudioProcessorEditor() override = default;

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

    PhysixStringsAudioProcessor& processor_;

    juce::ComboBox presetBox_;
    juce::ComboBox instBox_;
    juce::ComboBox modeBox_;
    juce::Label    telemetryLabel_;

    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> instAttach_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> modeAttach_;

    BowPhaseVisualizer   phaseVis_;
    BowedScopeVisualizer scopeVis_;

    KnobControl kBowForce_, kBowVel_, kBowPos_, kRosin_;
    KnobControl kAttack_, kRelease_, kVibRate_, kVibDepth_;
    KnobControl kBright_, kBodyMix_, kRoomMix_, kMaster_;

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

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixStringsAudioProcessorEditor)
};
