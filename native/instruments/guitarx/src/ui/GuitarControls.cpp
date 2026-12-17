#include "GuitarControls.h"
#include "nt/BackgroundCache.h"

namespace guitarx
{

StudioKnob::StudioKnob(const juce::String& titleText,
                       juce::Colour accentColour,
                       Formatter valueFormatter)
    : title(titleText), accent(accentColour), formatter(std::move(valueFormatter))
{
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, true, 0, 0);
    slider.setColour(juce::Slider::rotarySliderFillColourId, accent);
    slider.setDoubleClickReturnValue(true, 0.5);
    slider.onValueChange = [this] { repaint(); };
    addAndMakeVisible(slider);
}

void StudioKnob::attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId)
{
    state = &apvts;
    attachedParamId = paramId;
    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
    syncFromParam();
}

void StudioKnob::syncFromParam()
{
    if (state != nullptr && attachedParamId.isNotEmpty())
    {
        if (auto* v = state->getRawParameterValue(attachedParamId))
        {
            const double next = static_cast<double>(v->load(std::memory_order_relaxed));
            if (std::abs(slider.getValue() - next) > 1.0e-5)
            {
                slider.setValue(next, juce::dontSendNotification);
                repaint();
            }
        }
    }
}

void StudioKnob::resized()
{
    auto r = getLocalBounds();
    r.removeFromTop(15);    // Title space
    r.removeFromBottom(15); // Value readout space
    const int side = std::max(28, std::min(r.getWidth(), r.getHeight()));
    slider.setBounds(r.withSizeKeepingCentre(side, side));
}

void StudioKnob::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds();

    // Top label
    g.setColour(Palette::mutedCream);
    g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::bold)));
    g.drawFittedText(title, r.withHeight(14), juce::Justification::centred, 1);

    // Bottom value readout
    juce::String valStr;
    if (formatter)
        valStr = formatter(slider.getValue());
    else
        valStr = juce::String(static_cast<int>(std::lround(slider.getValue() * 100.0))) + "%";

    g.setColour(Palette::creamText.withAlpha(0.92f));
    g.setFont(juce::Font(juce::FontOptions(10.0f, juce::Font::plain)));
    g.drawFittedText(valStr, r.withTop(r.getBottom() - 14), juce::Justification::centred, 1);
}

// ============================================================================
SegmentedChoice::SegmentedChoice(const juce::StringArray& labels, juce::Colour activeColour)
    : accent(activeColour)
{
    for (int i = 0; i < labels.size(); ++i)
    {
        auto* btn = new juce::TextButton(labels[i]);
        btn->setClickingTogglesState(false);
        btn->setColour(juce::TextButton::buttonOnColourId, accent);
        btn->onClick = [this, i]
        {
            if (state != nullptr)
            {
                if (auto* p = state->getParameter(attachedParamId))
                    p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(i)));
            }
            setSelectedIndex(i);
        };
        addAndMakeVisible(btn);
        buttons.add(btn);
    }
}

SegmentedChoice::~SegmentedChoice()
{
    if (state != nullptr && attachedParamId.isNotEmpty())
        state->removeParameterListener(attachedParamId, this);
}

void SegmentedChoice::attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId)
{
    if (state != nullptr && attachedParamId.isNotEmpty())
        state->removeParameterListener(attachedParamId, this);

    state = &apvts;
    attachedParamId = paramId;
    state->addParameterListener(attachedParamId, this);
    syncFromParam();
}

void SegmentedChoice::resized()
{
    if (buttons.isEmpty())
        return;

    const int n = buttons.size();
    const int gap = 2;
    const int totalGap = gap * (n - 1);
    const float w = static_cast<float>(getWidth() - totalGap) / static_cast<float>(n);
    const int h = getHeight();

    for (int i = 0; i < n; ++i)
    {
        const int x0 = static_cast<int>(std::round(static_cast<float>(i) * (w + gap)));
        const int x1 = (i == n - 1) ? getWidth() : static_cast<int>(std::round(static_cast<float>(i + 1) * w + static_cast<float>(i) * gap));
        buttons[i]->setBounds(x0, 0, std::max(10, x1 - x0), h);
    }
}

