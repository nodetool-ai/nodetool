#pragma once

#include "JunoLookAndFeel.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <functional>

namespace junox::ui
{

// Authentic Roland Square Pushbutton with glowing top LED lens & optional waveform/symbol cap
class JunoLedButton final : public juce::Button
{
public:
    enum class Style
    {
        DarkKey,      // Dark charcoal cap + red LED (DCO, Arp, Hold, Unison)
        CreamChorus,  // Iconic Juno-60 cream-yellow chorus cap (I / II / I+II)
        OrangeOff,    // Iconic Juno-60 burnt-orange OFF / accent cap
        MomentaryRed  // LFO TRIG button
    };

    enum class Icon
    {
        None,
        Sawtooth,
        Pulse
    };

    JunoLedButton(const juce::String& labelText, Style styleToUse = Style::DarkKey, Icon iconToDraw = Icon::None);

    void setLedColour(juce::Colour c) { ledColour = c; repaint(); }
    void setShowLed(bool show) { showLed = show; repaint(); }

    void paintButton(juce::Graphics& g, bool isMouseOver, bool isButtonDown) override;

private:
    Style style;
    Icon icon;
    bool showLed = true;
    juce::Colour ledColour = Palette::ledRedOn;
};

// Authentic 2-way or 3-way Roland Vertical Slide Switch (e.g. PWM LFO/MAN/ENV, VCF +/-, VCA ENV/GATE, ARP MODE/RANGE)
class JunoSlideSwitch final : public juce::Component
{
public:
    JunoSlideSwitch(juce::AudioProcessorValueTreeState& apvts,
                    const juce::String& paramId,
                    juce::StringArray optionLabels);
    ~JunoSlideSwitch() override;

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void syncFromParam();

private:
    void setFromMouseY(float y);

    juce::AudioProcessorValueTreeState& apvts;
    juce::String paramID;
    juce::StringArray labels;
    juce::RangedAudioParameter* param = nullptr;
    std::unique_ptr<juce::ParameterAttachment> attachment;
    int currentIndex = 0;
};

// Authentic 2-Digit Glowing Red 7-Segment Patch Display ("11".."28")
class SevenSegmentDisplay final : public juce::Component
{
public:
    void setCode(const juce::String& twoCharCode);
    void paint(juce::Graphics& g) override;

private:
    static void drawDigit(juce::Graphics& g, juce::Rectangle<float> r, char ch);
    juce::String code = "11";
};

// Live Phosphor Analog Oscilloscope + 6-Voice Activity LEDs
class JunoScopeDisplay final : public juce::Component
{
public:
    void pushWaveform(const float* samples, int count, int activeVoices, float peakL, float peakR);
    void paint(juce::Graphics& g) override;

private:
    std::array<float, 256> wave{};
    int voicesActive = 0;
    float meterL = 0.0f;
    float meterR = 0.0f;
    bool wasSilent = false;
};

// Authentic Spring-Loaded Roland Juno-60 Pitch/Mod Bender Lever
// Drag horizontally for Pitch Bend (-1..+1), drag vertically upward for LFO Modulation (0..1)
class JunoBenderLever final : public juce::Component
{
public:
    std::function<void(float pitchBend, float modAmount)> onChange;

    void setVisualPosition(float newBendX, float newModY)
    {
        bendX = std::clamp(newBendX, -1.0f, 1.0f);
        modY = std::clamp(newModY, 0.0f, 1.0f);
        repaint();
    }

    void paint(juce::Graphics& g) override;
    void mouseDown(const juce::MouseEvent& e) override;
    void mouseDrag(const juce::MouseEvent& e) override;
    void mouseUp(const juce::MouseEvent& e) override;

private:
    void updateFromPoint(juce::Point<float> pt);

    float bendX = 0.0f; // [-1, +1]
    float modY = 0.0f;  // [0, 1]
    bool dragging = false;
};

} // namespace junox::ui
