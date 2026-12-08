#pragma once

#include "PercussionProcessor.h"
#include "nt/BackgroundCache.h"
#include <juce_audio_utils/juce_audio_utils.h>

class ModalSpectrumVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_perc::PercTelemetry& t)
    {
        const bool silent = t.activeVoices == 0 && t.energyLevel < 1.0e-4f
            && nt::isAudioSilent(t.modeEnergies.data(), static_cast<int>(t.modeEnergies.size()));
        telemetry_ = t;
        if (silent && wasSilent_)
            return;
        wasSilent_ = silent;
        repaint();
    }

    void paint(juce::Graphics& g) override
    {
        auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xff121b1e));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff1f3237));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xffecfeff));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("2D Modal Spectrum / Chladni Mode Energies", hdr, juce::Justification::centredLeft);

        // Live von Karman pitch-glide badge
        auto badge = hdr.removeFromRight(116.0f).reduced(0.0f, 1.5f);
        const float glide = telemetry_.pitchGlideCents;
        const bool activeGlide = std::abs(glide) >= 1.0f;
        g.setColour(activeGlide ? juce::Colour(0xfff59e0b) : juce::Colour(0xff1b2b30));
        g.fillRoundedRectangle(badge, 4.0f);
        g.setColour(activeGlide ? juce::Colour(0xff0c1214) : juce::Colour(0xff8faab0));
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        const juce::String glideStr = "GLIDE " + juce::String(glide >= 0.0f ? "+" : "")
                                    + juce::String(glide, 1) + " ct";
        g.drawText(glideStr, badge, juce::Justification::centred);

        area.removeFromTop(4.0f);
        auto footer = area.removeFromBottom(14.0f);

        // Subtle horizontal reference grid
        g.setColour(juce::Colour(0xff1a292e));
        for (int row = 1; row <= 3; ++row)
        {
            const float gy = area.getBottom() - area.getHeight() * (static_cast<float>(row) * 0.25f);
            g.drawHorizontalLine(static_cast<int>(gy), area.getX(), area.getRight());
        }

        const int numBars = static_cast<int>(telemetry_.modeEnergies.size());
        const float gap   = 3.0f;
        const float barW  = (area.getWidth() - gap * static_cast<float>(numBars - 1))
                          / static_cast<float>(numBars);

        for (int i = 0; i < numBars; ++i)
        {
            const float val = std::clamp(telemetry_.modeEnergies[static_cast<size_t>(i)], 0.0f, 1.0f);
            const float bx  = area.getX() + static_cast<float>(i) * (barW + gap);

            // Background slot
            g.setColour(juce::Colour(0xff162327));
            g.fillRoundedRectangle(bx, area.getY(), barW, area.getHeight(), 2.0f);

            const float h = std::max(2.0f, val * area.getHeight());
            const float by = area.getBottom() - h;

            // Color gradient: teal (low modes) -> emerald (mid) -> amber (high shimmer / intense energy)
            const float frac = static_cast<float>(i) / static_cast<float>(numBars - 1);
            juce::Colour baseCol = juce::Colour(0xff14b8a6).interpolatedWith(juce::Colour(0xff10b981), frac);
            if (val > 0.55f || i >= 14)
            {
                const float amberMix = std::clamp((val - 0.45f) * 1.35f + (i >= 14 ? 0.28f : 0.0f), 0.0f, 1.0f);
                baseCol = baseCol.interpolatedWith(juce::Colour(0xfff59e0b), amberMix);
            }
            g.setColour(baseCol);
            g.fillRoundedRectangle(bx, by, barW, h, 2.0f);

            if (i == 0 || i == 5 || i == 11 || i == 17 || i == 23)
            {
                g.setColour(juce::Colour(0xff749097));
                g.setFont(juce::FontOptions(9.5f));
                g.drawText("M" + juce::String(i + 1),
                           static_cast<int>(bx - 6.0f), static_cast<int>(footer.getY()),
                           static_cast<int>(barW + 12.0f), static_cast<int>(footer.getHeight()),
                           juce::Justification::centred);
            }
        }
    }

private:
    physix_perc::PercTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class PercScopeVisualizer final : public juce::Component
{
public:
    void setTelemetry(const physix_perc::PercTelemetry& t)
    {
        const bool silent = t.activeVoices == 0 && t.energyLevel < 1.0e-4f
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
        g.setColour(juce::Colour(0xff121b1e));
        g.fillRoundedRectangle(b, 8.0f);
        g.setColour(juce::Colour(0xff1f3237));
        g.drawRoundedRectangle(b.reduced(0.5f), 8.0f, 1.0f);

        auto area = b.reduced(12.0f, 9.0f);
        auto hdr  = area.removeFromTop(20.0f);
        g.setColour(juce::Colour(0xffecfeff));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("Modal Radiation & Concert Hall Output Scope", hdr, juce::Justification::centredLeft);

        auto meterPill = hdr.removeFromRight(84.0f).reduced(0.0f, 1.5f);
        g.setColour(juce::Colour(0xff162429));
        g.fillRoundedRectangle(meterPill, 4.0f);
        g.setColour(juce::Colour(0xff14b8a6));
        g.setFont(juce::FontOptions(10.5f, juce::Font::bold));
        g.drawText("E=" + juce::String(telemetry_.energyLevel, 2), meterPill, juce::Justification::centred);

        const float midY = area.getCentreY();
        g.setColour(juce::Colour(0xff1d2e33));
        g.drawHorizontalLine(static_cast<int>(midY), area.getX(), area.getRight());

        juce::Path path;
        const int n = static_cast<int>(telemetry_.scopeSamples.size());
        for (int i = 0; i < n; ++i)
        {
            const float x = area.getX() + static_cast<float>(i) / static_cast<float>(n - 1) * area.getWidth();
            const float y = midY - std::clamp(telemetry_.scopeSamples[static_cast<size_t>(i)], -1.0f, 1.0f)
                                 * (area.getHeight() * 0.45f);
            if (i == 0) path.startNewSubPath(x, y);
            else        path.lineTo(x, y);
        }
        g.setColour(juce::Colour(0xff14b8a6));
        g.strokePath(path, juce::PathStrokeType(2.0f));
    }

private:
    physix_perc::PercTelemetry telemetry_{};
    bool wasSilent_ = false;
};

class PhysixPercussionAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                                   private juce::Timer
{
public:
    explicit PhysixPercussionAudioProcessorEditor(PhysixPercussionAudioProcessor&);
    ~PhysixPercussionAudioProcessorEditor() override = default;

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

    PhysixPercussionAudioProcessor& processor_;

    juce::ComboBox presetBox_;
    juce::ComboBox geometryBox_;
    juce::Label    telemetryLabel_;

    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> geometryAttach_;

    ModalSpectrumVisualizer spectrumVis_;
    PercScopeVisualizer     scopeVis_;

    KnobControl kHardness_, kNonlinP_, kStrikePos_, kMalletMass_;
    KnobControl kVonKarman_, kModalWarp_, kDamping_, kSnareWire_;
    KnobControl kResonator_, kMotorRate_, kRoomMix_, kMaster_;

    // MIDI Transport Bar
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

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(PhysixPercussionAudioProcessorEditor)
};