void SegmentedChoice::setSelectedIndex(int idx)
{
    if (selectedIdx == idx)
        return;
    selectedIdx = idx;
    for (int i = 0; i < buttons.size(); ++i)
        buttons[i]->setToggleState(i == idx, juce::dontSendNotification);
}

void SegmentedChoice::parameterChanged(const juce::String&, float)
{
    juce::MessageManager::callAsync([safe = juce::Component::SafePointer<SegmentedChoice>(this)]
    {
        if (safe != nullptr)
            safe->syncFromParam();
    });
}

void SegmentedChoice::syncFromParam()
{
    if (state == nullptr)
        return;
    if (auto* v = state->getRawParameterValue(attachedParamId))
        setSelectedIndex(static_cast<int>(std::lround(v->load())));
}

// ============================================================================
StompHeader::StompHeader(const juce::String& pedalTitle, juce::Colour ledAccent)
    : title(pedalTitle), accent(ledAccent)
{
    toggleButton.setButtonText("");
    toggleButton.setAlpha(0.0f); // Transparent hit area over entire header LED/switch
    toggleButton.onClick = [this] { repaint(); };
    addAndMakeVisible(toggleButton);
}

void StompHeader::attach(juce::AudioProcessorValueTreeState& apvts, const juce::String& boolParamId)
{
    state = &apvts;
    attachedParamId = boolParamId;
    attachment = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(apvts, boolParamId, toggleButton);
    syncFromParam();
}

void StompHeader::syncFromParam()
{
    if (state != nullptr && attachedParamId.isNotEmpty())
    {
        if (auto* v = state->getRawParameterValue(attachedParamId))
        {
            const bool next = v->load(std::memory_order_relaxed) > 0.5f;
            if (toggleButton.getToggleState() != next)
            {
                toggleButton.setToggleState(next, juce::dontSendNotification);
                repaint();
            }
        }
    }
}

void StompHeader::resized()
{
    toggleButton.setBounds(getLocalBounds());
}

void StompHeader::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat();
    const bool on = toggleButton.getToggleState();

    // Glowing stompbox LED
    const float ledR = 5.5f;
    const float ledCx = 12.0f;
    const float ledCy = r.getCentreY();

    if (on)
    {
        g.setColour(accent.withAlpha(0.32f));
        g.fillEllipse(ledCx - 10.0f, ledCy - 10.0f, 20.0f, 20.0f);
        g.setColour(accent);
        g.fillEllipse(ledCx - ledR, ledCy - ledR, ledR * 2.0f, ledR * 2.0f);
        g.setColour(juce::Colours::white.withAlpha(0.7f));
        g.fillEllipse(ledCx - 2.2f, ledCy - 2.6f, 3.0f, 3.0f);
    }
    else
    {
        g.setColour(juce::Colour(0xFF1A1614));
        g.fillEllipse(ledCx - ledR, ledCy - ledR, ledR * 2.0f, ledR * 2.0f);
        g.setColour(accent.withAlpha(0.30f));
        g.drawEllipse(ledCx - ledR, ledCy - ledR, ledR * 2.0f, ledR * 2.0f, 1.0f);
    }

    // Pedal title
    g.setColour(on ? Palette::creamText : Palette::mutedCream.withAlpha(0.65f));
    g.setFont(juce::Font(juce::FontOptions(12.0f, juce::Font::bold)));
    g.drawFittedText(title, getLocalBounds().withTrimmedLeft(24).withTrimmedRight(44),
                     juce::Justification::centredLeft, 1);

    // ON / BYP pill badge
    const auto pill = juce::Rectangle<float>(r.getRight() - 40.0f, r.getCentreY() - 8.5f, 36.0f, 17.0f);
    g.setColour(on ? accent.withAlpha(0.24f) : juce::Colour(0xFF151210));
    g.fillRoundedRectangle(pill, 4.0f);
    g.setColour(on ? accent : Palette::tweedBorder);
    g.drawRoundedRectangle(pill, 4.0f, 1.0f);

    g.setColour(on ? accent.brighter(0.2f) : Palette::subtleLabel);
    g.setFont(juce::Font(juce::FontOptions(9.0f, juce::Font::bold)));
    g.drawFittedText(on ? "ON" : "BYP", pill.toNearestInt(), juce::Justification::centred, 1);
}

