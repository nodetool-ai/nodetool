#pragma once

#include "ImpactLookAndFeel.h"
#include "../synth/ImpactEngine.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <functional>

namespace impactx::ui
{

// Reusable Rotary Control with bold uppercase label + crisp live value readout
class LabeledRotary : public juce::Component
{
public:
    LabeledRotary(const juce::String& title, juce::Colour accentColour);

    juce::Slider& slider() noexcept { return slider_; }
    void setValueFormatter(std::function<juce::String(double)> fmt);
    void setAccentColour(juce::Colour c);
    void updateValueText();

    void resized() override;
    void paint(juce::Graphics& g) override;

private:
    juce::String title_;
    juce::Colour accent_;
    juce::Slider slider_;
    juce::Label valueLabel_;
    std::function<juce::String(double)> formatter_;
};

// Illuminated Velocity-Sensitive Cinematic Pad (shows MIDI note, name, subtitle, live flash ring, M/S pills, click-to-trigger)
class CinematicPadButton : public juce::Component
{
public:
    explicit CinematicPadButton(int padIndex);

    void setSelected(bool selected) noexcept;
    void setFlashLevel(float flash) noexcept;
    void setMuteSolo(bool muted, bool soloed) noexcept;
    void setAlternateCharacter(bool alt) noexcept;

    std::function<void(int padIndex, float velocity)> onTrigger;
    std::function<void(int padIndex)> onSelect;
    std::function<void(int padIndex)> onToggleMute;
    std::function<void(int padIndex)> onToggleSolo;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseEnter(const juce::MouseEvent&) override { hovered_ = true; repaint(); }
    void mouseExit(const juce::MouseEvent&) override { hovered_ = false; repaint(); }

private:
    juce::Rectangle<float> getMuteRect() const noexcept;
    juce::Rectangle<float> getSoloRect() const noexcept;
    juce::Colour categoryAccent() const noexcept;

    int padIndex_ = 0;
    bool selected_ = false;
    bool hovered_ = false;
    bool muted_ = false;
    bool soloed_ = false;
    bool altChar_ = false;
    float flash_ = 0.0f;
};

// Twin Peak + RMS Master Meter for Top Bar
class DualMasterMeter : public juce::Component
{
public:
    void setLevels(float peakL, float peakR, float rmsL, float rmsR, float limGrDb) noexcept;
    void paint(juce::Graphics& g) override;

private:
    float peakL_ = 0.0f;
    float peakR_ = 0.0f;
    float rmsL_ = 0.0f;
    float rmsR_ = 0.0f;
    float limGrDb_ = 0.0f;
};

// Recessed Dark Phosphor Live Waveform & 24-Band Log Spectrum Monitor
class WaveformSpectrumMonitor : public juce::Component
{
public:
    void updateTelemetry(const TelemetrySnapshot& snap) noexcept;
    void paint(juce::Graphics& g) override;

private:
    TelemetrySnapshot snap_{};
    bool wasSilent_ = false;
};

// 16-Step Cinematic Ostinato Sequencer Strip (edits selected pad lane, shows live playhead + velocity bars)
class StepSequencerStrip : public juce::Component
{
public:
    void setState(int selectedPad, const StepPattern& pattern, int activeStep) noexcept;

    std::function<void(int stepIndex)> onStepClicked;
    std::function<void(int stepIndex)> onStepRightClicked;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;

private:
    juce::Rectangle<float> getStepBounds(int step) const noexcept;
    int hitTestStep(juce::Point<float> pos) const noexcept;

    int selectedPad_ = 0;
    int activeStep_ = -1;
    StepPattern pattern_{};
    bool initialized_ = false;
};

} // namespace impactx::ui