// ============================================================================
ScopeAndMeter::ScopeAndMeter(const GuitarTelemetry& telemetryRef)
    : telemetry(telemetryRef)
{
}

void ScopeAndMeter::refresh()
{
    const int wp = telemetry.scopeWritePos.load(std::memory_order_relaxed);
    for (int i = 0; i < GuitarTelemetry::kScopeSize; ++i)
    {
        const int idx = (wp + i) % GuitarTelemetry::kScopeSize;
        scopeCopy[static_cast<size_t>(i)] = telemetry.scopeSamples[static_cast<size_t>(idx)].load(std::memory_order_relaxed);
    }
    const float nextL = clampf(telemetry.peakL.load(std::memory_order_relaxed), 0.0f, 1.0f);
    const float nextR = clampf(telemetry.peakR.load(std::memory_order_relaxed), 0.0f, 1.0f);
    const bool silent = nextL < 1.0e-4f && nextR < 1.0e-4f
        && nt::isAudioSilent(scopeCopy.data(), GuitarTelemetry::kScopeSize);
    peakL = silent ? 0.0f : nextL;
    peakR = silent ? 0.0f : nextR;
    if (silent && wasSilent)
        return;
    wasSilent = silent;
    repaint();
}

void ScopeAndMeter::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(juce::Colour(0xFF0E0B09));
    g.fillRoundedRectangle(r, 5.0f);
    g.setColour(Palette::tweedBorder);
    g.drawRoundedRectangle(r, 5.0f, 1.0f);

    // Reserve right 24px for stereo L/R vertical bars
    auto scopeRect = r.reduced(4.0f);
    auto meterRect = scopeRect.removeFromRight(22.0f);
    scopeRect.removeFromRight(4.0f);

    // Subtle oscilloscope graticule
    g.setColour(Palette::brushedGold.withAlpha(0.14f));
    g.drawHorizontalLine(static_cast<int>(scopeRect.getCentreY()), scopeRect.getX(), scopeRect.getRight());

    // Live warm amber waveform trace
    juce::Path trace;
    const float w = scopeRect.getWidth();
    const float midY = scopeRect.getCentreY();
    const float ampY = scopeRect.getHeight() * 0.44f;
    for (int i = 0; i < GuitarTelemetry::kScopeSize; ++i)
    {
        const float px = scopeRect.getX() + (static_cast<float>(i) / static_cast<float>(GuitarTelemetry::kScopeSize - 1)) * w;
        const float py = midY - clampf(scopeCopy[static_cast<size_t>(i)] * 1.4f, -1.0f, 1.0f) * ampY;
        if (i == 0) trace.startNewSubPath(px, py);
        else trace.lineTo(px, py);
    }
    g.setColour(Palette::sunburstAmber.withAlpha(0.28f));
    g.strokePath(trace, juce::PathStrokeType(3.0f));
    g.setColour(Palette::sunburstAmber);
    g.strokePath(trace, juce::PathStrokeType(1.4f));

    // Stereo L / R Peak Meters
    auto drawBar = [&](juce::Rectangle<float> bar, float lvl)
    {
        g.setColour(juce::Colour(0xFF1D1814));
        g.fillRoundedRectangle(bar, 2.0f);
        const float fillH = bar.getHeight() * clampf(std::sqrt(lvl), 0.0f, 1.0f);
        if (fillH > 1.0f)
        {
            auto filled = bar.withTop(bar.getBottom() - fillH);
            juce::ColourGradient grad(Palette::sunburstRed, bar.getX(), bar.getY(),
                                      Palette::brushedGold, bar.getX(), bar.getBottom(), false);
            grad.addColour(0.35, Palette::sunburstAmber);
            g.setGradientFill(grad);
            g.fillRoundedRectangle(filled, 2.0f);
        }
    };

    const float barW = (meterRect.getWidth() - 4.0f) * 0.5f;
    drawBar(meterRect.withWidth(barW), peakL);
    drawBar(meterRect.withLeft(meterRect.getX() + barW + 4.0f).withWidth(barW), peakR);
}

} // namespace guitarx
